import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { AgentRouter, type RoutedProfile } from '../src/main/agent-router.ts'
import { AgentList, Agents } from '../src/main/agents/agents.ts'
import type { AgentSession } from '../src/main/agents/server.ts'
import type { StoredRules } from '../src/main/profile-rules.ts'
import { answerRoute } from '../src/main/route-query.ts'
import type { ProjectChange, ProjectRulesView } from '../src/shared/project-rules.ts'
import {
  PROFILE_CHOICE_DECLINED,
  PROFILE_MOVED,
  PROFILE_NOT_CHOSEN,
  refusal,
} from '../src/shared/tools.ts'

const DONE = { content: [] }

/** A browser with three profiles, whose keys in the rules are their ids. */
function world(t: TestContext, options: { answerWithin?: number } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fresta-router-')))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const folder = (name: string): string => {
    mkdirSync(join(root, name), { recursive: true })
    return join(root, name)
  }
  const list = new AgentList()
  const profiles = new Map<string, RoutedProfile>(
    ['default', 'work', 'other'].map((id) => [
      id,
      { id, agents: new Agents(() => undefined, list) },
    ]),
  )
  const rules = new Map<string, string>()
  /** What the next save is refused with. */
  const refused: ProjectChange[] = []
  const clock = { now: 0, version: 0 }
  const reached: string[] = []
  const router = new AgentRouter<RoutedProfile>(
    {
      rules: (): StoredRules =>
        rules.size === 0
          ? { state: 'off' }
          : {
              state: 'ok',
              rules: {
                version: 1,
                noProject: null,
                rules: [...rules].map(([at, profile]) => ({ folder: at, profile, inside: false })),
              },
            },
      rulesVersion: () => clock.version,
      profileOf: (key) => (profiles.has(key) ? key : null),
      downloadFolders: () => [],
      route: (query) => Promise.resolve(answerRoute(query)),
      open: (id) => profiles.get(id) ?? null,
      remember: (at, profile) => {
        const no = refused.shift()
        if (no) return no
        if (at !== null) rules.set(at, profile)
        clock.version += 1
        const list: ProjectRulesView = {
          file: 'ok',
          rules: [],
          noProject: { profile: null, state: 'ask' },
          unreadableProfiles: [],
        }
        return { ok: true, list, offer: null, follows: null }
      },
      canAsk: true,
      onChange: () => undefined,
      answerWithin: options.answerWithin ?? 60_000,
      now: () => clock.now,
    },
    {
      call: (profile) => {
        reached.push(profile.id)
        return Promise.resolve(DONE)
      },
      onArrive: () => undefined,
      onLeave: () => undefined,
    },
  )
  t.after(() => {
    router.dispose()
  })
  const connect = (at: string, token?: string, roots?: string[]) => {
    const dropped: string[] = []
    const session: AgentSession | null = router.connect(
      { client: 'claude-code', folder: at, token, roots },
      { drop: (why) => dropped.push(why) },
    )
    assert.ok(session)
    return { session, dropped, call: () => session.call('list_tabs', {}) }
  }
  const agentsIn = (id: string) => profiles.get(id)?.agents.all() ?? []
  return { router, rules, refused, folder, connect, agentsIn, reached, clock, profiles }
}

void test('with no rule, an agent is in Default from its hello, as before rules', async (t) => {
  const { connect, agentsIn, folder, reached } = world(t)
  const { call } = connect(folder('shop'))
  assert.equal(agentsIn('default').length, 1)
  assert.deepEqual(await call(), DONE)
  assert.deepEqual(reached, ['default'])
})

void test('an agent that no rule places waits for the person, and never takes Default', async (t) => {
  const { router, rules, connect, agentsIn, folder, reached } = world(t, { answerWithin: 1 })
  rules.set(folder('blog'), 'work')
  const { call } = connect(folder('shop'))
  assert.equal(agentsIn('default').length, 0)
  assert.deepEqual(await call(), refusal(PROFILE_NOT_CHOSEN))
  const [card] = router.waiting
  assert.ok(card?.asking)
  await router.handle({ type: 'not-now', id: card.id })
  assert.deepEqual(await call(), refusal(PROFILE_CHOICE_DECLINED))
  await router.handle({ type: 'choose', id: card.id })
  assert.equal(router.waiting[0]?.asking, true)
  assert.deepEqual([reached, agentsIn('default')], [[], []])
})

void test('"this session" places one waiting agent, and "remember" all of them', async (t) => {
  const { router, rules, refused, connect, agentsIn, folder, reached } = world(t)
  rules.set(folder('blog'), 'work')
  const shop = folder('shop')
  const calls = [connect(shop), connect(shop), connect(shop)].map((one) => one.call())
  await turn()
  const [card] = router.waiting
  assert.equal(card?.agents.length, 3)
  const picked = card.agents[1]?.id ?? ''
  await router.handle({ type: 'session', id: card.id, agent: picked, profile: 'other' })
  assert.deepEqual(await calls[1], DONE)
  assert.deepEqual([reached, router.waiting[0]?.agents.length], [['other'], 2])
  const remember = { type: 'remember', id: card.id, profile: 'work', replaces: [] } as const
  // A rule that the person did not see is shown to them, and nothing happens.
  const differ: ProjectChange = {
    ok: false,
    error: 'replaces-differ',
    folder: null,
    replaces: [{ folder: shop, short: shop, profile: 'other' }],
  }
  refused.push(differ)
  assert.deepEqual(await router.handle({ ...remember, replaces: [] }), differ)
  assert.equal(router.waiting[0]?.agents.length, 2)
  await router.handle({ ...remember, replaces: [] })
  assert.deepEqual(await Promise.all(calls), [DONE, DONE, DONE])
  assert.deepEqual([agentsIn('work').length, agentsIn('other').length], [2, 1])
})

void test('a token gives back only the agent that left with it, of the same profile', (t) => {
  const { connect, agentsIn, folder } = world(t)
  const shop = folder('shop')
  connect(shop, 'one').session.close(true)
  connect(shop, 'two').session.close(true)
  connect(shop).session.close(true)
  assert.equal(agentsIn('default').length, 3)
  connect(shop, 'one')
  assert.equal(agentsIn('default').length, 3)
  // A second connection with a token that is in use is another agent.
  connect(shop, 'one')
  assert.equal(agentsIn('default').length, 4)
})

void test('a move voids the old agent, and leaves its token one connection, soon', async (t) => {
  const { router, connect, agentsIn, folder, reached, clock } = world(t)
  const shop = folder('shop')
  const first = connect(shop, 'one')
  await first.call()
  const move = async (profile: string) => {
    const [agent] = [...agentsIn('default'), ...agentsIn('work')].filter((each) => each.connected)
    assert.ok(agent)
    await router.handle({ type: 'move', agent: agent.id, profile, remember: false, replaces: [] })
  }
  await move('work')
  assert.deepEqual(first.dropped, [PROFILE_MOVED])
  const second = connect(shop, 'one')
  await second.call()
  assert.deepEqual(reached, ['default', 'work'])
  // Used once: the next one with that token goes by the rules, and gets no agent back from Default.
  second.session.close(true)
  await connect(shop, 'one').call()
  assert.deepEqual(reached, ['default', 'work', 'default'])
  assert.equal(agentsIn('default').filter((agent) => agent.connected).length, 1)
  await move('work')
  clock.now += 30_001
  await connect(shop, 'one').call()
  assert.equal(reached.at(-1), 'default')
})

void test('deleting a profile drops its agents and the moves that lead to it', async (t) => {
  const { router, rules, connect, agentsIn, folder, reached } = world(t, { answerWithin: 1 })
  rules.set(folder('shop'), 'work')
  const one = connect(folder('shop'), 'one')
  await one.call()
  const [agent] = agentsIn('work')
  assert.ok(agent)
  await router.handle({
    type: 'move',
    agent: agent.id,
    profile: 'other',
    remember: false,
    replaces: [],
  })
  router.closeProfile('other')
  await connect(folder('shop'), 'one').call()
  assert.deepEqual(reached, ['work', 'work'])
  const two = connect(folder('shop'), 'two')
  await two.call()
  router.closeProfile('work')
  assert.deepEqual(two.dropped, [PROFILE_MOVED])
  assert.equal(agentsIn('work').filter((each) => each.connected).length, 0)
})

void test('a folder that the program also names raises doubt, and never chooses', async (t) => {
  const { router, rules, connect, folder, reached } = world(t, { answerWithin: 1 })
  rules.set(folder('shop'), 'work')
  const root = (name: string): string => pathToFileURL(folder(name)).href
  await connect(folder('shop'), undefined, [root('shop')]).call()
  assert.deepEqual(reached, ['work'])
  await connect(folder('shop'), undefined, [root('blog')]).call()
  await connect(folder('blog'), undefined, [root('shop')]).call()
  assert.deepEqual(reached, ['work'])
  assert.deepEqual(
    router.waiting.map((card) => card.why),
    ['folders-differ', 'no-rule'],
  )
})

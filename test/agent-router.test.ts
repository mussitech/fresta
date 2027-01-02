import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { AgentRouter } from '../src/main/agent-router.ts'
import { AgentList, Agents } from '../src/main/agents/agents.ts'
import type { AgentSession } from '../src/main/agents/server.ts'
import type { StoredRules } from '../src/main/profile-rules.ts'
import { answerRoute, unchecked } from '../src/main/route-query.ts'
import type { RoutedProfile } from '../src/main/routing-host.ts'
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
  /** A disk that does not answer in time, and the row of programs with no project folder. */
  const disk: {
    asleep: boolean
    unreadable?: boolean
    damaged?: boolean
    noProject: string | null
    slow?: Promise<void>
  } = {
    asleep: false,
    noProject: null,
  }
  const reached: string[] = []
  const stored = (): StoredRules => {
    if (disk.unreadable) return { state: 'unreadable' }
    if (disk.damaged) return { state: 'damaged' }
    if (rules.size === 0) return { state: 'off' }
    const saved = [...rules].map(([at, profile]) => ({ folder: at, profile, inside: false }))
    return { state: 'ok', rules: { version: 1, noProject: disk.noProject, rules: saved } }
  }
  const router = new AgentRouter<RoutedProfile>(
    {
      rules: stored,
      rulesVersion: () => clock.version,
      profileOf: (key) => (profiles.has(key) ? key : null),
      downloadFolders: () => [],
      route: async (query) => {
        const answer = disk.asleep ? unchecked(query) : answerRoute(query)
        await disk.slow
        return answer
      },
      open: (id) => profiles.get(id) ?? null,
      needsPerson: () => undefined,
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
  /** A save of the list, as `ProjectRules` tells it: one that finds a damaged file starts anew. */
  const save = async (at: string, profile: string): Promise<void> => {
    const before = stored()
    disk.damaged = false
    rules.set(at, profile)
    clock.version += 1
    router.rulesSaved(before)
    await router.rulesChanged()
  }
  return {
    save,
    router,
    rules,
    refused,
    folder,
    connect,
    agentsIn,
    reached,
    clock,
    disk,
    profiles,
  }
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

void test('a doubt that passes does not keep a rule blocked, and "Not now" holds', async (t) => {
  const { router, rules, connect, folder, reached, disk, clock } = world(t, { answerWithin: 1 })
  rules.set(folder('shop'), 'work')
  disk.asleep = true
  const first = connect(folder('shop'))
  const second = connect(folder('shop'))
  await first.call()
  await second.call()
  const [card] = router.waiting
  assert.equal(card?.why, 'unchecked')
  await router.handle({ type: 'not-now', id: card.id })
  disk.asleep = false
  assert.deepEqual(await first.call(), refusal(PROFILE_CHOICE_DECLINED))
  // Nor does a rule for another folder, though the first that could be checked is the old one.
  rules.set(folder('notes'), 'other')
  clock.version += 1
  await router.rulesChanged()
  assert.deepEqual(await first.call(), refusal(PROFILE_CHOICE_DECLINED))
  // "Choose" asks the matcher before it asks the person.
  await router.handle({ type: 'choose', id: card.id })
  assert.deepEqual([router.waiting, await first.call()], [[], DONE])
  disk.asleep = true
  const third = connect(folder('shop'))
  await third.call()
  disk.asleep = false
  assert.deepEqual(await third.call(), DONE)
  assert.deepEqual(reached, ['work', 'work'])
  // After "Not now", a rule that now covers the folder lets it in.
  const other = connect(folder('blog'))
  await other.call()
  await router.handle({ type: 'not-now', id: router.waiting[0]?.id ?? '' })
  disk.asleep = true
  rules.set(folder('blog'), 'other')
  clock.version += 1
  await router.rulesChanged()
  // The check that the save asked for is made at the next call.
  disk.asleep = false
  assert.deepEqual(await other.call(), DONE)
})

void test('after "Not now" with rules that cannot be used, the next rule saved is followed', async (t) => {
  const { router, rules, connect, folder, reached, disk, save, profiles } = world(t, {
    answerWithin: 1,
  })
  rules.set(folder('blog'), 'work')
  const declined = async (name: string) => {
    const one = connect(folder(name))
    await one.call()
    const card = router.waiting.find((each) => each.folder?.endsWith(name))
    assert.ok(card)
    await router.handle({ type: 'not-now', id: card.id })
    return { ...one, card: card.id }
  }
  // Unreadable: what was there before the next save is not new, and that save is, also when no
  // call was made between the disk coming back and the save.
  rules.set(folder('app'), 'work')
  disk.unreadable = true
  const app = await declined('app')
  disk.unreadable = false
  await save(folder('notes'), 'work')
  assert.deepEqual(await app.call(), refusal(PROFILE_CHOICE_DECLINED))
  await save(folder('app'), 'other')
  assert.deepEqual(await app.call(), DONE)
  disk.unreadable = true
  const site = await declined('site')
  disk.unreadable = false
  await save(folder('site'), 'other')
  assert.deepEqual(await site.call(), DONE)
  // Damaged: it holds no rule, so the one saved on the new list is new.
  disk.damaged = true
  const docs = await declined('docs')
  await save(folder('docs'), 'other')
  assert.deepEqual(await docs.call(), DONE)
  // "Remember" on the card of a declined agent lets it in, also with the rule that was there.
  rules.set(folder('lab'), 'other')
  const other = profiles.get('other')
  assert.ok(other)
  profiles.delete('other')
  const lab = await declined('lab')
  profiles.set('other', other)
  await router.handle({ type: 'remember', id: lab.card, profile: 'other', replaces: [] })
  assert.deepEqual(await lab.call(), DONE)
  assert.deepEqual(reached, ['other', 'other', 'other', 'other'])
})

void test('"Choose" asks again for a moved agent, also with no rule saved', async (t) => {
  const { router, connect, agentsIn, folder, reached, profiles } = world(t, { answerWithin: 1 })
  const shop = folder('shop')
  await connect(shop, 'one').call()
  const agent = agentsIn('default')[0]?.id ?? ''
  await router.handle({ type: 'move', agent, profile: 'work', remember: false, replaces: [] })
  // The profile it was moved to does not open, so it gets a card.
  profiles.delete('work')
  const moved = connect(shop, 'one')
  await moved.call()
  const id = router.waiting[0]?.id ?? ''
  await router.handle({ type: 'not-now', id })
  await router.handle({ type: 'choose', id })
  assert.equal(router.waiting[0]?.asking, true)
  assert.deepEqual([await moved.call(), reached], [refusal(PROFILE_NOT_CHOSEN), ['default']])
})

void test('"this session" places one waiting agent, and "remember" all of them', async (t) => {
  const { router, rules, refused, connect, agentsIn, folder, reached, disk } = world(t)
  rules.set(folder('blog'), 'work')
  const shop = folder('shop')
  // The last one also works elsewhere: no rule on this folder can settle that.
  const elsewhere = [pathToFileURL(folder('notes')).href]
  const calls = [connect(shop), connect(shop), connect(shop), connect(shop, '', elsewhere)].map(
    (one) => one.call(),
  )
  await turn()
  const [card] = router.waiting
  assert.equal(card?.agents.length, 4)
  const picked = card.agents[1]?.id ?? ''
  await router.handle({ type: 'session', id: card.id, agent: picked, profile: 'other' })
  assert.deepEqual(await calls[1], DONE)
  assert.deepEqual([reached, router.waiting[0]?.agents.length], [['other'], 3])
  const remember = { type: 'remember', id: card.id, profile: 'work', replaces: [] } as const
  // A rule that the person did not see is shown to them, and nothing happens.
  const differ: ProjectChange = {
    ok: false,
    error: 'replaces-differ',
    folder: null,
    replaces: [{ folder: shop, short: shop, profile: 'other', inside: false }],
  }
  refused.push(differ)
  assert.deepEqual(await router.handle({ ...remember, replaces: [] }), differ)
  assert.equal(router.waiting[0]?.agents.length, 3)
  await router.handle({ ...remember, replaces: [] })
  const [left] = router.waiting
  assert.ok(left)
  assert.deepEqual([left.agents.length, left.canRemember, agentsIn('work').length], [1, false, 2])
  const doubted = left.agents[0]?.id ?? ''
  assert.deepEqual(await router.handle({ ...remember, id: left.id, replaces: [] }), {
    ok: false,
    error: 'folder-in-doubt',
  })
  await router.handle({ type: 'session', id: left.id, agent: doubted, profile: 'default' })
  assert.deepEqual(await Promise.all(calls), [DONE, DONE, DONE, DONE])
  // "Remember" while the agent's own question is on the way: both get the answer from before it.
  const app = connect(folder('app'))
  const early = app.call()
  await turn()
  const slow = Promise.withResolvers<undefined>()
  disk.slow = slow.promise
  const again = app.call()
  const [asked] = router.waiting
  assert.ok(asked)
  const saved = router.handle({ ...remember, id: asked.id, replaces: [] })
  slow.resolve(undefined)
  await saved
  assert.deepEqual(router.waiting, [])
  assert.deepEqual(await Promise.all([early, again]), [DONE, DONE])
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
  const { router, rules, connect, agentsIn, folder, reached, clock, profiles } = world(t, {
    answerWithin: 1,
  })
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
  // Lost, with no rule saved: too late, closed before its first call, or a second connection with
  // the same token. The person is asked, and it takes no Default by itself.
  const asks = async (one: ReturnType<typeof connect>) => {
    assert.deepEqual(await one.call(), refusal(PROFILE_NOT_CHOSEN))
    one.session.close(true)
  }
  await move('work')
  clock.now += 30_001
  await asks(connect(shop, 'one'))
  await asks(connect(shop, 'one'))
  const lost = connect(shop, 'one')
  await lost.call()
  const [card] = router.waiting
  assert.ok(card)
  const picked = card.agents[0]?.id ?? ''
  await router.handle({ type: 'session', id: card.id, agent: picked, profile: 'default' })
  await lost.call()
  await move('work')
  connect(shop, 'one').session.close(true)
  await asks(connect(shop, 'one'))
  const back = connect(shop, 'one')
  await back.call()
  const [again] = router.waiting
  assert.ok(again)
  const waiter = again.agents[0]?.id ?? ''
  await router.handle({ type: 'session', id: again.id, agent: waiter, profile: 'default' })
  await back.call()
  await move('work')
  const holder = connect(shop, 'one')
  await asks(connect(shop, 'one'))
  await holder.call()
  assert.equal(reached.at(-1), 'work')
  holder.session.close(true)
  await connect(shop, 'one').call()
  assert.equal(reached.at(-1), 'default')
  // The 30 seconds are only to come back in: the move then waits for the call, however late, and
  // outlives a profile that did not open.
  await move('work')
  const late = connect(shop, 'one')
  clock.now += 30_001
  const work = profiles.get('work')
  assert.ok(work)
  profiles.delete('work')
  await late.call()
  profiles.set('work', work)
  await late.call()
  assert.equal(reached.at(-1), 'work')
  late.session.close(true)
  await connect(shop, 'one').call()
  // A move by rule keeps nothing: the first call follows the rule as it is then.
  const ofRule = async (profile: string) => {
    const agent = ['default', 'work', 'other'].flatMap(agentsIn).find((each) => each.connected)
    assert.ok(agent)
    const request = { agent: agent.id, profile, remember: true, replaces: [] }
    await router.handle({ type: 'move', ...request })
    return agent
  }
  await ofRule('work')
  const next = connect(shop, 'one')
  rules.set(shop, 'other')
  clock.version += 1
  await next.call()
  assert.equal(reached.at(-1), 'other')
  // Remembering the profile it is in keeps the agent, which also comes back as itself.
  const kept = await ofRule('other')
  assert.deepEqual([next.dropped, kept.connected], [[], true])
  next.session.close(true)
  await connect(shop, 'one').call()
  assert.deepEqual([kept.connected, agentsIn('other').length], [true, 1])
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
  // With no rule, the agent whose move lost its profile is asked about, and no one else.
  rules.clear()
  const third = connect(folder('shop'), 'three')
  await third.call()
  const moving = agentsIn('default').find((each) => each.connected)?.id ?? ''
  await router.handle({
    type: 'move',
    agent: moving,
    profile: 'other',
    remember: false,
    replaces: [],
  })
  router.closeProfile('other')
  assert.deepEqual(await connect(folder('shop'), 'three').call(), refusal(PROFILE_NOT_CHOSEN))
  assert.deepEqual(await connect(folder('shop'), 'four').call(), DONE)
  rules.set(folder('shop'), 'work')
  const two = connect(folder('shop'), 'two')
  await two.call()
  router.closeProfile('work')
  assert.deepEqual(two.dropped, [PROFILE_MOVED])
  assert.equal(agentsIn('work').filter((each) => each.connected).length, 0)
})

void test('a folder that the program also names raises doubt, and never chooses', async (t) => {
  const { router, rules, connect, folder, reached, disk } = world(t, { answerWithin: 1 })
  rules.set(folder('shop'), 'work')
  disk.noProject = 'other'
  const root = (name: string): string => pathToFileURL(folder(name)).href
  await connect(folder('shop'), undefined, [root('shop')]).call()
  assert.deepEqual(reached, ['work'])
  await connect(folder('shop'), undefined, [root('blog')]).call()
  await connect(folder('blog'), undefined, [root('shop')]).call()
  assert.deepEqual(reached, ['work'])
  // A program started in `/` has no project folder, so any folder it names is a doubt.
  await connect('/', undefined, [root('shop')]).call()
  assert.deepEqual(reached, ['work'])
  assert.deepEqual(
    router.waiting.map((card) => card.why),
    ['folders-differ', 'no-rule', 'folders-differ'],
  )
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentPage, type AgentWebContents } from '../src/main/agents/agent-page.ts'
import { Agent } from '../src/main/agents/agents.ts'
import { parseKey } from '../src/main/agents/keys.ts'
import { nameAgent } from '../src/shared/agents.ts'
import { TOOLS } from '../src/shared/tools.ts'
import { insideQuotes, visible } from '../src/shared/unseen.ts'
import { bodyOfAgentPrompt } from '../src/main/vault/prompt-targets.ts'
import { cleanName } from '../src/shared/profiles.ts'

void test('agents get a short name, and a number when it is taken', () => {
  assert.equal(nameAgent('claude-code', []), 'Claude')
  assert.equal(nameAgent('claude-code', ['Claude', 'Claude 2']), 'Claude 3')
  assert.equal(nameAgent('codex-mcp-client', ['Claude']), 'Codex')
  assert.equal(nameAgent('my<b>tool', []), 'mybtool')
  assert.equal(nameAgent('', []), 'Agent')
})

void test('keys are read with their modifiers', () => {
  assert.equal(parseKey('Enter')?.text, '\r')
  assert.equal(parseKey('é')?.text, 'é')
  assert.equal(parseKey('+')?.key, '+')
  assert.deepEqual(parseKey('Meta+a')?.commands, ['selectAll'])
  assert.equal(parseKey('Control+K')?.text, undefined)
  assert.equal(parseKey('Hyper+K'), null)
  assert.equal(parseKey('Entr'), null)
})

void test('Agent.title prefers the session name and falls back to the program name', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const agent = new Agent(
    {
      id: 'agent-1',
      name: 'Claude 2',
      folder: '~/fresta',
      color: '#5aa9ff',
      client: 'claude-code',
    },
    () => undefined,
  )
  assert.equal(agent.session, null)
  assert.equal(agent.title, 'Claude 2')

  agent.setSession('fresta-pilot')
  assert.equal(agent.session, 'fresta-pilot')
  assert.equal(agent.title, 'fresta-pilot')

  agent.setSession(null)
  assert.equal(agent.session, null)
  assert.equal(agent.title, 'Claude 2')

  agent.setSession('fresta-pilot')
  assert.equal(agent.title, 'fresta-pilot')
  agent.greet()
  assert.equal(agent.session, null)
  assert.equal(agent.title, 'Claude 2')
})

void test('AgentPage renders the cursor label from driver.title rather than driver.name', async () => {
  const agent = new Agent(
    {
      id: 'agent-2',
      name: 'Claude 2',
      folder: '~/fresta',
      color: '#5aa9ff',
      client: 'claude-code',
    },
    () => undefined,
  )
  agent.setSession('fresta-pilot')

  const evaluations: string[] = []
  let attached = false
  const contents: AgentWebContents = {
    debugger: {
      on: () => undefined,
      attach: () => {
        attached = true
      },
      isAttached: () => attached,
      sendCommand: (method, params) => {
        if (method === 'Page.getFrameTree') {
          return Promise.resolve({
            frameTree: { frame: { id: 'main', securityOrigin: 'https://example.test' } },
          })
        }
        if (method === 'Page.createIsolatedWorld') {
          return Promise.resolve({ executionContextId: 1 })
        }
        if (
          method === 'Runtime.evaluate' &&
          params &&
          'expression' in params &&
          typeof params.expression === 'string'
        ) {
          evaluations.push(params.expression)
          return Promise.resolve({ result: { value: undefined } })
        }
        return Promise.resolve({})
      },
    },
    loadURL: () => Promise.resolve(),
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
  }

  const page = new AgentPage(contents, agent, () => true)
  await page.do(() => Promise.resolve())

  const cursorCall = evaluations.find((expression) => expression.includes('.placeCursor('))
  assert.ok(cursorCall)
  const expectedArgs = JSON.stringify([
    null,
    { name: 'fresta-pilot', color: '#5aa9ff', step: null },
  ])
  assert.ok(cursorCall.endsWith(`.placeCursor(...${expectedArgs})`))
  assert.ok(!cursorCall.includes('Claude 2'))
})

void test('a name has no invisible letters and no pile of marks, and reads as written', () => {
  assert.equal(cleanName('Cl\u2060au\u00adde\u200d\u3164\u2800', 60), 'Claude')
  assert.equal(cleanName(`a${'\u0301'.repeat(40)}b`, 60), `a${'\u0301'.repeat(4)}b`)
  assert.equal(cleanName(`ก${'\u0E49'.repeat(40)}`, 60), `ก${'\u0E49'.repeat(8)}`)
  for (const name of [
    '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}',
    '\u{1F3F3}\uFE0F\u200d\u{1F308}',
  ]) {
    assert.equal(cleanName(name, 60), name)
  }
  for (const name of ['क्\u200dष', 'র\u200d্য', 'ශ්\u200dරී', 'नमस्ते', 'ที่นี่', '1\uFE0F\u20e3']) {
    assert.equal(cleanName(name, 60), name)
  }
  assert.equal(nameAgent('\u3164', []), 'Agent')
})

void test('a session name cannot hide or reorder what is read after it', () => {
  const agent = new Agent(
    { id: 'agent-1', name: 'Claude', folder: '~/x', color: '#5aa9ff', client: 'claude-code' },
    () => undefined,
  )
  agent.setSession('to github.com\u202e\u2066\n\u2028next\u0007 ')
  assert.equal(agent.session, 'to github.com next')
  agent.setSession('\u200e\u202e')
  assert.equal(agent.session, null)
})

void test('a file name cannot pass for another name or extension', () => {
  assert.equal(visible('invoice\u202Efdp.exe'), 'invoice⟨U+202E⟩fdp.exe')
  assert.equal(
    visible('a.pdf\u3164\u2800\u2028\n.exe'),
    'a.pdf⟨U+3164⟩⟨U+2800⟩⟨U+2028⟩⟨U+000A⟩.exe',
  )
  assert.equal(visible(`a.pdf${' '.repeat(300)}.exe`), 'a.pdf⟨␣×300⟩.exe')
  assert.equal(visible('relatório final (2).pdf'), 'relatório final (2).pdf')
})

void test('names written in any script stay whole', () => {
  for (const name of [
    'می\u200Cروم.pdf', // Persian, with its non-joiner
    'کار\u200Cها.pdf', // and one behind a letter that joins nothing after it
    'क्\u200Dष हिन्दी क्\u200C.txt', // Hindi
    'ကျွှေ့ မြန်မာ င်္\u200Cက.txt', // Burmese: a syllable takes five marks
    'น้ำที่ปลื้ม.txt', // Thai
    'בְּרֵאשִׁ֖ית שָּׁ֣\u05BD.txt', // Hebrew with points and accents
    '👨\u200D👩\u200D👧 🏳️\u200D⚧️ 👍🏽 ❤️\u200D🔥 1️⃣.png',
    '葛\u{E0100}城 ❤\uFE0E.png', // a variant of an ideograph, and a sign asked to be text
  ]) {
    assert.equal(visible(name), name)
  }
  assert.equal(visible('a\u200Cb.exe'), 'a⟨U+200C⟩b.exe')
  assert.equal(visible('ا\u200C\u200Cب'), 'ا⟨U+200C⟩⟨U+200C⟩ب')
  assert.equal(visible('اب\u200C.exe'), 'اب⟨U+200C⟩.exe')
})

void test('a notification does not pass one account for another, nor let its name close quotes', () => {
  const asked = (name: string): string =>
    bodyOfAgentPrompt({
      kind: 'use',
      agentId: 'agent-1',
      agent: 'Claude',
      id: 1,
      folder: '~/x',
      name,
      username: '',
      origin: 'https://github.com',
      env: '',
    })
  // The site comes first: no name can push it out of sight. A loose accent is shown, not erased.
  assert.equal(
    asked('admin\u200B" \u0301'),
    'On github.com: can it use the account "admin⟨U+200B⟩\' ⟨U+0301⟩"?',
  )
})

void test('the name of an agent cannot close the quotes around it', () => {
  for (const marks of [
    '”',
    '"',
    '»',
    '″',
    'ʺ',
    'ˮ',
    '〃',
    '’’',
    '‘‘',
    "''",
    'ʼʼ',
    '’\u200B’',
    '“’',
    '\u275E',
    '’\u202F’',
    '\u05F3\u05F3',
  ]) {
    const inside = insideQuotes(`Claude${marks} x`)
    assert.equal(inside, "Claude' x", JSON.stringify(marks))
  }
  for (const marks of ['`', '\u226B', 'ߴߵ', '\u0374\uA78B', 'ᑊᛌ', 'a\u0315\u0315', 'ʼ\u0301ʼ']) {
    assert.match(insideQuotes(`Claude${marks} x`), /^Claudea?' x$/u, JSON.stringify(marks))
  }
  // The Japanese and Hebrew marks are quotes only outside their own script, even two in a row.
  for (const marks of ['\u3099', '\u05F2', '\u05F2\u05F2', '\u05F2\u05B4']) {
    assert.equal(insideQuotes(`Claude${marks} x`), "Claude' x", JSON.stringify(marks))
  }
  for (const name of ['Ana’s agent', 'deploy → prod', 'Loja • Admin', '★ N° 2 × ✓ …']) {
    assert.equal(insideQuotes(name), name)
  }
  for (const name of ['か\u3099', 'ײַנגל', 'דײ']) {
    assert.equal(insideQuotes(name), name)
  }
  // Cleaned first, so that a name with nothing to read in it is left empty, for who asks to name.
  assert.equal(insideQuotes('\u3164\u030E \u202E'), '')
  // A mark with no letter under it can be drawn as a quote.
  assert.equal(insideQuotes('Claude \u030E x'), 'Claude  x')
})

void test('the nickname and the username an agent gives for an account are each one short line', () => {
  for (const tool of [TOOLS.request_login, TOOLS.set_password]) {
    const given = (account: string, username: string) => tool.input.safeParse({ account, username })
    const trimmed = given(' منی‌پول \n', '\tана@shop.test ')
    assert.deepEqual(trimmed.success && [trimmed.data.account, trimmed.data.username], [
      'منی‌پول',
      'ана@shop.test',
    ])
    assert.ok(given('a'.repeat(60), 'u'.repeat(320)).success)
    for (const [account, username, told] of [
      [' ', 'ana', /Give a nickname/],
      ['a'.repeat(61), 'ana', /nickname takes at most 60 characters/],
      ['admin', 'u'.repeat(321), /username takes at most 320 characters/],
      ['ad\nmin', 'ana', /nickname must be one line/],
      ['admin', 'ana\u2028bo', /username must be one line/],
      ['admin', 'ana\u0000', /username must be one line/],
    ] as const) {
      assert.match(given(account, username).error?.message ?? 'accepted', told)
    }
  }
})

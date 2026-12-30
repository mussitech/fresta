import { realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { z } from 'zod'
import { isToolName, TOOLS, type ToolName, type ToolResult } from '../../shared/tools.ts'
import { HIDDEN } from '../hidden.ts'
import type { Tabs } from '../tabs.ts'
import type { LoginInfo } from '../../shared/logins.ts'
import type { LoginDesk, TypedLogin } from '../vault/login-desk.ts'
import type { Vault } from '../vault/vault.ts'
import type { Agent } from './agents.ts'
import { AgentError, AgentPage, type SignIn } from './agent-page.ts'
import { sleep } from '../sleep.ts'
import { GivenPasswords } from './given.ts'

/** Below the shortest limit agents put on one call. */
const HUMAN_WAIT = 45_000
/** How long the tabs nobody needs wait for an agent that left. */
const BACK_WITHIN = 45_000
/** Of a problem of the page: some carry a whole program. */
const LONGEST = 400

type Input<Name extends ToolName> = z.output<(typeof TOOLS)[Name]['input']>
type Handlers = {
  [Name in ToolName]: (agent: Agent, input: Input<Name>) => Promise<string | ToolResult>
}

/** What the person reads while each tool runs. */
const STEPS: Record<ToolName, string> = {
  open_tab: 'Opening a page',
  list_logins: 'Looking at your accounts',
  login: 'Signing in',
  request_login: 'Asking for an account',
  list_tabs: 'Checking its tabs',
  close_tab: 'Closing a tab',
  keep_tab: 'Keeping a tab for you',
  release_tab: 'Giving you a tab',
  navigate: 'Going to a page',
  read_page: 'Reading the page',
  click: 'Clicking',
  click_at: 'Clicking',
  type_text: 'Typing',
  press_key: 'Pressing a key',
  select_option: 'Choosing an option',
  scroll: 'Scrolling',
  upload_files: 'Attaching files',
  screenshot: 'Looking at the page',
  wait_for_text: 'Waiting for the page',
  wait_for_download: 'Waiting for a download',
  page_problems: 'Checking for problems',
  say: 'Writing to you',
  ask_human: 'Waiting for you',
  wait_for_human: 'Waiting for you',
}

function describeSignIn(result: SignIn, { name, username }: LoginInfo): string {
  switch (result.end) {
    case 'done':
      return `Signed in as "${name}": the site took it and its form is gone`
    case 'email-sent':
      return `Gave the site the email of "${name}": ${username}. It should send a code or a link there: read the page, get it from that inbox if it is a test one you can read, or use ask_human`
    case 'needs-code':
      return `The site asks for a code and "${name}" has no 2FA key saved. If it went to a test inbox you can read${username && ` (${username})`}, type it yourself; otherwise use ask_human`
    case 'needs-username':
      return `The site asks for a username and "${name}" has only a password. Tell the person to add it in Settings, Accounts`
    case 'refused':
      return `The site did not accept "${name}"${result.reason ? `: ${result.reason}` : ''}. Do not try again and again, sites block accounts: tell the person`
    case 'elsewhere':
      return `The sign-in went on to another site, ${result.origin}. Read the page; that site needs its own account (list_logins)`
    case 'no-form':
      return 'There is no sign-in form here that the browser understands. Read the page, open the sign-in form and call login again'
  }
}

/** The file itself, wherever a link with that name leads. */
async function fileAt(path: string): Promise<string> {
  const real = isAbsolute(path) ? await realpath(path).catch(() => null) : null
  if (real !== null && (await stat(real)).isFile()) return real
  throw new AgentError(`"${path}" is not the absolute path of a file.`)
}

async function savePicture(path: string, data: string): Promise<void> {
  try {
    await writeFile(path, Buffer.from(data, 'base64'), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new AgentError(`There is already a file at ${path}: choose another name.`)
  }
}

const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url)

function toUrl(input: string): string {
  const url =
    /^[a-z][a-z\d+.-]*:/i.test(input) && !/^[\w.-]+:\d/.test(input)
      ? input
      : `${/^(localhost|127\.|\[::1\])/.test(input) ? 'http' : 'https'}://${input}`
  if (!isWebUrl(url) || !URL.canParse(url)) {
    throw new AgentError(`"${input}" is not a web address (http or https).`)
  }
  return url
}

export class ToolRunner {
  readonly #tabs: Tabs
  readonly #notify: (agent: Agent, request: string, tab: number | null) => void
  readonly #pages = new Map<number, AgentPage>()
  readonly #lastTab = new Map<string, number>()
  /** Tabs the agent wants to leave open for the person. */
  readonly #kept = new Set<number>()
  readonly #leaving = new Map<string, NodeJS.Timeout>()
  /** Tabs the person is using, until they give control back. */
  readonly #taken = new Set<number>()
  readonly #vault: Vault
  readonly #desk: LoginDesk
  readonly #given = new GivenPasswords()

  constructor(
    tabs: Tabs,
    { vault, desk }: { vault: Vault; desk: LoginDesk },
    notify: (agent: Agent, request: string, tab: number | null) => void,
  ) {
    this.#tabs = tabs
    this.#vault = vault
    this.#desk = desk
    this.#notify = notify
  }

  /** Whether a password that an agent used is written there. */
  holdsGiven(text: string): boolean {
    return this.#given.isIn(text)
  }

  /** What the person typed is no more for agents than what the vault holds. */
  learn({ password, origin }: TypedLogin): void {
    this.#given.add(password, [origin])
  }

  /** Whether the browser itself is acting on the tab, as opposed to the person. */
  isActing(tab: number): boolean {
    return this.#pages.get(tab)?.acting ?? false
  }

  /** The person clicked or typed in an agent's tab. */
  take(tab: number): void {
    this.#taken.add(tab)
  }

  /** Whether what is typed in the tab comes from the person. */
  isPersonTyping(tab: number): boolean {
    return this.#tabs.ownerOf(tab) === undefined || this.#taken.has(tab)
  }

  giveBack(agentId: string): void {
    for (const id of this.#tabs.ownedBy(agentId)) this.#taken.delete(id)
  }

  /** An agent is here, maybe back: it goes on with its tabs. */
  arrive(agent: Agent): void {
    clearTimeout(this.#leaving.get(agent.id))
    this.#leaving.delete(agent.id)
    for (const id of this.#tabs.ownedBy(agent.id)) this.#pages.get(id)?.resume()
  }

  /** Its tabs wait for it. The ones nobody needs close if it does not come back soon. */
  leave(agent: Agent): void {
    for (const id of this.#tabs.ownedBy(agent.id)) this.#rest(id)
    const timer = setTimeout(() => {
      this.#leaving.delete(agent.id)
      for (const id of this.#tabs.ownedBy(agent.id)) {
        const needed = this.#kept.has(id) || this.#taken.has(id) || this.#tabs.isLastSeen(id)
        // With no window, nobody could ever close what the agent left open.
        if (HIDDEN || !needed) this.#tabs.close(id)
      }
    }, BACK_WITHIN)
    this.#leaving.set(agent.id, timer)
  }

  /** The tab stops being the agent's, for good. */
  release(id: number): void {
    this.#rest(id)
    this.#tabs.release(id)
  }

  #rest(id: number): void {
    this.#pages
      .get(id)
      ?.rest()
      .catch((error: unknown) => {
        console.error('A tab was not fully left to the person:', error)
      })
  }

  async run(agent: Agent, tool: string, input: unknown): Promise<ToolResult> {
    try {
      if (!isToolName(tool)) throw new AgentError(`Unknown tool "${tool}".`)
      const result = await this.#dispatch(agent, tool, input)
      const { content } =
        typeof result === 'string' ? { content: [{ type: 'text' as const, text: result }] } : result
      return {
        content: content.map((part) =>
          part.type === 'text' ? { ...part, text: this.#asShown(agent, part.text) } : part,
        ),
      }
    } catch (error) {
      const text = this.#asShown(agent, error instanceof Error ? error.message : String(error))
      if (!(error instanceof AgentError)) console.error(`${tool} failed:`, error)
      agent.log('action', `Failed: ${text.slice(0, 160)}`)
      return { content: [{ type: 'text', text }], isError: true }
    }
  }

  /** `text` without the passwords of the sites where the agent is. */
  #asShown(agent: Agent, text: string): string {
    for (const id of this.#tabs.ownedBy(agent.id)) this.#secretsIn(id)
    return this.#given.hide(text)
  }

  /** The ones its site already has. */
  #secretsIn(tab: number): string[] {
    const origin = this.#originOf(tab)
    const { passwords, origins } = this.#vault.passwordsOf(origin)
    for (const password of passwords) this.#given.add(password, origins)
    return this.#given.of(origin)
  }

  async #dispatch(agent: Agent, tool: ToolName, input: unknown): Promise<string | ToolResult> {
    const parsed = TOOLS[tool].input.safeParse(input)
    if (!parsed.success) throw new AgentError(parsed.error.message)
    const needsControl = !['say', 'ask_human', 'wait_for_human', 'list_tabs'].includes(tool)
    if (needsControl && !(await agent.until(() => !agent.paused, HUMAN_WAIT))) {
      throw new AgentError('The person has control of your tabs. Call wait_for_human.')
    }
    // TypeScript cannot follow that the handler and the schema come from the same name.
    const handle = this.#handlers[tool] as (
      agent: Agent,
      input: unknown,
    ) => Promise<string | ToolResult>
    return agent.during(STEPS[tool], () => handle(agent, parsed.data))
  }

  #siteFor(agent: Agent, url?: string): string {
    const address = url === undefined ? this.#tabs.stateOf(this.#tabOf(agent))?.url : toUrl(url)
    if (!address) throw new AgentError('Your tab is blank: go to the site first.')
    return new URL(address).origin
  }

  #originOf(tab: number): string {
    const url = this.#tabs.stateOf(tab)?.url ?? ''
    return URL.canParse(url) ? new URL(url).origin : ''
  }

  /** The system may first ask the person whether this app can read the accounts. */
  async #unlock(): Promise<void> {
    await Promise.race([this.#vault.ready, sleep(HUMAN_WAIT)])
    if (this.#vault.isOpen) return
    throw new AgentError(
      'The accounts are still locked: the system is asking the person to let the browser read them. Tell them, then try again.',
    )
  }

  #findLogin(origin: string, name: string): LoginInfo {
    const logins = this.#vault.list(origin)
    const login = logins.find((one) => one.name.toLowerCase() === name.toLowerCase())
    if (login) return login
    const names = logins.map((one) => `"${one.name}"`).join(', ') || 'none'
    throw new AgentError(
      `No account "${name}" is saved for ${origin}. Saved: ${names}. To ask the person for it, call request_login.`,
    )
  }

  /** Goes on only if the person lets this agent use the account. */
  async #mayUse(agent: Agent, login: LoginInfo): Promise<void> {
    const outcome = await this.#desk.allow(agent, login, HUMAN_WAIT)
    if (outcome === 'no') {
      throw new AgentError(`The person did not allow you to use "${login.name}".`)
    }
    if (outcome === 'waiting') {
      throw new AgentError(
        HIDDEN
          ? `Nobody can see this hidden browser. The person has to allow "${login.name}" once with its window open, or all accounts in Settings, Agents.`
          : `The person has not answered yet whether you may use "${login.name}". Call this again to keep waiting.`,
      )
    }
  }

  /** What the agent downloaded can go back out; for any other file the person decides. */
  async #maySend(agent: Agent, origin: string, files: string[]): Promise<void> {
    const paths = files.filter((file) => !agent.hasDownloaded(file))
    if (paths.length === 0) return
    if (HIDDEN) {
      throw new AgentError(
        'Nobody can see this hidden browser to allow it. Only files that your own tabs downloaded can be sent.',
      )
    }
    const outcome = await this.#desk.allowFiles(agent, { origin, paths }, HUMAN_WAIT)
    if (outcome === 'no') throw new AgentError('The person did not allow you to send that.')
    if (outcome === 'waiting') {
      throw new AgentError('The person has not answered yet. Call this again to keep waiting.')
    }
  }

  #tabOf(agent: Agent, wanted?: number): number {
    const own = this.#tabs.ownedBy(agent.id)
    const last = this.#lastTab.get(agent.id)
    const id = wanted ?? (last !== undefined && own.includes(last) ? last : own.at(-1))
    if (id === undefined) throw new AgentError('You have no open tab: call open_tab.')
    if (!own.includes(id)) throw new AgentError(`Tab ${id} is not one of yours: call list_tabs.`)
    this.#lastTab.set(agent.id, id)
    return id
  }

  #pageOf(agent: Agent, id: number): AgentPage {
    const known = this.#pages.get(id)
    if (known) return known
    const contents = this.#tabs.contentsOf(id)
    if (!contents) throw new AgentError(`Tab ${id} is closed.`)
    const page = new AgentPage(contents, agent, () => this.#tabs.isOnScreen(id))
    this.#pages.set(id, page)
    contents.once('destroyed', () => {
      this.#pages.delete(id)
      this.#kept.delete(id)
      this.#taken.delete(id)
    })
    return page
  }

  /** Runs one step on a tab and answers with what it did and where the page is now. */
  async #act(
    agent: Agent,
    wanted: number | undefined,
    step: (page: AgentPage, id: number) => Promise<string>,
  ): Promise<string> {
    const id = this.#tabOf(agent, wanted)
    const before = new Set(this.#tabs.ownedBy(agent.id))
    const page = this.#pageOf(agent, id)
    const done = await page.do(() => step(page, id))
    agent.log('action', done)
    const opened = this.#tabs.ownedBy(agent.id).filter((tab) => !before.has(tab))
    return [
      done,
      ...page.takeNotes(),
      ...opened.map((tab) => `The page opened a new tab: ${this.#describe(tab)}`),
      this.#describe(id),
    ].join('\n')
  }

  #describe(id: number): string {
    const tab = this.#tabs.stateOf(id)
    if (!tab) return `Tab ${id} closed.`
    const as = tab.account === null ? '' : ` as "${tab.account}"`
    const problem = tab.error ? ` (did not open: ${tab.error})` : tab.loading ? ' (loading)' : ''
    return `Tab ${id}${as}: "${tab.title}" ${tab.url || 'blank'}${problem}`
  }

  async #waitForHuman(agent: Agent, ms: number): Promise<string> {
    const done = await agent.until(() => agent.needs === null && !agent.paused, ms)
    return done
      ? 'Resolved: the person says you can continue. Read the page again.'
      : 'Timeout: the person has not answered yet. Call wait_for_human to keep waiting.'
  }

  readonly #handlers: Handlers = {
    open_tab: async (agent, { url, as }) => {
      const target = url === undefined ? undefined : toUrl(url)
      if (as !== undefined && target === undefined) {
        throw new AgentError('Give the url of the site to open it as an account.')
      }
      if (as !== undefined) await this.#unlock()
      const account =
        as !== undefined && target !== undefined
          ? this.#findLogin(new URL(target).origin, as)
          : undefined
      if (account) await this.#mayUse(agent, account)
      const others = this.#tabs.ownedBy(agent.id)
      const id = await this.#tabs.openFor(agent.id, account)
      const opened = await this.#act(agent, id, async (page) => {
        if (target === undefined) return 'Opened a blank tab'
        await page.navigate(target)
        return `Opened ${new URL(target).host}`
      })
      if (others.length === 0) return opened
      const list = others.map((other) => this.#describe(other)).join('\n')
      return `${opened}\nYou also have these tabs. Close or reuse the ones you do not need:\n${list}`
    },
    list_logins: async (agent, { url }) => {
      const origin = this.#siteFor(agent, url)
      await this.#unlock()
      const lines = this.#vault.list(origin).map(({ name, kind, hasCode }) => {
        const how = kind === 'password' ? 'password' : 'code or link by email'
        return `"${name}": ${how}${hasCode ? ', 2FA code' : ''}`
      })
      if (lines.length > 0) {
        const { group, env } = this.#vault.siteFor(origin)
        const about = [group, env].filter((text) => text !== '').join(', ')
        return [`Accounts for ${origin}${about && ` (${about})`}:`, ...lines].join('\n')
      }
      return `No account is saved for ${origin}. To ask the person for one, call request_login.`
    },
    login: async (agent, { account, tab }) => {
      const id = this.#tabOf(agent, tab)
      await this.#unlock()
      const login = this.#findLogin(this.#siteFor(agent), account)
      const own = this.#tabs.accountOf(id)
      if (own && own.id !== login.id) {
        throw new AgentError(
          `This tab belongs to "${own.name}": open another with open_tab and as.`,
        )
      }
      await this.#mayUse(agent, login)
      return this.#act(agent, id, async (page) => {
        const secrets = this.#vault.reveal(login.id)
        const { domains } = this.#vault.siteFor(login.origin)
        const origins = [login.origin, ...domains]
        this.#given.add(secrets.password, origins)
        const result = await page.signIn({ origins, ...secrets })
        const text = describeSignIn(result, login)
        if (['refused', 'no-form', 'needs-username'].includes(result.end))
          throw new AgentError(`${text}.`)
        return text
      })
    },
    request_login: async (agent, { account, username = '', url }) => {
      const origin = this.#siteFor(agent, url)
      await this.#unlock()
      const outcome = await this.#desk.request(
        agent,
        { origin, name: account.trim(), username, kind: 'password', password: '', code: '' },
        HUMAN_WAIT,
      )
      if (outcome === 'yes') return `"${account}" is saved for ${origin}: call login.`
      throw new AgentError(
        outcome === 'no'
          ? 'The person does not want to add that account now.'
          : 'The person has not finished yet. Call this again to keep waiting.',
      )
    },
    list_tabs: (agent) => {
      const tabs = this.#tabs.ownedBy(agent.id).map((id) => this.#describe(id))
      return Promise.resolve(tabs.join('\n') || 'You have no open tab.')
    },
    close_tab: (agent, { tab }) => {
      const id = this.#tabOf(agent, tab)
      this.#tabs.close(id)
      agent.log('action', 'Closed a tab')
      return Promise.resolve(`Closed tab ${id}.`)
    },
    keep_tab: (agent, { tab }) => {
      const id = this.#tabOf(agent, tab)
      this.#kept.add(id)
      agent.log('action', 'Will keep a tab open for you')
      return Promise.resolve(`Tab ${id} will stay open for the person when you leave.`)
    },
    navigate: (agent, { to, tab }) =>
      this.#act(agent, tab, async (page, id) => {
        const history = this.#tabs.contentsOf(id)?.navigationHistory
        if (to === 'back' || to === 'forward') {
          const possible = to === 'back' ? history?.canGoBack() : history?.canGoForward()
          if (!possible) throw new AgentError(`There is no page to go ${to} to.`)
          if (to === 'back') history?.goBack()
          else history?.goForward()
          await page.settle()
          return `Went ${to}`
        }
        if (to === 'reload') {
          this.#tabs.contentsOf(id)?.reload()
          await page.settle()
          return 'Reloaded the page'
        }
        const url = toUrl(to)
        await page.navigate(url)
        return `Went to ${new URL(url).host}`
      }),
    read_page: async (agent, { tab }) => {
      const id = this.#tabOf(agent, tab)
      const page = this.#pageOf(agent, id)
      const text = await page.do(() => page.read())
      agent.log('action', 'Read the page')
      return [...page.takeNotes(), this.#describe(id), '', text || '(empty page)'].join('\n')
    },
    click: (agent, { ref, double, accept_dialogs: acceptDialogs, tab }) =>
      this.#act(
        agent,
        tab,
        async (page) => `Clicked "${await page.click(ref, { double, acceptDialogs })}"`,
      ),
    click_at: (agent, { x, y, tab }) =>
      this.#act(agent, tab, async (page) => {
        await page.clickAt(x, y)
        return `Clicked at ${Math.round(x)}, ${Math.round(y)}`
      }),
    type_text: (agent, { ref, text, submit, tab }) =>
      // The text itself is not shown: it can be private.
      this.#act(agent, tab, async (page) => `Typed in "${await page.type(ref, text, { submit })}"`),
    press_key: (agent, { key, tab }) =>
      this.#act(agent, tab, async (page) => {
        await page.press(key)
        return `Pressed ${key}`
      }),
    select_option: (agent, { ref, option, tab }) =>
      this.#act(
        agent,
        tab,
        async (page) => `Chose "${option}" in "${await page.selectOption(ref, option)}"`,
      ),
    scroll: (agent, { pixels, ref, tab }) =>
      this.#act(agent, tab, async (page) => {
        await page.scroll(pixels, ref)
        return `Scrolled ${pixels < 0 ? 'up' : 'down'}`
      }),
    upload_files: (agent, { ref, paths, tab }) =>
      this.#act(agent, tab, async (page, id) => {
        const files = await Promise.all(paths.map(fileAt))
        await this.#maySend(agent, this.#originOf(id), files)
        const label = await page.upload(ref, files)
        return `Gave ${paths.length === 1 ? 'a file' : `${paths.length} files`} to "${label}"`
      }),
    screenshot: async (agent, { full_page: fullPage, save_to: path, tab }) => {
      if (path !== undefined && !(isAbsolute(path) && path.endsWith('.png'))) {
        throw new AgentError('save_to must be an absolute path that ends in .png.')
      }
      const id = this.#tabOf(agent, tab)
      const page = this.#pageOf(agent, id)
      const data = await page.do(() => page.screenshot(fullPage, this.#secretsIn(id)))
      if (path !== undefined) await savePicture(path, data)
      agent.log('action', 'Took a screenshot')
      return {
        content: [
          { type: 'text', text: this.#describe(id) + (path ? `\nSaved to ${path}` : '') },
          { type: 'image', data, mimeType: 'image/png' },
        ],
      }
    },
    wait_for_text: (agent, { text, gone, seconds, tab }) =>
      this.#act(agent, tab, async (page) => {
        const met = await page.waitFor(text, {
          gone,
          timeoutMs: seconds * 1000,
          asShown: (shown) => this.#asShown(agent, shown),
        })
        if (!met) {
          throw new AgentError(
            `"${text}" ${gone ? 'is still there' : 'did not appear'} after ${seconds}s.`,
          )
        }
        return `"${text}" ${gone ? 'is gone' : 'is on the page'}`
      }),
    wait_for_download: async (agent, { seconds }) => {
      if (!(await agent.until(() => agent.hasDownload, seconds * 1000))) {
        throw new AgentError(`No download finished within ${seconds}s.`)
      }
      return `Downloaded to ${agent.takeDownload() ?? ''}`
    },
    page_problems: async (agent, { tab }) => {
      const page = this.#pageOf(agent, this.#tabOf(agent, tab))
      const problems = await page.do(() => Promise.resolve(page.takeProblems()))
      // Cut only once hidden: a part of a password would not be recognised.
      const shown = problems.map((problem) => this.#asShown(agent, problem).slice(0, LONGEST))
      return shown.join('\n') || 'No problems since the last call.'
    },
    release_tab: (agent, { tab }) => {
      const id = this.#tabOf(agent, tab)
      this.release(id)
      agent.log('action', 'Gave you a tab')
      return Promise.resolve(`Tab ${id} is now the person's: you cannot use it any more.`)
    },
    say: (agent, { message }) => {
      agent.log('message', message)
      return Promise.resolve('Shown.')
    },
    ask_human: (agent, { request, tab }) => {
      const id = this.#tabs.ownedBy(agent.id).length > 0 ? this.#tabOf(agent, tab) : null
      agent.ask(request)
      this.#notify(agent, request, id)
      return this.#waitForHuman(agent, HUMAN_WAIT)
    },
    wait_for_human: (agent, { seconds }) => this.#waitForHuman(agent, seconds * 1000),
  }
}

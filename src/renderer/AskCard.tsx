import { type CSSProperties, Fragment, type ReactNode, useRef, useState } from 'react'
import { hostOf, hostParts, isLocalHost } from '../shared/address.ts'
import { isAgentPrompt, type AgentPrompt, type LoginAnswer } from '../shared/logins.ts'
import { visible } from '../shared/unseen.ts'
import { AskedAccount } from './AskedAccount.tsx'
import { colorOf } from './agent-status.ts'
import { FILE, KEY } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { PermissionCard } from './PermissionCard.tsx'
import { SaveCard } from './SaveCard.tsx'
import { useOverlayFit } from './useOverlayFit.ts'
import { useReady } from './use-ready.ts'
import type { Texts } from '../shared/i18n/en.ts'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

function splitFilePath(filePath: string): { dir: string; name: string } {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  if (slash < 0 || slash === filePath.length - 1) return { dir: '', name: filePath }
  return { dir: filePath.slice(0, slash + 1), name: filePath.slice(slash + 1) }
}

/**
 * A file or folder name that cannot pass for another: what is unseen is shown, and no part of it
 * between dots and slashes moves past another, whatever it is written in.
 */
function FileName({ name }: { name: string }) {
  return (
    <bdi dir="ltr" className="file-name">
      {visible(name)
        .split(/([./\\])/)
        .map((part, index) => (index % 2 === 1 ? part : <bdi key={index}>{part}</bdi>))}
    </bdi>
  )
}

/** The text with each of these kept apart, so that none reorders what is around it. */
function isolated(
  text: string,
  names: string[],
  show: (name: string) => ReactNode = (name) => <bdi>{name}</bdi>,
): ReactNode {
  const escaped = names
    .filter((name) => name !== '')
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (escaped.length === 0) return text
  return text
    .split(new RegExp(`(${escaped.join('|')})`))
    .map((part, index) => (index % 2 === 1 ? <Fragment key={index}>{show(part)}</Fragment> : part))
}

/** The site, on a line of its own that no name can push away; it breaks only before its end. */
function Site({ host }: { host: string }) {
  const { ask } = useText()
  const { labels, end } = hostParts(host)
  return (
    <p className="ask-site" id="ask-site">
      <small>{ask.site}</small>
      <bdi>
        {labels.map((label, index) => (
          <Fragment key={index}>
            {label}.<wbr />
          </Fragment>
        ))}
        <span className="ask-site-end">{end}</span>
      </bdi>
    </p>
  )
}

/** What the card says. `scope` is what "Always on this site" covers, when the card offers it. */
function wordsOf(
  prompt: AgentPrompt,
  agent: string,
  site: string,
  { ask }: Texts,
): { title: string; why: string; scope: string | null } {
  switch (prompt.kind) {
    case 'use':
      return { title: ask.use(agent, site), why: ask.useWhy(agent), scope: ask.useAlways }
    case 'files':
      return {
        title: ask.files(agent, prompt.paths.length, site),
        why: ask.filesWhy,
        scope: ask.filesAlways,
      }
    case 'download':
      return {
        title: ask.download(agent, prompt.names.length, site),
        why: ask.downloadWhy(agent, prompt.names.length),
        // Without a site to name there is nothing to keep.
        scope: site === '' ? null : ask.downloadAlways,
      }
    case 'add':
      return { title: ask.add(agent), why: ask.addWhy(agent), scope: null }
    case 'new':
      return { title: ask.new(agent, site), why: ask.newWhy(agent), scope: ask.newAlways }
    case 'change':
      return { title: ask.change(agent), why: ask.changeWhy(agent), scope: null }
  }
}

function Card({ prompt, agent }: { prompt: AgentPrompt; agent: string }) {
  const texts = useText()
  const { ask } = texts
  const isReady = useReady()
  const [error, setError] = useState('')
  const { origin } = prompt
  const parsed = URL.canParse(origin) ? new URL(origin) : null
  const host = hostOf(origin)
  const hostname = parsed?.hostname ?? ''
  const protocol = parsed?.protocol ?? ''
  // The agent chose its name: it must not close the quotes that the title puts around it.
  const quoted = agent.replace(/(?!['‘’])\p{Quotation_Mark}|\u2033/gu, "'")
  const { title, why, scope } = wordsOf(prompt, quoted, host, texts)
  const listed =
    prompt.kind === 'files' ? prompt.paths : prompt.kind === 'download' ? prompt.names : null
  const button = (
    label: string,
    type: Exclude<LoginAnswer['type'], 'save' | 'fill'>,
    look = 'secondary',
  ) => (
    <button
      className={look}
      onClick={() => {
        if (!isReady) return
        window.browser.run({ type: 'answer-login', id: prompt.id, answer: { type } }).catch(() => {
          setError(ask.failed)
        })
      }}
    >
      {label}
    </button>
  )
  return (
    <section
      className="overlay-surface ask-card"
      role="alertdialog"
      aria-labelledby="ask"
      aria-describedby={host === '' ? 'why' : 'ask-site why'}
    >
      <header>
        <span className="ask-key">{listed ? FILE : KEY}</span>
        <div>
          <h1 id="ask">{isolated(title, [quoted, host])}</h1>
          <p className="label">
            {'folder' in prompt
              ? isolated(ask.worksIn(prompt.folder), [prompt.folder], (folder) => (
                  <FileName name={folder} />
                ))
              : ask.waiting}
          </p>
        </div>
      </header>
      {host !== '' && <Site host={host} />}
      {'name' in prompt && (
        <div className="ask-account">
          <Monogram host={host} />
          <div>
            <strong className="label">
              <bdi>{prompt.name}</bdi>
            </strong>
            {prompt.kind === 'new' && (
              <span className="label">
                <bdi>{prompt.username}</bdi>
              </span>
            )}
          </div>
          {'env' in prompt && prompt.env && <span className="ask-env">{prompt.env}</span>}
        </div>
      )}
      {listed && (
        <ul className="ask-files">
          {listed.map((filePath, index) => {
            const { dir, name } = splitFilePath(filePath)
            return (
              <li key={`${index}:${filePath}`}>
                {dir && (
                  <span className="ask-file-dir">
                    <FileName name={dir} />
                  </span>
                )}
                <span className="ask-file-name">
                  <FileName name={name} />
                </span>
                {prompt.kind === 'files' && (
                  <button
                    className="secondary"
                    onClick={() => {
                      window.browser
                        .run({ type: 'show-asked-file', id: prompt.id, index })
                        .catch((failure: unknown) => {
                          setError(messageOf(failure))
                        })
                    }}
                  >
                    {texts.downloads.showInFolder}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <p id="why">{isolated(why, [quoted])}</p>
      {scope !== null && <p className="ask-scope">{scope}</p>}
      {protocol === 'http:' && !isLocalHost(hostname) && (
        <p className="ask-warning">{ask.notEncrypted}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {prompt.kind === 'add' ? (
        <AskedAccount prompt={prompt} />
      ) : (
        <footer>
          {button(ask.deny, 'no')}
          {scope !== null && button(ask.always, 'always')}
          {button(ask.yes[prompt.kind], 'now', 'primary')}
        </footer>
      )}
    </section>
  )
}

function AskShell({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  const shellRef = useRef<HTMLDivElement>(null)
  useOverlayFit('ask-size', shellRef)
  return (
    <div ref={shellRef} className="overlay-shell ask" style={style}>
      {children}
    </div>
  )
}

/** What an agent asks about accounts, or a site about this computer, or an offer to save, in a view of its own above the page. */
export function AskCard({ state }: { state: BrowserState }) {
  const prompt = state.loginPrompt
  if (!prompt || !isAgentPrompt(prompt)) {
    if (!state.prompt && !prompt) return null
    return (
      <AskShell>
        {state.prompt ? (
          <PermissionCard key={state.prompt.id} prompt={state.prompt} tabs={state.tabs} />
        ) : (
          prompt && <SaveCard key={prompt.id} prompt={prompt} />
        )}
      </AskShell>
    )
  }
  const agent = state.agents.find((one) => one.id === prompt.agentId)
  return (
    <AskShell style={agent && colorOf(agent)}>
      {/* The name as it was when the card was made: it does not change under the person's eyes. */}
      <Card key={prompt.id} prompt={prompt} agent={prompt.agent} />
    </AskShell>
  )
}

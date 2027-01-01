import { useState, type ReactNode } from 'react'
import type { Texts } from '../../../shared/i18n/en.ts'
import {
  isAllowedByChoice,
  agentMarkIn,
  isStillAllowed,
  type AgentAction,
  type AgentPermission,
  type LoginInfo,
  type StillAllowed,
} from '../../../shared/logins.ts'
import type { Settings } from '../../../shared/settings.ts'
import { hostOf, siteNameOf } from '../../../shared/permissions.ts'
import { quotedName, visible } from '../../../shared/unseen.ts'
import {
  CHECK,
  DOWNLOAD,
  INFO,
  KEY,
  SEARCH,
  SHIELD,
  TRASH,
  UPLOAD,
  USERS,
  WARN,
} from '../../icons.tsx'
import { FileName } from '../../FileName.tsx'
import { Empty } from '../Empty.tsx'
import { focusAfterRemoving } from '../focus.ts'
import { isolated } from '../../isolated.tsx'
import { Monogram } from '../../Monogram.tsx'
import { SearchField } from '../../SearchField.tsx'
import { useText } from '../../text.ts'

/** With fewer than this the whole list is in sight. */
const SEARCHED_FROM = 8

const ICONS: Record<AgentAction, ReactNode> = {
  'sign-in': KEY,
  create: USERS,
  upload: UPLOAD,
  download: DOWNLOAD,
}

/** What the row says was allowed, and the names in it that others chose. */
function labelOf(
  { action, account, origin }: AgentPermission,
  { record }: Texts['agents'],
): { text: string; names: string[] } {
  if (action !== 'sign-in') return { text: record[action], names: [] }
  if (!account) return { text: record.anyAccount, names: [] }
  const name = quotedName(account.name, siteNameOf(origin))
  return { text: record.oneAccount(name), names: [name] }
}

/** What tells the account of a row from one named like it. */
function aboutOf(
  { account }: AgentPermission,
  logins: LoginInfo[],
  markOf: ReturnType<typeof agentMarkIn>,
  words: Texts['accounts'],
): string[] {
  const login = logins.find(({ id }) => id === account?.id)
  if (!login) return []
  const username = visible(login.username) || words.noUsername
  const mark = markOf(login)
  return mark ? [username, words.agentMarks[mark]] : [username]
}

/** Who it was given to: a program, and the folder it was in, each shown by itself. */
function whoOf(
  { agent }: AgentPermission,
  { record }: Texts['agents'],
): { name: string; folder: string } {
  if (agent === null) return { name: record.allAgents, folder: '' }
  return { name: agent.name, folder: agent.folder }
}

/** What a removed row says: only what is so with what is left. */
function removedText(
  { agent }: AgentPermission,
  still: StillAllowed,
  { record }: Texts['agents'],
): string {
  if (still === 'choice') return record.removedCovered
  if (still === 'permission') return record.removedStill
  if (still === 'part') return record.removedPartly
  return agent === null ? record.removed : record.removedFor(agent.name)
}

interface Removed {
  permission: AgentPermission
  /** Where its row was, which is where it says that it went. */
  index: number
  /** What `still` was said about: with anything of it changed, it may be false. */
  seen: string
  /** Known once the removal is done. */
  still?: StillAllowed
}

function basisOf(permissions: AgentPermission[], settings: Settings, removedId: string): string {
  const { agentAccounts, agentUploads, agentDownloads } = settings
  const others = permissions.map(({ id }) => id).filter((id) => id !== removedId)
  return JSON.stringify([agentAccounts, agentUploads, agentDownloads, others])
}

/** The permissions kept, with a row left in the place of each one removed here. */
function rowsOf(permissions: AgentPermission[], removed: Removed[]) {
  const kept = new Set(permissions.map(({ id }) => id))
  const rows: { permission: AgentPermission; gone?: Removed }[] = permissions.map((permission) => ({
    permission,
  }))
  for (const gone of removed.toSorted((one, other) => one.index - other.index)) {
    const { permission, index } = gone
    if (!kept.has(permission.id)) rows.splice(index, 0, { permission, gone })
  }
  return rows
}

interface Props {
  permissions: AgentPermission[]
  /** The accounts the rows are about, for their usernames. */
  logins: LoginInfo[]
  settings: Settings
  /** False while the system has not let the browser read the vault. */
  isOpen: boolean
  isReadable: boolean
}

/** Every "always" the person gave, site by site, and the one place to take each back. */
export function PermissionsScreen({ permissions, logins, settings, isOpen, isReadable }: Props) {
  const { agents: words, accounts, settings: titles, vault, locale } = useText()
  const { record } = words
  const [query, setQuery] = useState('')
  const [removed, setRemoved] = useState<Removed[]>([])
  const [failed, setFailed] = useState('')
  /** The removal read out last: what its row says now is what is said. */
  const [saidOf, setSaidOf] = useState('')
  const remove = (button: HTMLElement, permission: AgentPermission, index: number): void => {
    const { id } = permission
    setFailed('')
    setRemoved((known) => [
      ...known.filter((one) => one.permission.id !== id),
      { permission, index, seen: basisOf(permissions, settings, id) },
    ])
    focusAfterRemoving(button, 'li.permission', 'button.remove')
    window.browser.run({ type: 'remove-agent-permission', id }).then(
      (still) => {
        if (!isStillAllowed(still)) return
        setRemoved((known) =>
          known.map((one) => (one.permission.id === id ? { ...one, still } : one)),
        )
        setSaidOf(id)
      },
      () => {
        setRemoved((known) => known.filter((one) => one.permission.id !== id))
        setFailed(id)
      },
    )
  }

  const isCovered = ({ action }: AgentPermission): boolean => isAllowedByChoice(action, settings)
  /** What the row of a removed permission says, which has to be so now and not only when removed. */
  const goneText = ({ permission, still, seen }: Removed): string => {
    if (isCovered(permission)) return record.removedCovered
    if (still === undefined) return ''
    if (seen !== basisOf(permissions, settings, permission.id)) return record.removedOnly
    return removedText(permission, still, words)
  }
  const rows = rowsOf(permissions, removed).map((row, index) => ({ ...row, index }))
  // From the rows: one given again is no longer said to be removed.
  const lastSaid = rows.find(({ permission, gone }) => gone && permission.id === saidOf)?.gone
  const isSearched = rows.length >= SEARCHED_FROM
  const markOf = agentMarkIn(logins)
  const needle = isSearched ? query.trim().toLowerCase() : ''
  const shown = rows.filter(({ permission }) => {
    const { name, folder } = whoOf(permission, words)
    const about = aboutOf(permission, logins, markOf, accounts)
    return [
      siteNameOf(permission.origin),
      labelOf(permission, words).text,
      ...about,
      name,
      folder,
    ].some((text) => text.toLowerCase().includes(needle))
  })
  const sites = [...Map.groupBy(shown, ({ permission }) => permission.origin)]
  const isAllOpen =
    settings.agentAccounts === 'create' &&
    settings.agentUploads === 'any-site' &&
    settings.agentDownloads === 'any-site'
  const isKnown = isOpen && isReadable

  return (
    <>
      <header>
        <h1>{titles.permissions}</h1>
        <p>{isKnown && rows.length === 0 ? record.emptyHint : record.hint}</p>
      </header>
      <span className="sr-only" role="status" aria-live="polite">
        {lastSaid && goneText(lastSaid)}
      </span>
      {!isOpen ? (
        <Empty icon={KEY} title={accounts.locked} hint={accounts.lockedHint} />
      ) : !isReadable ? (
        <div role="alert">
          <Empty icon={WARN} title={vault.unreadable} hint={record.unreadableHint} />
        </div>
      ) : rows.length === 0 ? (
        <Empty
          icon={SHIELD}
          title={isAllOpen ? record.noneSaved : record.none}
          hint={isAllOpen ? record.noneSavedHint : record.noneHint}
        />
      ) : (
        <>
          {permissions.some(isCovered) && (
            <p className="record-note">
              {INFO}
              <span>{record.coveredNote}</span>
            </p>
          )}
          {isSearched && (
            <SearchField
              value={query}
              label={record.search}
              placeholder={record.searchHint}
              onChange={setQuery}
            />
          )}
          {sites.length === 0 && (
            <Empty icon={SEARCH} title={record.notFound} hint={record.notFoundHint} />
          )}
          {sites.map(([origin, own]) => {
            const site = siteNameOf(origin)
            return (
              <ul key={origin} className="card grants" aria-label={site}>
                <li className="site-head">
                  <Monogram host={hostOf(origin)} />
                  <strong className="site-name">{site}</strong>
                </li>
                {own.map(({ permission, gone, index }) => {
                  const { id, action, at } = permission
                  const label = labelOf(permission, words)
                  const who = whoOf(permission, words)
                  const about = aboutOf(permission, logins, markOf, accounts)
                  const quiet = about.map((text) => (
                    <span key={text} className="grant-about">
                      {' '}
                      · <bdi>{text}</bdi>
                    </span>
                  ))
                  if (gone) {
                    return (
                      <li key={id} className="permission removed" data-id={id}>
                        <span className="permission-icon">{CHECK}</span>
                        <span className="grant">
                          <strong>{goneText(gone)}</strong>
                          <small>
                            {isolated(label.text, label.names)}
                            {quiet}
                          </small>
                        </span>
                      </li>
                    )
                  }
                  const date =
                    at === null ? (
                      <span className="undated">{record.undated}</span>
                    ) : (
                      new Date(at).toLocaleDateString(locale, { dateStyle: 'medium' })
                    )
                  return (
                    <li key={id} className="permission" data-id={id}>
                      <span className="permission-icon">{ICONS[action]}</span>
                      <span className="grant">
                        <strong>
                          {isolated(label.text, label.names)}
                          {quiet}
                          {isCovered(permission) && (
                            <span className="chip-covered">{record.covered}</span>
                          )}
                        </strong>
                        <small>
                          <bdi>{who.name}</bdi>
                          {who.folder === '' && <> · {date}</>}
                        </small>
                        {who.folder !== '' && (
                          <small>
                            <FileName name={who.folder} /> · {date}
                          </small>
                        )}
                        {failed === id && (
                          <small className="permission-error" role="alert">
                            {record.failed}
                          </small>
                        )}
                      </span>
                      <button
                        type="button"
                        className="icon remove"
                        aria-label={record.remove([label.text, ...about].join(' · '), site)}
                        title={record.remove([label.text, ...about].join(' · '), site)}
                        onClick={(event) => {
                          remove(event.currentTarget, permission, index)
                        }}
                      >
                        {TRASH}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )
          })}
        </>
      )}
    </>
  )
}

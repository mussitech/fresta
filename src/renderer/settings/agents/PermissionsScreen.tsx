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
import { siteNameOf } from '../../../shared/permissions.ts'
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
import { SiteCard } from '../SiteCard.tsx'
import { useRemovals, type Removal } from '../useRemovals.ts'
import { isolated } from '../../isolated.tsx'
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

function basisOf(permissions: AgentPermission[], settings: Settings, removedId: string): string {
  const { agentAccounts, agentUploads, agentDownloads } = settings
  const others = permissions.map(({ id }) => id).filter((id) => id !== removedId)
  return JSON.stringify([agentAccounts, agentUploads, agentDownloads, others])
}

interface Props {
  permissions: AgentPermission[]
  /** The accounts the rows are about, for their usernames. */
  logins: LoginInfo[]
  settings: Settings
  /** False while the system has not let the browser read the vault. */
  isOpen: boolean
  isReadable: boolean
  needsKeyring: boolean
}

/** Every "always" the person gave, site by site, and the one place to take each back. */
export function PermissionsScreen({
  permissions,
  logins,
  settings,
  isOpen,
  isReadable,
  needsKeyring,
}: Props) {
  const { agents: words, accounts, settings: titles, vault, locale } = useText()
  const { record } = words
  const [query, setQuery] = useState('')
  const { failed, saidOf, remove, rowsOf } = useRemovals<AgentPermission>()

  const isCovered = ({ action }: AgentPermission): boolean => isAllowedByChoice(action, settings)
  /** What the row of a removed permission says, which has to be so now and not only when removed. */
  const goneText = ({ item, answer, seen }: Removal<AgentPermission>): string => {
    if (isCovered(item)) return record.removedCovered
    if (!isStillAllowed(answer)) return ''
    if (seen !== basisOf(permissions, settings, item.id)) return record.removedOnly
    return removedText(item, answer, words)
  }
  const rows = rowsOf(permissions)
  // From the rows: one given again is no longer said to be removed.
  const lastSaid = rows.find(({ item, gone }) => gone && item.id === saidOf)?.gone
  const isSearched = rows.length >= SEARCHED_FROM
  const markOf = agentMarkIn(logins)
  const needle = isSearched ? query.trim().toLowerCase() : ''
  const shown = rows.filter(({ item: permission }) => {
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
  const sites = [...Map.groupBy(shown, ({ item }) => item.origin)]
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
          <Empty
            icon={WARN}
            title={needsKeyring ? vault.keyringClosed : vault.unreadable}
            hint={record.unreadableHint}
          />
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
              <SiteCard key={origin} origin={origin}>
                {own.map(({ item: permission, gone, index }) => {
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
                          remove(
                            event.currentTarget,
                            permission,
                            index,
                            () => window.browser.run({ type: 'remove-agent-permission', id }),
                            basisOf(permissions, settings, id),
                          )
                        }}
                      >
                        {TRASH}
                      </button>
                    </li>
                  )
                })}
              </SiteCard>
            )
          })}
        </>
      )}
    </>
  )
}

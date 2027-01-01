import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Texts } from '../../../shared/i18n/en.ts'
import { hostOf } from '../../../shared/address.ts'
import {
  isAllowedByChoice,
  isStillAllowed,
  type AgentAction,
  type AgentPermission,
  type StillAllowed,
} from '../../../shared/logins.ts'
import type { Settings } from '../../../shared/settings.ts'
import { visible } from '../../../shared/unseen.ts'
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

function labelOf({ action, account }: AgentPermission, { record }: Texts['agents']): string {
  if (action === 'sign-in') return account ? record.oneAccount(account.name) : record.anyAccount
  return record[action]
}

function whoOf({ agent }: AgentPermission, { record }: Texts['agents']): string {
  if (agent === null) return record.allAgents
  const { name, folder } = agent
  return folder === '' ? name : record.inFolder(name, visible(folder))
}

/** An http address is another site than the https one of the same name: it says so. */
function siteNameOf(origin: string): string {
  return origin.startsWith('https://') ? hostOf(origin) : origin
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

function Empty({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="record-empty">
      {icon}
      <strong>{title}</strong>
      <span>{text}</span>
    </div>
  )
}

interface Props {
  permissions: AgentPermission[]
  settings: Settings
  /** False while the system has not let the browser read the vault. */
  isOpen: boolean
  isReadable: boolean
}

/** Every "always" the person gave, site by site, and the one place to take each back. */
export function PermissionsScreen({ permissions, settings, isOpen, isReadable }: Props) {
  const { agents: words, accounts, settings: titles, vault, locale } = useText()
  const { record } = words
  const [query, setQuery] = useState('')
  const [removed, setRemoved] = useState<Removed[]>([])
  const [failed, setFailed] = useState('')
  const [said, setSaid] = useState('')
  const section = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  /** The permission whose button had the focus, until its row is gone. */
  const leaving = useRef<string | null>(null)

  // After a removal the focus goes to the next button, else the one before, else the title.
  useEffect(() => {
    const id = leaving.current
    if (id === null || permissions.some((permission) => permission.id === id)) return
    leaving.current = null
    const rows = [...(section.current?.querySelectorAll<HTMLElement>('li.permission') ?? [])]
    const at = rows.findIndex((row) => row.dataset['id'] === id)
    const near = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).toReversed()]
    const button = near.map((row) => row.querySelector('button')).find((one) => one !== null)
    const target = button ?? title.current
    target?.focus()
  })

  const remove = (permission: AgentPermission, index: number): void => {
    const { id } = permission
    setFailed('')
    setRemoved((known) => [
      ...known.filter((one) => one.permission.id !== id),
      { permission, index, seen: basisOf(permissions, settings, id) },
    ])
    leaving.current = id
    window.browser.run({ type: 'remove-agent-permission', id }).then(
      (still) => {
        if (!isStillAllowed(still)) return
        setRemoved((known) =>
          known.map((one) => (one.permission.id === id ? { ...one, still } : one)),
        )
        setSaid(removedText(permission, still, words))
      },
      () => {
        leaving.current = null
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
  const isSearched = rows.length >= SEARCHED_FROM
  const needle = isSearched ? query.trim().toLowerCase() : ''
  const shown = rows.filter(({ permission }) =>
    [siteNameOf(permission.origin), labelOf(permission, words), whoOf(permission, words)].some(
      (text) => text.toLowerCase().includes(needle),
    ),
  )
  const sites = [...Map.groupBy(shown, ({ permission }) => permission.origin)]
  const isAllOpen =
    settings.agentAccounts === 'create' &&
    settings.agentUploads === 'any-site' &&
    settings.agentDownloads === 'any-site'
  const isKnown = isOpen && isReadable

  return (
    <>
      <header>
        <h1 ref={title} tabIndex={-1}>
          {titles.permissions}
        </h1>
        <p>{isKnown && rows.length === 0 ? record.emptyHint : record.hint}</p>
      </header>
      <section className="card record" ref={section}>
        <span className="sr-only" role="status" aria-live="polite">
          {said}
        </span>
        {!isOpen ? (
          <Empty icon={KEY} title={accounts.locked} text={accounts.lockedHint} />
        ) : !isReadable ? (
          <div role="alert">
            <Empty icon={WARN} title={vault.unreadable} text={record.unreadableHint} />
          </div>
        ) : rows.length === 0 ? (
          <Empty
            icon={SHIELD}
            title={isAllOpen ? record.noneSaved : record.none}
            text={isAllOpen ? record.noneSavedHint : record.noneHint}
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
              <div className="record-search">
                <SearchField
                  value={query}
                  label={record.search}
                  placeholder={record.searchHint}
                  onChange={setQuery}
                />
              </div>
            )}
            {sites.length === 0 && (
              <Empty icon={SEARCH} title={record.notFound} text={record.notFoundHint} />
            )}
            {sites.map(([origin, own]) => {
              const site = siteNameOf(origin)
              return (
                <ul key={origin} className="grants site-rules" aria-label={site}>
                  <li className="site-head">
                    <Monogram host={hostOf(origin)} />
                    <strong className="site-name">{site}</strong>
                  </li>
                  {own.map(({ permission, gone, index }) => {
                    const { id, action, at } = permission
                    const label = labelOf(permission, words)
                    if (gone) {
                      return (
                        <li key={id} className="permission removed" data-id={id}>
                          <span className="permission-icon">{CHECK}</span>
                          <span className="grant">
                            <strong>{goneText(gone)}</strong>
                            <small>{label}</small>
                          </span>
                        </li>
                      )
                    }
                    return (
                      <li key={id} className="permission" data-id={id}>
                        <span className="permission-icon">{ICONS[action]}</span>
                        <span className="grant">
                          <strong>
                            {label}
                            {isCovered(permission) && (
                              <span className="chip-covered">{record.covered}</span>
                            )}
                          </strong>
                          <small>
                            <bdi>{whoOf(permission, words)}</bdi> ·{' '}
                            {at === null ? (
                              <span className="undated">{record.undated}</span>
                            ) : (
                              new Date(at).toLocaleDateString(locale, { dateStyle: 'medium' })
                            )}
                          </small>
                          {failed === id && (
                            <small className="permission-error" role="alert">
                              {record.failed}
                            </small>
                          )}
                        </span>
                        <button
                          type="button"
                          className="icon remove"
                          aria-label={record.remove(label, site)}
                          title={record.remove(label, site)}
                          onClick={() => {
                            remove(permission, index)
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
      </section>
    </>
  )
}

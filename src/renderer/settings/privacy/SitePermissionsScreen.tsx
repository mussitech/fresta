import { useState, type ReactNode } from 'react'
import { siteNameOf } from '../../../shared/permissions.ts'
import type { Texts } from '../../../shared/i18n/en.ts'
import type { AgentPermission } from '../../../shared/logins.ts'
import type { Permission, RuleSubject, SiteRule } from '../../../shared/permissions.ts'
import type { Settings } from '../../../shared/settings.ts'
import type { SettingsSection } from '../../../shared/settings-screens.ts'
import { siteDecisions, type SiteDecision } from '../../../shared/site-decisions.ts'
import type { BrowserCommand } from '../../../shared/types.ts'
import {
  BELL,
  CAMERA,
  CHECK,
  COPY,
  FILE,
  GLOBE,
  INFO,
  MICROPHONE,
  NETWORK,
  ORBIT,
  SCREEN,
  SEARCH,
  SHIELD,
  SHIELD_OFF,
  TRASH,
  WARN,
  WINDOW,
} from '../../icons.tsx'
import { SearchField } from '../../SearchField.tsx'
import { useText } from '../../text.ts'
import { Empty } from '../Empty.tsx'
import { SiteCard } from '../SiteCard.tsx'
import { useRemovals, type Removal } from '../useRemovals.ts'

/** With fewer than this the whole list is in sight. */
const SEARCHED_FROM = 8

const ICONS: Record<RuleSubject, ReactNode> = {
  camera: CAMERA,
  microphone: MICROPHONE,
  geolocation: GLOBE,
  notifications: BELL,
  'clipboard-read': COPY,
  openExternal: WINDOW,
  files: FILE,
  'display-capture': SCREEN,
  'local-network': NETWORK,
} satisfies Record<Permission | 'files', ReactNode>

interface Row {
  icon: ReactNode
  label: string
  detail: string
}

function rowOf(decision: SiteDecision, { adBlock }: Settings, words: Texts): Row {
  const { site } = words.privacy
  if (decision.kind === 'permission') {
    const { permission, app, answer } = decision.rule
    return {
      icon: ICONS[permission],
      label: [words.permission.names[permission], app].join(' ').trim(),
      // Only of the local network is a no kept; of the others it ends with the browser.
      detail:
        permission === 'local-network' && answer === 'no'
          ? words.permission.alwaysBlocked
          : words.permission.answers[answer],
    }
  }
  if (decision.kind === 'ads') {
    return { icon: SHIELD_OFF, label: site.ads, detail: adBlock ? site.adsAllowed : site.adsOff }
  }
  if (decision.kind === 'certificate') {
    return { icon: WARN, label: site.certificate, detail: site.certificateHint }
  }
  return { icon: ORBIT, label: site.agents, detail: site.agentsHint }
}

/** What takes a decision back; what agents may do is only taken back where they are. */
function removalOf(decision: SiteDecision): BrowserCommand | null {
  if (decision.kind === 'permission') return { type: 'forget-permission', rule: decision.rule }
  if (decision.kind === 'ads') return { type: 'remove-ad-block-allow', host: decision.host }
  if (decision.kind === 'certificate') {
    return { type: 'revoke-certificate-origin', origin: decision.origin }
  }
  return null
}

function removeLabelOf(decision: SiteDecision, { label }: Row, words: Texts): string {
  const site = siteNameOf(decision.origin)
  if (decision.kind === 'ads') return words.privacy.adBlockRemove(decision.host)
  if (decision.kind === 'certificate') return words.privacy.site.removeCertificate(site)
  return words.permission.forget(label, site)
}

/** A page already open goes on with what these gave it, such as a camera that is recording. */
const HELD_BY_PAGES: readonly RuleSubject[] = [
  'camera',
  'microphone',
  'geolocation',
  'local-network',
]

/** The choices by which agents do not ask, and the screen where the first of them is made. */
function generalChoicesOf({ agentAccounts, agentUploads, agentDownloads }: Settings, words: Texts) {
  const { site } = words.privacy
  const open = [
    agentAccounts !== 'ask' && site.signsIn,
    agentAccounts === 'create' && site.creates,
    agentUploads === 'any-site' && site.uploads,
    agentDownloads === 'any-site' && site.downloads,
  ].filter((choice) => choice !== false)
  const section: SettingsSection = agentAccounts === 'ask' ? 'agents/files' : 'agents/accounts'
  // Downloading without asking is how Fresta comes: said, but not as a warning.
  const isDefault = open.length === 1 && open[0] === site.downloads
  return { open, section, isDefault }
}

function removedText(
  { item, isDone }: Removal<SiteDecision>,
  { adBlock }: Settings,
  words: Texts,
): string {
  if (!isDone) return ''
  const { site } = words.privacy
  if (item.kind === 'certificate') return site.removedCertificate
  if (item.kind === 'permission') {
    const { permission, answer } = item.rule
    // A page never got what was refused.
    return answer !== 'no' && HELD_BY_PAGES.includes(permission) ? site.removedInUse : site.removed
  }
  return adBlock ? site.removedAds : site.removedAdsOff
}

const openSettings = (section: SettingsSection): void => {
  void window.browser.run({ type: 'open-settings', section })
}

interface Props {
  rules: SiteRule[]
  certificates: string[]
  permissions: AgentPermission[]
  settings: Settings
  /** False while the system has not let the browser read the vault. */
  isOpen: boolean
  isReadable: boolean
}

/** Everything already decided about each site, and the way back from each. */
export function SitePermissionsScreen({
  rules,
  certificates,
  permissions,
  settings,
  isOpen,
  isReadable,
}: Props) {
  const words = useText()
  const { privacy, settings: titles } = words
  const { site: texts } = privacy
  const [query, setQuery] = useState('')
  const { removed, failed, saidOf, remove, rowsOf } = useRemovals<SiteDecision>()
  const choices = generalChoicesOf(settings, words)

  const rows = rowsOf(
    siteDecisions({
      rules,
      adBlockAllow: settings.adBlockAllow,
      certificates,
      agentPermissions: permissions,
      shown: removed.map(({ item }) => item.origin),
    }),
  )
  const lastSaid = rows.find(({ item, gone }) => gone && item.id === saidOf)?.gone
  const isSearched = rows.length >= SEARCHED_FROM
  const needle = isSearched ? query.trim().toLowerCase() : ''
  const shown = rows.filter(({ item }) =>
    [siteNameOf(item.origin), rowOf(item, settings, words).label].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  )
  const sites = [...Map.groupBy(shown, ({ item }) => item.origin)]
  const hasAgentRow = shown.some(({ item }) => item.kind === 'agents')

  return (
    <>
      <header>
        <h1>{titles.sitePermissions}</h1>
        <p>{words.permission.hint}</p>
      </header>
      <span className="sr-only" role="status" aria-live="polite">
        {lastSaid && removedText(lastSaid, settings, words)}
      </span>
      {choices.open.length > 0 && (
        <div className={choices.isDefault ? 'record-note calm' : 'record-note'}>
          {INFO}
          <span>{texts.generalChoices(choices.open.join(', '))}</span>
          <button
            type="button"
            className="secondary compact"
            onClick={() => {
              openSettings(choices.section)
            }}
          >
            {texts.openChoice}
          </button>
        </div>
      )}
      {(!isOpen || !isReadable) && (
        <p className="record-note">
          {WARN}
          <span>{texts.agentsUnknown}</span>
        </p>
      )}
      {isSearched && (
        <SearchField
          value={query}
          label={texts.search}
          placeholder={texts.searchHint}
          onChange={setQuery}
        />
      )}
      {/* With the vault shut there may be decisions that cannot be seen: the note above says so. */}
      {rows.length === 0
        ? isOpen &&
          isReadable && (
            <Empty icon={SHIELD} title={words.permission.none} hint={words.permission.noneHint} />
          )
        : sites.length === 0 && (
            <Empty icon={SEARCH} title={words.agents.record.notFound} hint={texts.notFoundHint} />
          )}
      {sites.map(([origin, own]) => (
        <SiteCard key={origin} origin={origin}>
          {own.map(({ item, gone, index }) => {
            const row = rowOf(item, settings, words)
            if (gone) {
              return (
                <li key={item.id} className="permission removed">
                  <span className="permission-icon">{CHECK}</span>
                  <span className="grant">
                    <strong>{removedText(gone, settings, words)}</strong>
                    <small>{row.label}</small>
                  </span>
                </li>
              )
            }
            const command = removalOf(item)
            return (
              <li key={item.id} className="permission" data-kind={item.kind}>
                <span className="permission-icon">{row.icon}</span>
                <span className="grant">
                  <strong>{row.label}</strong>
                  <small>{row.detail}</small>
                  {failed === item.id && (
                    <small className="permission-error" role="alert">
                      {texts.failed(row.label)}
                    </small>
                  )}
                </span>
                {command === null ? (
                  <button
                    type="button"
                    className="secondary compact"
                    aria-label={texts.openAgentsOf(siteNameOf(origin))}
                    onClick={() => {
                      openSettings('agents/permissions')
                    }}
                  >
                    {privacy.openAgents}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon remove"
                    aria-label={removeLabelOf(item, row, words)}
                    title={removeLabelOf(item, row, words)}
                    onClick={(event) => {
                      remove(event.currentTarget, item, index, () => window.browser.run(command))
                    }}
                  >
                    {TRASH}
                  </button>
                )}
              </li>
            )
          })}
        </SiteCard>
      ))}
      {/* A site that has them already says so, with the way there. */}
      {!hasAgentRow && (
        <section className="card">
          <div className="setting quiet-link">
            <span>
              <small>{privacy.agentsLink}</small>
            </span>
            <button
              type="button"
              className="secondary compact"
              onClick={() => {
                openSettings('agents/permissions')
              }}
            >
              {privacy.openAgents}
            </button>
          </div>
        </section>
      )}
    </>
  )
}

import { useRef, useState } from 'react'
import {
  agentMarkIn,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import { KEY, SEARCH, UPLOAD, WARN } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { Empty } from '../Empty.tsx'
import { ExposedNotice } from './ExposedNotice.tsx'
import { focusAfter, onScreen } from '../focus.ts'
import { AccountScreen } from './AccountScreen.tsx'
import { AccountsToolbar } from './AccountsToolbar.tsx'
import { ImportNotice } from './ImportNotice.tsx'
import { EMPTY } from './login-form.ts'
import { NoAccounts } from './NoAccounts.tsx'
import { Site } from './Site.tsx'
import { SiteScreen } from './SiteScreen.tsx'
import { useAccountFilters } from './useAccountFilters.ts'
import { useImportCsv } from './useImportCsv.ts'

interface Props {
  isOpen: boolean
  isReadable: boolean
  needsKeyring: boolean
  isExposed: boolean
  logins: LoginInfo[]
  permissions: AgentPermission[]
  level: AgentAccounts
  sites: SiteInfo[]
  /** An account an agent asked for. */
  draft: LoginForm | null
}

export function Accounts(props: Props) {
  const { isOpen, isReadable, needsKeyring, logins, sites, draft, permissions, level } = props
  const { accounts: words, common, vault } = useText()
  const [chosen, setChosen] = useState<LoginForm | null>(null)
  const [configured, setConfigured] = useState<SiteInfo | null>(null)
  const filters = useAccountFilters(logins, sites)
  const { isImporting, result, importCsv, dismiss } = useImportCsv()
  /** What opened the account or the site now on the screen, to go back to. */
  const opener = useRef('')
  const leave = (): void => {
    const crumb = onScreen('.breadcrumb')
    const from = opener.current
    if (crumb) focusAfter(crumb, () => onScreen(`[data-opens="${CSS.escape(from)}"]`))
  }
  const form = draft ?? chosen
  if (form) {
    return (
      <AccountScreen
        // One screen for each account and each form asked for: what was typed in one, or ends after
        // it was left, does nothing to the next one.
        key={form.asked ?? form.id ?? 'new'}
        form={form}
        logins={logins}
        permissions={permissions}
        level={level}
        sites={sites}
        isAsked={draft !== null}
        onClose={() => {
          leave()
          setChosen(null)
          if (draft) void window.browser.run({ type: 'drop-login-draft' })
        }}
      />
    )
  }
  if (configured) {
    return (
      <SiteScreen
        site={configured}
        sites={sites}
        onClose={() => {
          leave()
          setConfigured(null)
        }}
      />
    )
  }
  const { groups, activeGroup, visibleSections } = filters
  // One for all the sites: each would work out every host again.
  const markOf = agentMarkIn(logins)
  return (
    <>
      <header className="accounts-header">
        <h1>{common.accounts}</h1>
        <p>{words.intro}</p>
        <div className="header-actions">
          <button
            type="button"
            className="secondary import-button"
            disabled={isImporting}
            onClick={importCsv}
          >
            {UPLOAD}
            <span>{isImporting ? words.importing : words.importCsv}</span>
          </button>
          <button
            type="button"
            className="primary"
            data-opens="add"
            onClick={() => {
              opener.current = 'add'
              setChosen(EMPTY)
            }}
          >
            {words.add}
          </button>
        </div>
      </header>
      {result !== null && <ImportNotice result={result} onDismiss={dismiss} />}
      {props.isExposed && logins.length > 0 && <ExposedNotice />}
      {!isOpen ? (
        <Empty icon={KEY} title={words.locked} hint={words.lockedHint} />
      ) : !isReadable ? (
        <div className="card empty" role="alert">
          {WARN}
          <p>{needsKeyring ? vault.keyringClosed : vault.unreadable}</p>
        </div>
      ) : (
        logins.length === 0 && <NoAccounts isImporting={isImporting} onImport={importCsv} />
      )}
      {isOpen && logins.length > 0 && <AccountsToolbar filters={filters} />}
      {isOpen && logins.length > 0 && visibleSections.length === 0 && (
        <Empty icon={SEARCH} title={words.notFound} hint={words.notFoundHint} />
      )}
      {visibleSections.map(({ group, entries }) => (
        <section key={group || 'ungrouped'} className="account-group">
          {groups.length > 0 && activeGroup === '' && <h2>{group || words.otherGroup}</h2>}
          {entries.map(({ site, accounts }) => (
            <Site
              key={site.origin}
              site={site}
              accounts={accounts}
              markOf={markOf}
              onEdit={(chosenForm) => {
                opener.current = chosenForm.id ?? `add ${site.origin}`
                setChosen(chosenForm)
              }}
              onConfigure={() => {
                opener.current = `site ${site.origin}`
                setConfigured(site)
              }}
            />
          ))}
        </section>
      ))}
    </>
  )
}

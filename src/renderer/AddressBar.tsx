import { useEffect, useRef } from 'react'
import type { AgentState } from '../shared/agents.ts'
import { settingsAddress, type SettingsSection } from '../shared/settings.ts'
import type { TabState } from '../shared/types.ts'
import { BACK, CLOSE, CODE, FORWARD, RELOAD, SLIDERS, STAR } from './icons.tsx'
import { AddressInput } from './AddressInput.tsx'
import { AgentPill } from './AgentPill.tsx'
import { Initials } from './Monogram.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { keptAddress } from '../shared/bookmarks.ts'

interface Props {
  tab: TabState | undefined
  tabs: TabState[]
  agents: AgentState[]
  panelOpen: boolean
  /** The area of the settings on screen, if they are. */
  settings: SettingsSection | null
  bookmarksVersion: number
}

export function AddressBar({ tab, tabs, agents, panelOpen, settings, bookmarksVersion }: Props) {
  const { run } = window.browser
  const input = useRef<HTMLInputElement>(null)
  const page = keptAddress(tab?.url ?? '')
  const isMarked = useBookmarks(bookmarksVersion)?.some(({ url }) => url === page) ?? false
  const address = settings ? settingsAddress(settings) : (tab?.url ?? '')

  useEffect(() => window.browser.onFocusAddress(() => input.current?.focus()), [])

  return (
    <div className="address-row">
      <button
        className="icon"
        aria-label="Back"
        disabled={!tab?.canGoBack}
        onClick={() => void run({ type: 'back' })}
      >
        {BACK}
      </button>
      <button
        className="icon"
        aria-label="Forward"
        disabled={!tab?.canGoForward}
        onClick={() => void run({ type: 'forward' })}
      >
        {FORWARD}
      </button>
      <button
        className="icon"
        aria-label={tab?.loading ? 'Stop' : 'Reload'}
        disabled={!tab}
        onClick={() => void run({ type: tab?.loading ? 'stop' : 'reload' })}
      >
        {tab?.loading ? CLOSE : RELOAD}
      </button>
      <AddressInput
        input={input}
        address={address}
        label="Address"
        placeholder="Search or enter address"
        autoFocus={tab?.url === ''}
      />
      {page !== null && (
        <button
          className="icon star"
          aria-label="Bookmark this page"
          aria-pressed={isMarked}
          title={isMarked ? 'Remove bookmark' : 'Bookmark this page'}
          onClick={() => void run({ type: 'toggle-bookmark' })}
        >
          {STAR}
        </button>
      )}
      {tab?.account != null && (
        <span className="signed-as" title={`This tab is only for the account ${tab.account}`}>
          <Initials account={tab.account} />
          <span className="label">{tab.account}</span>
        </span>
      )}
      <div className="dock">
        <AgentPill tabs={tabs} agents={agents} open={panelOpen} />
        <span className="divider" />
        <button
          className="icon"
          aria-label="Developer tools"
          title="Developer tools"
          onClick={() => void run({ type: 'devtools' })}
        >
          {CODE}
        </button>
        <button
          className="icon"
          aria-label="Settings"
          aria-pressed={settings !== null}
          title="Settings"
          onClick={() => void run({ type: 'open-settings' })}
        >
          {SLIDERS}
        </button>
      </div>
    </div>
  )
}

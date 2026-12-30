import { useEffect, useRef } from 'react'
import type { AgentState } from '../shared/agents.ts'
import { settingsAddress, type SettingsSection } from '../shared/settings.ts'
import type { TabState } from '../shared/types.ts'
import { BACK, CLOSE, CODE, FORWARD, MASK, MORE, RELOAD, SLIDERS, STAR } from './icons.tsx'
import { AddressInput } from './AddressInput.tsx'
import { AgentPill } from './AgentPill.tsx'
import { Initials } from './Monogram.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { IS_MAC } from './system.ts'
import { useText } from './text.ts'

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
  const { toolbar: words, common, newTab } = useText()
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
        aria-label={words.back}
        disabled={!tab?.canGoBack}
        onClick={() => void run({ type: 'back' })}
      >
        {BACK}
      </button>
      <button
        className="icon"
        aria-label={words.forward}
        disabled={!tab?.canGoForward}
        onClick={() => void run({ type: 'forward' })}
      >
        {FORWARD}
      </button>
      <button
        className="icon"
        aria-label={tab?.loading ? words.stop : words.reload}
        disabled={!tab}
        onClick={() => void run({ type: tab?.loading ? 'stop' : 'reload' })}
      >
        {tab?.loading ? CLOSE : RELOAD}
      </button>
      <AddressInput
        input={input}
        address={address}
        label={words.address}
        placeholder={words.addressHint}
        autoFocus={tab?.url === ''}
      />
      {page !== null && (
        <button
          className="icon star"
          aria-label={words.addBookmark}
          aria-pressed={isMarked}
          title={isMarked ? words.removeBookmark : words.addBookmark}
          onClick={() => void run({ type: 'toggle-bookmark' })}
        >
          {STAR}
        </button>
      )}
      {tab?.isPrivate && (
        <span className="signed-as private" title={newTab.privateErased}>
          {MASK}
          <span className="label">{common.privateTab}</span>
        </span>
      )}
      {tab?.account != null && (
        <span className="signed-as" title={words.onlyFor(tab.account)}>
          <Initials account={tab.account} />
          <span className="label">{tab.account}</span>
        </span>
      )}
      <div className="dock">
        <AgentPill tabs={tabs} agents={agents} open={panelOpen} />
        <span className="divider" />
        <button
          className="icon"
          aria-label={words.devtools}
          title={words.devtools}
          onClick={() => void run({ type: 'devtools' })}
        >
          {CODE}
        </button>
        <button
          className="icon"
          aria-label={common.settings}
          aria-pressed={settings !== null}
          title={common.settings}
          onClick={() => void run({ type: 'open-settings' })}
        >
          {SLIDERS}
        </button>
        {!IS_MAC && (
          <button
            className="icon more"
            aria-label={words.menu}
            aria-haspopup="menu"
            title={words.menu}
            onClick={({ currentTarget }) => {
              const { left, bottom } = currentTarget.getBoundingClientRect()
              void run({ type: 'open-menu', x: left, y: bottom + 6 })
            }}
          >
            {MORE}
          </button>
        )}
      </div>
    </div>
  )
}

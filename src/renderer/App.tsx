import { useEffect, useLayoutEffect } from 'react'
import { colorOf } from './agent-status.ts'
import { AgentPanel } from './AgentPanel.tsx'
import { AddressBar } from './AddressBar.tsx'
import { BookmarksBar } from './BookmarksBar.tsx'
import { playSoftChime } from './chime.ts'
import { WARN } from './icons.tsx'
import { NewTab } from './NewTab.tsx'
import { PrivateTab } from './PrivateTab.tsx'
import { SettingsScreen } from './settings/SettingsScreen.tsx'
import { TabStrip } from './TabStrip.tsx'
import { useFollowAgents } from './useFollowAgents.ts'
import { toolbarHeightOf, type BrowserState, type CertificateProblem } from '../shared/types.ts'
import { useText } from './text.ts'

function CertificateInterstitial({
  tabId,
  cert,
  isAgent,
}: {
  tabId: number
  cert: CertificateProblem
  isAgent: boolean
}) {
  const { security } = useText()
  const { run } = window.browser
  return (
    <main className="cert-screen">
      <section className="cert-card" role="alert" aria-labelledby="cert-title">
        <div className="cert-mark">{WARN}</div>
        <div className="cert-copy">
          <h1 id="cert-title">{security.certTitle}</h1>
          <p className="cert-lead">{security.certLead(cert.host)}</p>
          <p className="cert-detail">{security.certDetail(cert.error, cert.issuer)}</p>
        </div>
        {isAgent && <p className="cert-agent-note">{security.agentBlocked}</p>}
        <footer className="cert-actions">
          <button
            type="button"
            className="primary"
            onClick={() => void run({ type: 'leave-insecure', tabId })}
          >
            {security.goBack}
          </button>
          {!isAgent && (
            <button
              type="button"
              className="secondary cert-proceed"
              onClick={() => void run({ type: 'allow-certificate', tabId })}
            >
              {security.continueAnyway}
            </button>
          )}
        </footer>
      </section>
    </main>
  )
}

export function App({ state }: { state: BrowserState }) {
  const { page } = useText()
  useFollowAgents(state)
  const { settingsTab } = state
  const activeId = settingsTab?.active ? null : state.activeId
  const active = state.tabs.find((tab) => tab.id === activeId)
  const watched = state.agents.find((agent) => agent.id === active?.agentId)
  const hasSiteInfo = state.siteInfo !== null
  const hasBookmarkFolder = state.openBookmarkFolder !== null
  const hasBookmarkEditor = state.bookmarkEditor !== null
  const hasDownloadsPopover = state.downloadsOpen
  const hasMenu = state.menuOpen
  const hasProfilesPopover = state.profilesOpen
  const toolbarHeight = toolbarHeightOf(state.settings.showBookmarksBar)
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--toolbar-height', `${toolbarHeight}px`)
  }, [toolbarHeight])
  useEffect(
    () =>
      window.browser.onAgentChime(() => {
        playSoftChime()
      }),
    [],
  )
  useEffect(() => {
    if (!hasSiteInfo) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-site-info-trigger]')) {
        return
      }
      void window.browser.run({ type: 'close-site-info' })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasSiteInfo])
  useEffect(() => {
    if (!hasBookmarkFolder) return
    const onPointerDown = (event: PointerEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-bookmark-folder-trigger]')
      ) {
        return
      }
      void window.browser.run({ type: 'close-bookmark-folder' })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasBookmarkFolder])
  useEffect(() => {
    if (!hasBookmarkEditor) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-bookmark-trigger]')) {
        return
      }
      void window.browser.run({ type: 'close-bookmark-editor', restoreFocus: false })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasBookmarkEditor])
  useEffect(() => {
    if (!hasDownloadsPopover) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-downloads-trigger]')) {
        return
      }
      void window.browser.run({ type: 'close-downloads-popover', restoreFocus: false })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasDownloadsPopover])
  useEffect(() => {
    if (!hasMenu) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-menu-trigger]')) {
        return
      }
      void window.browser.run({ type: 'close-menu', restoreFocus: false })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasMenu])
  useEffect(() => {
    if (!hasProfilesPopover) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-profiles-trigger]')) {
        return
      }
      void window.browser.run({ type: 'close-profiles', restoreFocus: false })
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hasProfilesPopover])
  return (
    <div className={state.panelOpen ? 'with-panel' : ''}>
      <header className={state.isFullScreen ? 'toolbar full-screen' : 'toolbar'}>
        <TabStrip
          arrival={state.arrival}
          tabs={state.tabs}
          agents={state.agents}
          agentAttention={state.agentAttention}
          activeId={activeId}
          settings={settingsTab}
          hasOtherProfileWindow={state.hasOtherProfileWindow}
          tabDropIndex={state.tabDropIndex}
          tornOffTabId={state.tornOffTabId}
        />
        <AddressBar
          key={active?.id ?? 'settings'}
          tab={active}
          tabs={state.tabs}
          agents={state.agents}
          agentAttention={state.agentAttention}
          panelOpen={state.panelOpen}
          siteInfoOpen={state.siteInfo !== null && state.siteInfo.tabId === active?.id}
          bookmarkEditorOpen={
            state.bookmarkEditor !== null && state.bookmarkEditor.tabId === active?.id
          }
          downloadsOpen={state.downloadsOpen}
          menuOpen={state.menuOpen}
          profile={state.profile}
          profiles={state.profiles}
          profilesOpen={state.profilesOpen}
          settings={settingsTab?.active ? settingsTab.section : null}
          bookmarksVersion={state.bookmarksVersion}
          downloadsSummary={state.downloadsSummary}
          extensionActions={state.extensionActions}
          adBlockEnabled={state.settings.adBlock}
        />
        {state.settings.showBookmarksBar && (
          <BookmarksBar
            items={state.bookmarkItems}
            openFolderId={state.openBookmarkFolder?.id ?? null}
          />
        )}
      </header>
      {watched && (
        <div
          className={watched.doing === null ? 'agent-frame' : 'agent-frame live'}
          style={colorOf(watched)}
        />
      )}
      {settingsTab && (
        <SettingsScreen
          hidden={!settingsTab.active}
          sites={state.sites}
          siteRules={state.siteRules}
          certificateExceptions={state.certificateExceptions}
          agentPermissions={state.agentPermissions}
          accountsReadable={state.accountsReadable}
          accountsNeedKeyring={state.accountsNeedKeyring}
          accountsExposed={state.accountsExposed}
          section={settingsTab.section}
          asked={settingsTab.asked}
          settings={state.settings}
          accountsOpen={state.accountsOpen}
          logins={state.logins}
          draft={state.loginDraft}
          historyVersion={state.historyVersion}
          bookmarkItems={state.bookmarkItems}
          downloadsVersion={state.downloadsVersion}
          downloadsSummary={state.downloadsSummary}
          extensionsVersion={state.extensionsVersion}
          agents={state.agents}
          profile={state.profile}
          profiles={state.profiles}
          projectRulesVersion={state.projectRulesVersion}
          update={state.update}
        />
      )}
      {active?.certificateError ? (
        <CertificateInterstitial
          tabId={active.id}
          cert={active.certificateError}
          isAgent={active.agentId !== null}
        />
      ) : active?.error ? (
        <main className="screen">
          <h1>{page.failed}</h1>
          <p>{active.error}</p>
          <button className="primary" onClick={() => void window.browser.run({ type: 'reload' })}>
            {page.retry}
          </button>
        </main>
      ) : (
        active?.url === '' &&
        (active.isPrivate ? (
          <PrivateTab key={active.id} />
        ) : (
          <NewTab
            key={active.id}
            agents={state.agents}
            tabs={state.tabs}
            panelOpen={state.panelOpen}
            bookmarksVersion={state.bookmarksVersion}
          />
        ))
      )}
      {state.panelOpen && (
        <AgentPanel agents={state.agents} tabs={state.tabs} activeId={activeId} />
      )}
    </div>
  )
}

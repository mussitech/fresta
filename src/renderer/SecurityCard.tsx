import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import type { Texts } from '../shared/i18n/en.ts'
import type { BrowserState, SiteInfoState } from '../shared/types.ts'
import { CLOSE, SHIELD, WARN } from './icons.tsx'
import { useText } from './text.ts'

function formatDate(timestamp: number, locale: string): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(timestamp)
}

function detailsOf(
  security: SiteInfoState['security'],
  isCertBlocked: boolean,
  words: Texts['security'],
): { tone: 'secure' | 'insecure' | 'danger'; icon: ReactNode; title: string; body: string } {
  switch (security) {
    case 'secure':
      return {
        tone: 'secure',
        icon: SHIELD,
        title: words.secureTitle,
        body: words.secureBody,
      }
    case 'insecure':
      return {
        tone: 'insecure',
        icon: WARN,
        title: words.insecureTitle,
        body: words.httpHint,
      }
    case 'bad-cert':
      return {
        tone: 'danger',
        icon: WARN,
        title: words.badCertTitle,
        body: isCertBlocked ? words.blockedCertHint : words.badCertHint,
      }
  }
}

function Card({
  info,
  isCertBlocked,
  canRevoke,
}: {
  info: SiteInfoState
  isCertBlocked: boolean
  canRevoke: boolean
}) {
  const { common, locale, security: words } = useText()
  const { run } = window.browser
  const cardRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    const sizes = new ResizeObserver(fitView)
    sizes.observe(card)
    return () => {
      sizes.disconnect()
    }
  }, [])
  const { tone, icon, title, body } = detailsOf(info.security, isCertBlocked, words)
  const { certificate } = info
  return (
    <div className="security-popover">
      <section
        ref={cardRef}
        className={`security-card ${tone}`}
        role="dialog"
        aria-labelledby="security-title"
        data-security={info.security}
      >
        <header className="security-header">
          <span className="security-badge" aria-hidden="true">
            {icon}
          </span>
          <div className="security-heading">
            <h1 id="security-title">{title}</h1>
            <p className="security-host label" title={info.host}>
              {info.host}
            </p>
          </div>
          <button
            type="button"
            className="icon small"
            aria-label={common.close}
            title={common.close}
            onClick={() => void run({ type: 'close-site-info' })}
          >
            {CLOSE}
          </button>
        </header>
        <p className="security-body">{body}</p>
        {info.error !== null && info.error !== '' && <p className="security-error">{info.error}</p>}
        {(certificate !== null || info.security === 'secure') && (
          <div className="security-cert">
            <h2>{words.certificate}</h2>
            {certificate !== null ? (
              <dl className="cert-meta">
                <dt>{words.issuedTo}</dt>
                <dd>{certificate.subject || '—'}</dd>
                <dt>{words.issuedBy}</dt>
                <dd>{certificate.issuer || '—'}</dd>
                <dt>{words.validFrom}</dt>
                <dd>{formatDate(certificate.validFrom, locale)}</dd>
                <dt>{words.validTo}</dt>
                <dd>{formatDate(certificate.validTo, locale)}</dd>
                <dt className="cert-fp-label">{words.fingerprint}</dt>
                <dd className="cert-fp">{certificate.fingerprint || '—'}</dd>
              </dl>
            ) : (
              <p className="cert-empty">{words.noCertYet}</p>
            )}
          </div>
        )}
        {canRevoke && (
          <footer className="security-actions">
            <button
              type="button"
              className="security-revoke"
              onClick={() => void run({ type: 'revoke-certificate', tabId: info.tabId })}
            >
              {words.revokeCert}
            </button>
          </footer>
        )}
      </section>
    </div>
  )
}

function fitView(): void {
  const root = document.getElementById('root')
  if (!root) {
    void window.browser.run({ type: 'security-size', height: 0 })
    return
  }
  const popover = root.firstElementChild
  const height =
    popover instanceof HTMLElement
      ? Math.ceil(Math.max(root.scrollHeight, popover.scrollHeight))
      : Math.ceil(root.scrollHeight)
  void window.browser.run({ type: 'security-size', height })
}

/** Connection security and certificate details, in a view of its own below the address bar. */
export function SecurityCard({ state }: { state: BrowserState }) {
  // Only as tall as the card, so it never covers more of the page.
  useLayoutEffect(fitView)
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    // It also grows by itself, when details arrive or wrap. This alone is not
    // enough: nothing is observed in a view that is out of sight, as this one is until it has a size.
    const sizes = new ResizeObserver(fitView)
    sizes.observe(root)
    return () => {
      sizes.disconnect()
    }
  }, [])
  const info = state.siteInfo
  const isOpen = info !== null
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      void window.browser.run({ type: 'close-site-info' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen])
  if (info === null) return null
  const activeTab = state.tabs.find((tab) => tab.id === info.tabId)
  const isCertBlocked = activeTab === undefined || activeTab.certificateError !== null
  const canRevoke =
    info.security === 'bad-cert' &&
    activeTab !== undefined &&
    activeTab.certificateError === null &&
    activeTab.agentId === null
  return (
    <Card
      key={`${info.tabId}-${info.host}-${info.security}`}
      info={info}
      isCertBlocked={isCertBlocked}
      canRevoke={canRevoke}
    />
  )
}

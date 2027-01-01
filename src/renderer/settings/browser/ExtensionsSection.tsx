import { useState } from 'react'
import { isSafePngDataUrl, type ExtensionInfo } from '../../../shared/extensions.ts'
import { CHECK, CLOSE, FOLDER, GLOBE, INFO, PUZZLE, TRASH } from '../../icons.tsx'
import { useText } from '../../text.ts'

interface StatusNotice {
  tone: 'success' | 'error'
  message: string
}

function ExtensionRow({
  item,
  onError,
}: {
  item: ExtensionInfo
  onError: (message: string) => void
}) {
  const { extensions: words } = useText()
  const { run } = window.browser
  const toggleLabel = item.enabled ? words.disable(item.name) : words.enable(item.name)
  const permissionsText =
    item.permissions.length > 0 ? words.permissions(item.permissions.join(', ')) : null

  return (
    <li
      className={item.enabled ? 'extension-row' : 'extension-row disabled'}
      data-extension-id={item.id}
      data-enabled={item.enabled ? 'true' : 'false'}
    >
      <span className="extension-mark" aria-hidden="true">
        {isSafePngDataUrl(item.iconDataUrl) ? <img src={item.iconDataUrl} alt="" /> : PUZZLE}
      </span>
      <div className="extension-body">
        <div className="extension-title">
          <strong className="label extension-name" title={item.name}>
            {item.name}
          </strong>
          <span className="extension-version">{`v${item.version}`}</span>
          <span className="chip extension-source">
            {item.source === 'store' ? words.sourceStore : words.sourceUnpacked}
          </span>
        </div>
        {item.description !== '' && <p className="extension-desc">{item.description}</p>}
        {permissionsText !== null && (
          <small className="extension-perms" title={permissionsText}>
            {permissionsText}
          </small>
        )}
      </div>
      <div className="extension-actions">
        <button
          type="button"
          role="switch"
          className="ext-switch"
          aria-checked={item.enabled}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => {
            void run({ type: 'toggle-extension', id: item.id, enabled: !item.enabled }).catch(
              () => {
                onError(words.actionFailed)
              },
            )
          }}
        >
          <span className="ext-switch-thumb" aria-hidden="true" />
        </button>
        {item.optionsUrl !== null && item.enabled && (
          <button
            type="button"
            className="secondary compact"
            onClick={() => {
              void run({ type: 'open-extension-options', id: item.id }).catch(() => {
                onError(words.actionFailed)
              })
            }}
          >
            {words.options}
          </button>
        )}
        <button
          type="button"
          className="icon remove"
          aria-label={words.remove}
          title={words.remove}
          onClick={() => {
            void run({ type: 'remove-extension', id: item.id }).catch(() => {
              onError(words.actionFailed)
            })
          }}
        >
          {TRASH}
        </button>
      </div>
    </li>
  )
}

interface Props {
  extensions: ExtensionInfo[] | null
}

/** Manage Chrome extensions installed from the Web Store or loaded unpacked. */
export function ExtensionsSection({ extensions }: Props) {
  const { common, extensions: words } = useText()
  const [input, setInput] = useState('')
  const [isInstalling, setInstalling] = useState(false)
  const [isLoadingUnpacked, setLoadingUnpacked] = useState(false)
  const [notice, setNotice] = useState<StatusNotice | null>(null)

  const handleInstall = (): void => {
    if (isInstalling || input.trim() === '') return
    setInstalling(true)
    setNotice(null)
    void window.browser
      .installExtension(input)
      .then((result) => {
        if (result.ok) {
          setInput('')
          setNotice({ tone: 'success', message: words.installed(result.extension.name) })
        } else {
          setNotice({ tone: 'error', message: result.error })
        }
      })
      .catch(() => {
        setNotice({ tone: 'error', message: words.installFailed })
      })
      .finally(() => {
        setInstalling(false)
      })
  }

  const handleLoadUnpacked = (): void => {
    if (isLoadingUnpacked) return
    setLoadingUnpacked(true)
    setNotice(null)
    void window.browser
      .loadUnpackedExtension()
      .then((result) => {
        if (result === null) return
        if (result.ok) {
          setNotice({ tone: 'success', message: words.installed(result.extension.name) })
        } else {
          setNotice({ tone: 'error', message: result.error })
        }
      })
      .catch(() => {
        setNotice({ tone: 'error', message: words.actionFailed })
      })
      .finally(() => {
        setLoadingUnpacked(false)
      })
  }

  const showRowError = (message: string): void => {
    setNotice({ tone: 'error', message })
  }

  const isEmpty = extensions !== null && extensions.length === 0

  return (
    <>
      <header className="extensions-header">
        <h1>{words.title}</h1>
        <p>{words.intro}</p>
        <div className="header-actions">
          <button
            type="button"
            className="secondary import-button"
            onClick={() => {
              void window.browser.run({ type: 'open-web-store' })
            }}
          >
            {GLOBE}
            <span>{words.openStore}</span>
          </button>
          <button
            type="button"
            className="secondary import-button"
            disabled={isLoadingUnpacked}
            onClick={handleLoadUnpacked}
          >
            {FOLDER}
            <span>{isLoadingUnpacked ? words.loadingUnpacked : words.loadUnpacked}</span>
          </button>
        </div>
      </header>

      <section className="card extensions-card extensions-note">
        <span className="extensions-note-mark" aria-hidden="true">
          {INFO}
        </span>
        <div className="extensions-note-body">
          <h2>{words.compatibilityTitle}</h2>
          <p>{words.compatibilityBody}</p>
          <small>{words.scopeNote}</small>
        </div>
      </section>

      <section className="card extensions-card extensions-install">
        <div className="extensions-install-head">
          <h2>{words.installTitle}</h2>
          <small>{words.installHint}</small>
        </div>
        <form
          className="extensions-install-form"
          onSubmit={(event) => {
            event.preventDefault()
            handleInstall()
          }}
        >
          <input
            type="text"
            aria-label={words.installTitle}
            placeholder={words.installPlaceholder}
            spellCheck={false}
            value={input}
            disabled={isInstalling}
            onChange={(event) => {
              setInput(event.target.value)
            }}
          />
          <button type="submit" className="primary" disabled={isInstalling || input.trim() === ''}>
            {isInstalling ? words.installing : words.install}
          </button>
        </form>
      </section>

      {notice !== null && (
        <section className="card import-notice" data-tone={notice.tone} role="status">
          <span className="import-notice-mark" aria-hidden="true">
            {notice.tone === 'success' ? CHECK : CLOSE}
          </span>
          <div className="import-notice-body">
            <p className="import-notice-summary">{notice.message}</p>
          </div>
          <button
            type="button"
            className="icon small import-notice-close"
            aria-label={common.close}
            title={common.close}
            onClick={() => {
              setNotice(null)
            }}
          >
            {CLOSE}
          </button>
        </section>
      )}

      {isEmpty && (
        <div className="card empty">
          {PUZZLE}
          <h2>{words.empty}</h2>
          <p>{words.emptyHint}</p>
        </div>
      )}

      {extensions !== null && extensions.length > 0 && (
        <ul className="card extensions-list">
          {extensions.map((item) => (
            <ExtensionRow key={item.id} item={item} onError={showRowError} />
          ))}
        </ul>
      )}
    </>
  )
}

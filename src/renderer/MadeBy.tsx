/** The maker's own mark and name, leading to its site. */
export function MadeBy() {
  return (
    <button
      className="made-by"
      aria-label="MussiTech"
      title="Open mussi.tech"
      onClick={() => void window.browser.run({ type: 'navigate', input: 'https://mussi.tech' })}
    >
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <path d="M4 26V6L12 18L16 6" />
        <path d="M16 6L20 18L28 6V26" />
      </svg>
      <span>
        mussi<span>.tech</span>
      </span>
    </button>
  )
}

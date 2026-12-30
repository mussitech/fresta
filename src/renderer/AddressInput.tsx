import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { completionOf, type Suggestion } from '../shared/visits.ts'

interface Props {
  input: RefObject<HTMLInputElement | null>
  /** What it shows while nobody types. */
  address: string
  label: string
  placeholder: string
  icon?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  /** Leading prefix (such as "https://") shown in the leading pill while not editing. */
  hiddenPrefix?: string
  autoFocus?: boolean
}

/** Where addresses are typed: completes them and suggests pages from the history. */
export function AddressInput({
  input,
  address,
  label,
  placeholder,
  icon,
  leading,
  trailing,
  hiddenPrefix,
  autoFocus,
}: Props) {
  const { run } = window.browser
  const form = useRef<HTMLFormElement>(null)
  const justFocusedRef = useRef(false)
  // null while it simply follows the page.
  const [draft, setDraft] = useState<string | null>(null)
  const [isFocused, setFocused] = useState(false)
  const [lastAddress, setLastAddress] = useState(address)
  // The page went somewhere: what was typed is over, unless they are still at it.
  if (address !== lastAddress && !isFocused) {
    setLastAddress(address)
    setDraft(null)
  }
  const [typed, setTyped] = useState('')
  const [items, setItems] = useState<Suggestion[]>([])
  const [chosen, setChosen] = useState(-1)
  /** The page that the completed text stands for. */
  const [completed, setCompleted] = useState<Suggestion | null>(null)

  const show = (next: Suggestion[], pick = -1): void => {
    setItems(next)
    setChosen(pick)
    const box = form.current?.getBoundingClientRect()
    if (!box) return
    const { x, y, width, height } = box
    void run({
      type: 'suggest',
      list: next.length > 0 ? { items: next, chosen: pick } : null,
      field: { x, y, width, height },
    })
  }
  const close = (): void => {
    if (items.length > 0) show([])
  }
  useEffect(
    () => () => {
      void window.browser.run({ type: 'suggest', list: null })
    },
    [],
  )

  const onType = async (text: string, isDeleting: boolean): Promise<void> => {
    setDraft(text)
    setTyped(text)
    setCompleted(null)
    const found = await window.browser.suggest(text)
    const field = input.current
    // They went on typing, or left.
    if (field?.value !== text || document.activeElement !== field) return
    show(found)
    const [first] = found
    const completion = first && completionOf(text, first)
    if (!completion || isDeleting || field.selectionStart !== text.length) return
    flushSync(() => {
      setDraft(completion.title)
      setCompleted(completion)
    })
    // The next key typed replaces the part that was added.
    field.setSelectionRange(text.length, completion.title.length)
  }

  const move = (step: 1 | -1): void => {
    const places = items.length + 1
    const next = ((chosen + 1 + step + places) % places) - 1
    show(items, next)
    setCompleted(null)
    setDraft(items[next]?.url ?? typed)
  }

  const strippedAddress =
    hiddenPrefix !== undefined && address.startsWith(hiddenPrefix)
      ? address.slice(hiddenPrefix.length)
      : null
  const isEditing = isFocused || draft !== null
  const displayedAddress = !isEditing && strippedAddress !== null ? strippedAddress : address

  return (
    <form
      ref={form}
      data-editing={isEditing || undefined}
      data-draft={draft !== null || undefined}
      onSubmit={(event) => {
        event.preventDefault()
        const text = draft ?? address
        if (text.trim() === '') return
        const target = completed?.title === text ? completed.url : text
        setDraft(text)
        // What was typed stays until the address of the page takes its place.
        void run({ type: 'navigate', input: target }).finally(() => {
          setDraft((now) => (now === text ? null : now))
        })
        close()
        input.current?.blur()
      }}
    >
      {leading != null && <div className="address-leading">{leading}</div>}
      {icon}
      <input
        ref={input}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={draft ?? displayedAddress}
        onMouseDown={(event) => {
          if (document.activeElement === event.currentTarget) {
            justFocusedRef.current = false
          }
        }}
        onFocus={(event) => {
          if (strippedAddress !== null && draft === null) {
            flushSync(() => {
              setFocused(true)
            })
          } else {
            setFocused(true)
          }
          event.target.select()
          justFocusedRef.current = true
        }}
        onMouseUp={(event) => {
          if (!justFocusedRef.current) return
          event.preventDefault()
          justFocusedRef.current = false
        }}
        onBlur={() => {
          justFocusedRef.current = false
          setFocused(false)
          close()
        }}
        onChange={(event) => {
          const { nativeEvent } = event
          const isDeleting =
            nativeEvent instanceof InputEvent && nativeEvent.inputType.startsWith('delete')
          void onType(event.target.value, isDeleting)
        }}
        onKeyDown={(event) => {
          justFocusedRef.current = false
          if (event.key === 'Escape') {
            setDraft(null)
            close()
          } else if (items.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            move(event.key === 'ArrowDown' ? 1 : -1)
          }
        }}
      />
      {trailing != null && <div className="address-trailing">{trailing}</div>}
    </form>
  )
}

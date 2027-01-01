import { type ReactNode, useEffect, useRef } from 'react'
import { TRASH } from './icons.tsx'
import { useText } from './text.ts'

interface Props {
  title: ReactNode
  action: string
  children: ReactNode
  onConfirm: () => void
  onClose: () => void
}

/** Asks before something that cannot be undone. Escape and a click outside mean no. */
export function ConfirmDialog({ title, action, children, onConfirm, onClose }: Props) {
  const { common } = useText()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-text"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}
    >
      <div>
        <span className="confirm-mark">{TRASH}</span>
        <h2 id="confirm-title">{title}</h2>
        <p id="confirm-text">{children}</p>
        <div className="actions">
          <button className="secondary" autoFocus onClick={() => dialog.current?.close()}>
            {common.cancel}
          </button>
          <button
            className="destructive"
            onClick={() => {
              dialog.current?.close()
              onConfirm()
            }}
          >
            {action}
          </button>
        </div>
      </div>
    </dialog>
  )
}

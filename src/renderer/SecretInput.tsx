import { useState, type ComponentProps } from 'react'
import { useText } from './text.ts'

/** A password, hidden until the person asks to see it. */
export function SecretInput(props: Omit<ComponentProps<'input'>, 'type'>) {
  const { accountForm: words } = useText()
  const [isShown, setShown] = useState(false)
  return (
    <span className="secret">
      <input {...props} type={isShown ? 'text' : 'password'} />
      <button
        type="button"
        onClick={() => {
          setShown(!isShown)
        }}
      >
        {isShown ? words.hide : words.show}
      </button>
    </span>
  )
}

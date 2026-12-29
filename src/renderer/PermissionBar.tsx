import { describePermission } from '../shared/permissions.ts'
import type { PermissionPrompt } from '../shared/types.ts'
import { useReady } from './use-ready.ts'

export function PermissionBar({ prompt }: { prompt: PermissionPrompt }) {
  const isReady = useReady()
  const answer = (allowed: boolean) => () => {
    if (isReady) void window.browser.run({ type: 'answer-permission', id: prompt.id, allowed })
  }
  return (
    <div className="address-row" role="alert">
      <p className="prompt">
        <strong>{prompt.origin}</strong> wants to {describePermission(prompt.permission)}
        {prompt.app && ` (${prompt.app})`}
      </p>
      <button className="secondary" onClick={answer(false)}>
        Block
      </button>
      <button className="primary" onClick={answer(true)}>
        Allow
      </button>
    </div>
  )
}

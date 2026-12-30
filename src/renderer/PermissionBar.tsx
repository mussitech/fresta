import { describePermission } from '../shared/permissions.ts'
import type { PermissionPrompt } from '../shared/types.ts'
import { useReady } from './use-ready.ts'
import { useText } from './text.ts'

export function PermissionBar({ prompt }: { prompt: PermissionPrompt }) {
  const texts = useText()
  const { permission } = texts
  const isReady = useReady()
  const answer = (allowed: boolean) => () => {
    if (isReady) void window.browser.run({ type: 'answer-permission', id: prompt.id, allowed })
  }
  return (
    <div className="address-row" role="alert">
      <p className="prompt">
        {permission.wants(
          <strong key="site">{prompt.origin}</strong>,
          describePermission(prompt.permission, texts),
        )}
        {prompt.app && ` (${prompt.app})`}
      </p>
      <button className="secondary" onClick={answer(false)}>
        {permission.block}
      </button>
      <button className="primary" onClick={answer(true)}>
        {permission.allow}
      </button>
    </div>
  )
}

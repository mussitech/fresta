import type { AccessComparison, AgentAccess } from '../../../../shared/project-rules.ts'

const same = (one: AgentAccess, other: AgentAccess): boolean =>
  one.agentAccounts === other.agentAccounts &&
  one.agentUploads === other.agentUploads &&
  one.agentDownloads === other.agentDownloads

/**
 * Gives a profile Default's levels only while both are still as the person saw them. Answers with the
 * new comparison when either changed, and with `nothing` when there is nothing left to offer.
 */
export async function copyAsShown(
  shown: AccessComparison,
): Promise<'copied' | 'failed' | 'nothing' | AccessComparison> {
  // shortcut: compared here while `copyAccess` takes only the profile; send `shown` with it once it does.
  const now = await window.browser.projects.access(shown.profile)
  if (now === null) return 'nothing'
  if (!same(now.current, shown.current) || !same(now.defaults, shown.defaults)) return now
  return (await window.browser.projects.copyAccess(shown.profile)) ? 'copied' : 'failed'
}

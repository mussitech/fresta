/** Which window and tab each question about accounts belongs to, with nothing of the desk's state. */
import type { AgentPrompt } from '../../shared/logins.ts'
import { hostOf, siteLabel } from '../../shared/permissions.ts'
import { insideQuotes, visible } from '../../shared/unseen.ts'
import { texts } from '../language.ts'

/** Window/tab ownership hint carried by a pending login prompt or draft. */
export interface LoginPromptTarget {
  readonly tabId?: number | undefined
  readonly windowId?: number | undefined
  /** The tab that opened `tabId`, as a sign-in pop-up. */
  readonly openerTabId?: number | undefined
}

export { hostOf }

/** An account name between the quotes of a notification: what hides in it shows as its code. */
export const quotedName = (name: string, origin: string): string =>
  insideQuotes(visible(name)) || hostOf(origin)

/** What is asked, naming its site: it is read away from the page that asked. */
export function bodyOfAgentPrompt(prompt: AgentPrompt): string {
  const site = siteLabel(prompt.origin)
  switch (prompt.kind) {
    case 'use':
      return texts().ask.notifyUse(quotedName(prompt.name, prompt.origin), site)
    case 'files':
      return texts().ask.notifyFiles(site)
    case 'download':
      return texts().ask.notifyDownload(site)
    case 'add':
      return texts().ask.notifyAdd(quotedName(prompt.name, prompt.origin), site)
    case 'new':
      return texts().ask.notifyNew(site)
    case 'change':
      return texts().ask.notifyChange(quotedName(prompt.name, prompt.origin), site)
  }
}

/** Resolves a targeted prompt/draft to its owning window ID, or null if that target is gone. */
export type LoginOwnerResolver = (target: LoginPromptTarget) => number | null

export interface AnswerLoginOptions {
  readonly windowId?: number | undefined
  readonly resolveOwner?: LoginOwnerResolver | undefined
  readonly fallbackWindowId?: number | null | undefined
  readonly canAnswer?: ((target: LoginPromptTarget | undefined) => boolean) | undefined
}

export interface PendingTargets {
  hasTabless: boolean
  readonly tabIds: Set<number>
  readonly windowIds: Set<number>
}

function isTablessTarget(target: LoginPromptTarget | undefined): boolean {
  return target === undefined || (target.tabId === undefined && target.windowId === undefined)
}

export function addTarget(targets: PendingTargets, target: LoginPromptTarget | undefined): boolean {
  if (isTablessTarget(target) || target === undefined) {
    if (targets.hasTabless) return false
    targets.hasTabless = true
    return true
  }
  if (target.tabId !== undefined) {
    if (targets.tabIds.has(target.tabId)) return false
    targets.tabIds.add(target.tabId)
    return true
  }
  if (target.windowId !== undefined) {
    if (targets.windowIds.has(target.windowId)) return false
    targets.windowIds.add(target.windowId)
    return true
  }
  return false
}

export function makeTargets(target: LoginPromptTarget | undefined): PendingTargets {
  const targets: PendingTargets = {
    hasTabless: false,
    tabIds: new Set<number>(),
    windowIds: new Set<number>(),
  }
  addTarget(targets, target)
  return targets
}

export function hasAnyTarget(targets: PendingTargets): boolean {
  return targets.hasTabless || targets.tabIds.size > 0 || targets.windowIds.size > 0
}

export function ownerWindowOfTargets(
  targets: PendingTargets,
  resolveOwner: LoginOwnerResolver,
  fallbackWindowId: number | null,
): number | null {
  for (const tabId of targets.tabIds) {
    const owner = resolveOwner({ tabId })
    if (owner !== null) return owner
  }
  for (const windowId of targets.windowIds) {
    const owner = resolveOwner({ windowId })
    if (owner !== null) return owner
  }
  return targets.hasTabless ? fallbackWindowId : null
}

export function canAnswerTargets(
  targets: PendingTargets,
  options: AnswerLoginOptions | undefined,
): boolean {
  if (options?.resolveOwner !== undefined) {
    if (options.windowId === undefined) return false
    return (
      ownerWindowOfTargets(targets, options.resolveOwner, options.fallbackWindowId ?? null) ===
      options.windowId
    )
  }
  if (options?.canAnswer !== undefined) {
    for (const tabId of targets.tabIds) {
      if (options.canAnswer({ tabId })) return true
    }
    for (const windowId of targets.windowIds) {
      if (options.canAnswer({ windowId })) return true
    }
    if (targets.hasTabless && targets.tabIds.size === 0 && targets.windowIds.size === 0) {
      return options.canAnswer(undefined)
    }
    return false
  }
  return true
}

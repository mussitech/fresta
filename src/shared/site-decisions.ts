import { hostOf } from './address.ts'
import type { AgentPermission } from './logins.ts'
import type { SiteRule } from './permissions.ts'

/** One thing decided about a site: a row of it in Settings, with its own way back. */
export type SiteDecision = { id: string; origin: string } & (
  | { kind: 'permission'; rule: SiteRule }
  | { kind: 'ads'; host: string }
  | { kind: 'certificate' }
  | { kind: 'agents' }
)

interface Decided {
  rules: readonly SiteRule[]
  /** Hosts where the ad blocker is paused. */
  adBlockAllow: readonly string[]
  /** Origins whose certificate warning the person went past. */
  certificates: readonly string[]
  agentPermissions: readonly AgentPermission[]
}

const ORDER: Record<SiteDecision['kind'], number> = {
  permission: 0,
  ads: 1,
  certificate: 2,
  agents: 3,
}

/** Everything decided, site by site and in the order of the sites' names. */
export function siteDecisions({
  rules,
  adBlockAllow,
  certificates,
  agentPermissions,
}: Decided): SiteDecision[] {
  const idOf = (...parts: string[]): string => JSON.stringify(parts)
  const all: SiteDecision[] = [
    ...rules.map((rule): SiteDecision => {
      const { origin, permission, app } = rule
      return { kind: 'permission', id: idOf('permission', origin, permission, app), origin, rule }
    }),
    // Paused by host, whatever the scheme and the port: it is the site of the plain address.
    ...adBlockAllow.map((host): SiteDecision => {
      return { kind: 'ads', id: idOf('ads', host), origin: `https://${host}`, host }
    }),
    ...certificates.map((origin): SiteDecision => {
      return { kind: 'certificate', id: idOf('certificate', origin), origin }
    }),
    ...[...new Set(agentPermissions.map(({ origin }) => origin))].map((origin): SiteDecision => {
      return { kind: 'agents', id: idOf('agents', origin), origin }
    }),
  ]
  return all.toSorted(
    (one, other) =>
      hostOf(one.origin).localeCompare(hostOf(other.origin)) ||
      one.origin.localeCompare(other.origin) ||
      ORDER[one.kind] - ORDER[other.kind],
  )
}

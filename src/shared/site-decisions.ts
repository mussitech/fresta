import { hostOf } from './address.ts'
import { siteHostOf } from './settings.ts'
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
  /** Origins of the cards on screen, which may have a row already removed. */
  shown: readonly string[]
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
  shown,
}: Decided): SiteDecision[] {
  const idOf = (...parts: string[]): string => JSON.stringify(parts)
  /** The card of the site of `host`, whatever its scheme and port; else that of its plain address. */
  const cardOf = (host: string): string => {
    const plain = `https://${host}`
    const cards = [
      ...shown,
      ...rules.map(({ origin }) => origin),
      ...certificates,
      ...agentPermissions.map(({ origin }) => origin),
    ].filter((origin) => siteHostOf(origin) === host)
    return cards.includes(plain) ? plain : (cards.toSorted()[0] ?? plain)
  }
  const all: SiteDecision[] = [
    ...rules.map((rule): SiteDecision => {
      const { origin, permission, app } = rule
      return { kind: 'permission', id: idOf('permission', origin, permission, app), origin, rule }
    }),
    // Paused by host, whatever the scheme and the port: one row, in a card of that host if any.
    ...adBlockAllow.map((host): SiteDecision => {
      return { kind: 'ads', id: idOf('ads', host), origin: cardOf(host), host }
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

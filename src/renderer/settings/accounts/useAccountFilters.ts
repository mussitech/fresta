import { useEffect, useState } from 'react'
import {
  ENVIRONMENTS,
  filterSiteAccounts,
  type LoginInfo,
  type SiteInfo,
} from '../../../shared/logins.ts'
import { namesOf } from '../../names-of.ts'

/** The group of the sites that have none. */
export const UNGROUPED = '\0ungrouped'

/** What the person searched and picked, and the sites it leaves in sight, by group. */
export function useAccountFilters(logins: LoginInfo[], sites: SiteInfo[]) {
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState('')
  const [filter, setFilter] = useState('')
  const accounts = Map.groupBy(logins, (login) => login.origin)
  const allSites = [...accounts.keys()].map(
    (origin) =>
      sites.find((site) => site.origin === origin) ?? { origin, group: '', env: '', domains: [] },
  )
  const groups = namesOf(allSites.map(({ group }) => group))
  const hasUngrouped = allSites.some((site) => site.group === '')
  const envs = namesOf(
    allSites.map(({ env }) => env),
    ENVIRONMENTS,
  )
  // Chosen filters fall back cleanly if their group or environment was removed.
  const env = envs.includes(filter) ? filter : ''
  const activeGroup =
    selectedGroup === UNGROUPED
      ? groups.length > 0 && hasUngrouped
        ? UNGROUPED
        : ''
      : groups.includes(selectedGroup)
        ? selectedGroup
        : ''
  useEffect(() => {
    if (selectedGroup !== activeGroup) setSelectedGroup(activeGroup)
    if (filter !== env) setFilter(env)
  }, [selectedGroup, activeGroup, filter, env])
  const matchedEntries = allSites
    .filter((site) => env === '' || site.env === env)
    .sort((one, other) => envs.indexOf(one.env) - envs.indexOf(other.env))
    .map((site) => ({
      site,
      accounts: filterSiteAccounts(site, accounts.get(site.origin) ?? [], query),
    }))
    .filter((entry) => entry.accounts.length > 0)
  const countByGroup = new Map<string, number>()
  let totalMatched = 0
  for (const entry of matchedEntries) {
    const count = entry.accounts.length
    totalMatched += count
    countByGroup.set(entry.site.group, (countByGroup.get(entry.site.group) ?? 0) + count)
  }
  const groupTargets =
    groups.length === 0
      ? ['']
      : activeGroup === ''
        ? [...groups, '']
        : [activeGroup === UNGROUPED ? '' : activeGroup]
  const visibleSections = groupTargets
    .map((group) => ({
      group,
      entries: matchedEntries.filter((entry) => entry.site.group === group),
    }))
    .filter((section) => section.entries.length > 0)
  return {
    query,
    setQuery,
    env,
    envs,
    setEnv: setFilter,
    groups,
    hasUngrouped,
    activeGroup,
    selectGroup: setSelectedGroup,
    countByGroup,
    totalMatched,
    visibleSections,
  }
}

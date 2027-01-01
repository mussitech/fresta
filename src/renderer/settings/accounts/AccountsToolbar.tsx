import { SearchField } from '../../SearchField.tsx'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'
import { GroupChip } from './GroupChip.tsx'
import { UNGROUPED, type useAccountFilters } from './useAccountFilters.ts'

/** The search, and the environments and groups to pick from. */
export function AccountsToolbar({ filters }: { filters: ReturnType<typeof useAccountFilters> }) {
  const { accounts: words, siteForm } = useText()
  const { query, env, envs, groups, activeGroup, countByGroup, selectGroup } = filters
  const ungrouped = countByGroup.get('') ?? 0
  return (
    <div className="accounts-toolbar">
      <div className="accounts-filter">
        <SearchField
          value={query}
          label={words.search}
          placeholder={words.search}
          onChange={filters.setQuery}
        />
        {envs.length > 0 && (
          <Segments
            label={siteForm.environment}
            name="env"
            options={['', ...envs].map((name) => ({
              value: name,
              text: name || words.allEnvironments,
            }))}
            value={env}
            onPick={filters.setEnv}
          />
        )}
      </div>
      {groups.length > 0 && (
        <div className="accounts-groups" role="group" aria-label={siteForm.group}>
          <GroupChip
            count={filters.totalMatched}
            isPressed={activeGroup === ''}
            onClick={() => {
              selectGroup('')
            }}
          >
            <span>{words.allGroups}</span>
          </GroupChip>
          {groups.map((group) => {
            const count = countByGroup.get(group) ?? 0
            return (
              <GroupChip
                key={group}
                count={count}
                isEmpty={count === 0}
                isPressed={activeGroup === group}
                onClick={() => {
                  selectGroup(activeGroup === group ? '' : group)
                }}
              >
                <span className="label">{group}</span>
              </GroupChip>
            )
          })}
          {filters.hasUngrouped && (
            <GroupChip
              count={ungrouped}
              isEmpty={ungrouped === 0}
              isPressed={activeGroup === UNGROUPED}
              onClick={() => {
                selectGroup(activeGroup === UNGROUPED ? '' : UNGROUPED)
              }}
            >
              <span>{words.otherGroup}</span>
            </GroupChip>
          )}
        </div>
      )}
    </div>
  )
}

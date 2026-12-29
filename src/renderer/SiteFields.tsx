import { ENVIRONMENTS, type SiteDetails, type SiteInfo } from '../shared/logins.ts'
import { namesOf } from './names-of.ts'

/** The details of a site as they are typed, with one domain per line. */
export type SiteText = Omit<SiteDetails, 'domains'> & { domains: string }

export const textOf = (site?: SiteDetails): SiteText => ({
  group: site?.group ?? '',
  env: site?.env ?? '',
  domains: site?.domains.join('\n') ?? '',
})
export const detailsOf = ({ domains, ...rest }: SiteText): SiteDetails => ({
  ...rest,
  domains: domains.split(/[\s,]+/).filter((domain) => domain !== ''),
})

interface SuggestedProps {
  label: string
  value: string
  placeholder: string
  suggestions: string[]
  onChange: (value: string) => void
}

/** Free text, with the usual answers one click away. */
function Suggested({ label, value, placeholder, suggestions, onChange }: SuggestedProps) {
  return (
    <div className="suggested">
      <label>
        {label}
        <input
          value={value}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => {
            onChange(event.target.value)
          }}
        />
      </label>
      {suggestions.map((suggestion) => (
        <button
          key={suggestion}
          type="button"
          className="chip"
          aria-pressed={suggestion === value}
          onClick={() => {
            onChange(suggestion === value ? '' : suggestion)
          }}
        >
          {suggestion}
        </button>
      ))}
    </div>
  )
}

interface Props {
  value: SiteText
  /** Every configured site: their groups and environments are suggested. */
  sites: SiteInfo[]
  onChange: (value: SiteText) => void
}

export function SiteFields({ value, sites, onChange }: Props) {
  return (
    <>
      <Suggested
        label="Group"
        value={value.group}
        placeholder="A client or a product"
        suggestions={namesOf(sites.map(({ group }) => group))}
        onChange={(group) => {
          onChange({ ...value, group })
        }}
      />
      <Suggested
        label="Environment"
        value={value.env}
        placeholder="Any name"
        suggestions={[...new Set([...ENVIRONMENTS, ...namesOf(sites.map(({ env }) => env))])]}
        onChange={(env) => {
          onChange({ ...value, env })
        }}
      />
      <label className="wide">
        Associated domains
        <textarea
          rows={2}
          value={value.domains}
          placeholder={'auth.example.com\napp.example.com'}
          spellCheck={false}
          onChange={(event) => {
            onChange({ ...value, domains: event.target.value })
          }}
        />
        <small>
          One per line. The accounts of this site also sign in there, so add only domains of the
          same owner.
        </small>
      </label>
    </>
  )
}

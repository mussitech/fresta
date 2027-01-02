import { useRef, useState } from 'react'
import type {
  AccessComparison,
  AccessUnreadable,
  AgentAccess,
} from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { CHECK, DOWNLOAD, KEY, UPLOAD } from '../../../icons.tsx'
import { isolated } from '../../../isolated.tsx'
import { ProfileAvatar } from '../../../ProfileAvatar.tsx'
import { useText } from '../../../text.ts'
import { useMounted } from '../../../useMounted.ts'
import { focusAfter } from '../../focus.ts'

interface Props {
  offer: AccessComparison
  /** False when the profile's first rule is the row without a project folder. */
  isFolder: boolean
  profile: ProfileSummary
  onDismiss: () => void
}

const asksAll = (access: AgentAccess): boolean =>
  access.agentAccounts === 'ask' && access.agentUploads === 'ask' && access.agentDownloads === 'ask'

/** In place of the offer when the access of the two profiles cannot be compared. */
export function UncomparedCard({ profile, onDismiss }: Pick<Props, 'profile' | 'onDismiss'>) {
  const { common, projects: words } = useText()
  const { name } = profile
  return (
    <section className="card first" aria-labelledby="first-rule-title">
      <FirstTitle profile={profile} />
      <p>{isolated(words.offerUnread(name), [name])}</p>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={(event) => {
            focusAfter(event.currentTarget)
            onDismiss()
          }}
        >
          {common.close}
        </button>
      </div>
    </section>
  )
}

function FirstTitle({ profile }: { profile: ProfileSummary }) {
  const { projects: words } = useText()
  return (
    <h2 id="first-rule-title">
      <span className="first-profile">
        <ProfileAvatar profile={profile} size="sm" />
        <bdi>{profile.name}</bdi>
      </span>{' '}
      {words.firstTitle}
    </h2>
  )
}

/** What the agents of a profile may do, shown on its first rule, with Default's beside it. */
export function FirstRuleCard({ offer, isFolder, profile, onDismiss }: Props) {
  const { agents, projects: words } = useText()
  const { may } = agents
  const [shown, setShown] = useState(offer)
  const [outcome, setOutcome] = useState<
    'offered' | 'changed' | 'failed' | 'copied' | AccessUnreadable
  >('offered')
  const isCopying = useRef(false)
  const isMounted = useMounted()
  const { name } = profile

  if (outcome === 'copied') {
    return (
      <section className="card first done" role="status">
        <span className="app-icon ok">{CHECK}</span>
        <span className="rule-path">
          <strong>{isolated(words.done(name), [name])}</strong>
          <small>{isolated(words.doneHint(name), [name])}</small>
        </span>
      </section>
    )
  }

  const copy = (button: HTMLElement): void => {
    if (isCopying.current) return
    isCopying.current = true
    window.browser.projects
      .copyAccess(shown.profile, shown.current, shown.defaults)
      .then(
        (answer) => {
          if (!isMounted.current) return
          if (answer.result === 'same') {
            focusAfter(button)
            onDismiss()
          } else if (answer.result === 'copied') {
            focusAfter(button)
            setOutcome('copied')
          } else if (answer.result === 'failed' || answer.result === 'unreadable') {
            setOutcome(answer.result)
          } else {
            setShown(answer.comparison)
            setOutcome('changed')
          }
        },
        () => {
          if (isMounted.current) setOutcome('failed')
        },
      )
      .finally(() => {
        isCopying.current = false
      })
  }

  const { current, defaults } = shown
  const rows = [
    {
      icon: KEY,
      what: may.accounts,
      now: may.account[current.agentAccounts].name,
      usual: may.account[defaults.agentAccounts].name,
    },
    {
      icon: UPLOAD,
      what: may.upload,
      now: may.uploadLevel[current.agentUploads].name,
      usual: may.uploadLevel[defaults.agentUploads].name,
    },
    {
      icon: DOWNLOAD,
      what: may.download,
      now: may.downloadLevel[current.agentDownloads].name,
      usual: may.downloadLevel[defaults.agentDownloads].name,
    },
  ]
  return (
    <section className="card first" aria-labelledby="first-rule-title">
      <FirstTitle profile={profile} />
      <p>
        {isolated(isFolder && asksAll(current) ? words.firstAsks(name) : words.firstDiffers(name), [
          name,
        ])}
      </p>
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">{isolated(words.now(name), [name])}</th>
            <th scope="col">{words.defaultColumn}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.what}>
              <th scope="row">
                <span>
                  {row.icon}
                  {row.what}
                </span>
              </th>
              <td>{row.now}</td>
              <td className="usual">{row.usual}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {outcome === 'changed' && (
        <p className="form-note" role="alert">
          {words.changed}
        </p>
      )}
      {outcome === 'failed' && (
        <p className="form-error" role="alert">
          {isolated(words.failed.copy(name), [name])}
        </p>
      )}
      {outcome === 'unreadable' && (
        <p className="form-error" role="alert">
          {words.copyUnread}
        </p>
      )}
      <div className="actions">
        <p>{words.copiedOnce}</p>
        <button
          type="button"
          className="secondary"
          onClick={(event) => {
            focusAfter(event.currentTarget)
            onDismiss()
          }}
        >
          {isolated(words.keep(name), [name])}
        </button>
        <button
          type="button"
          className="primary"
          onClick={(event) => {
            copy(event.currentTarget)
          }}
        >
          {words.sameAsDefault}
        </button>
      </div>
    </section>
  )
}

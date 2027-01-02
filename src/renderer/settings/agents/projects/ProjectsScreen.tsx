import { useRef, useState } from 'react'
import type {
  AccessComparison,
  PickedFolder,
  ProjectChange,
  ProjectError,
  ProjectRuleView,
} from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { visible } from '../../../../shared/unseen.ts'
import { FOLDER, FOLDER_PLUS, WARN } from '../../../icons.tsx'
import { useText } from '../../../text.ts'
import { Empty } from '../../Empty.tsx'
import { focusAfter, onScreen } from '../../focus.ts'
import { useRemovals, type Removal } from '../../useRemovals.ts'
import { AddCard } from './AddCard.tsx'
import { FirstRuleCard } from './FirstRuleCard.tsx'
import { NoProjectRow } from './NoProjectRow.tsx'
import { RemovedRow, RuleRow } from './RuleRow.tsx'
import { useProjects } from './useProjects.ts'

type Rule = ProjectRuleView & { id: string }

/** What was tried, for the place that says it did not work. */
const NO_PROJECT = 'no-project'
const ADD = 'add'
const PICK = 'pick'

interface Props {
  profiles: ProfileSummary[]
  /** `BrowserState.projectRulesVersion`. */
  version: number
  /** Whether the settings are in front: folders may have changed meanwhile. */
  isShown: boolean
}

/** Which profile the agents of each project folder use: one list for every profile. */
export function ProjectsScreen({ profiles, version, isShown }: Props) {
  const { projects: words, settings: titles } = useText()
  const ids = profiles.map((profile) => profile.id).join()
  const { list, isUnread, apply, reload } = useProjects(version, ids, isShown)
  const { saidOf, remove, rowsOf, failed, why } = useRemovals<Rule>('li.rule')
  const [picked, setPicked] = useState<PickedFolder[] | null>(null)
  const [offer, setOffer] = useState<{
    access: AccessComparison
    isFolder: boolean
    turn: number
  } | null>(null)
  const [error, setError] = useState({ at: '', text: '' })
  const isBusy = useRef(false)
  const offers = useRef(0)

  const errorAt = (at: string): string => (error.at === at ? error.text : '')

  /** Makes one change and shows what it answered; true when it was saved. */
  const settle = async (
    at: string,
    operation: string,
    run: () => Promise<ProjectChange>,
  ): Promise<boolean> => {
    if (isBusy.current) return false
    isBusy.current = true
    setError({ at: '', text: '' })
    const refused = (reason: ProjectError): void => {
      setError({ at, text: `${operation} ${words.reasons[reason]}` })
      // The list on the screen is behind what is on disk.
      if (reason === 'unknown-rule' || reason === 'place-changed') reload()
    }
    try {
      const result = await run()
      if (!result.ok) {
        refused(result.error)
        return false
      }
      apply(result.list)
      if (result.offer) {
        offers.current += 1
        setOffer({ access: result.offer, isFolder: at !== NO_PROJECT, turn: offers.current })
      }
      return true
    } catch {
      refused('not-saved')
      return false
    } finally {
      isBusy.current = false
    }
  }

  const pick = (): void => {
    setError({ at: '', text: '' })
    window.browser.projects.pick().then(
      (folders) => {
        if (folders.length > 0) setPicked(folders)
      },
      () => {
        setError({ at: PICK, text: words.failed.pick })
      },
    )
  }

  /** The card leaves the screen with the focus: it goes back to what opened it. */
  const closeAdding = (button: Element): void => {
    focusAfter(button, () => onScreen('button.add-folders'))
    setPicked(null)
    setError({ at: '', text: '' })
  }

  const addButton = (
    <button type="button" className="primary add-folders" onClick={pick}>
      {FOLDER_PLUS}
      <span>{words.add}</span>
    </button>
  )

  const rows = list ? rowsOf(list.rules.map((rule) => ({ ...rule, id: rule.folder }))) : []
  const isUntouched = list?.file === 'none' && rows.length === 0
  const isFirstUse = isUntouched && picked === null
  const offered = offer && profiles.find((profile) => profile.id === offer.access.profile)

  const removedText = ({ isDone, answer }: Removal<Rule>): string => {
    if (!isDone) return ''
    const follows = typeof answer === 'string' ? answer : null
    if (follows === null) return words.removed
    const isThere = list?.rules.some((rule) => rule.folder === follows)
    return isThere ? words.removedFollows(visible(follows)) : words.removedOnly
  }
  const lastRemoved = rows.find(({ item, gone }) => gone && item.id === saidOf)?.gone

  return (
    <>
      <header>
        <h1>{titles.projects}</h1>
        <p>
          {words.intro}
          {!isUntouched && ` ${words.sameEverywhere}`}
        </p>
        {list && !isFirstUse && addButton}
      </header>
      <span className="sr-only" role="status" aria-live="polite">
        {lastRemoved && removedText(lastRemoved)}
      </span>
      {errorAt(PICK) !== '' && (
        <p className="projects-error" role="alert">
          {errorAt(PICK)}
        </p>
      )}
      {isUnread && (
        <p className="projects-error" role="alert">
          {words.failed.list}
        </p>
      )}
      {list?.file === 'damaged' && (
        <div className="record-note" role="alert">
          {WARN}
          <span>
            <strong>{words.damaged}</strong>
            <br />
            {words.damagedHint}
          </span>
        </div>
      )}
      {picked && (
        <AddCard
          key={picked.map((one) => one.folder).join('\n')}
          folders={picked}
          profiles={profiles}
          error={errorAt(ADD)}
          onCancel={closeAdding}
          onAdd={(profile, inside) => {
            const folders = picked.map((one) => one.folder)
            const button = document.activeElement
            void settle(ADD, words.failed.add(folders.length), () =>
              window.browser.projects.add(folders, profile, inside),
            ).then((isSaved) => {
              if (isSaved && button) closeAdding(button)
            })
          }}
        />
      )}
      {offer && offered && (
        <FirstRuleCard
          key={offer.turn}
          offer={offer.access}
          isFolder={offer.isFolder}
          profile={offered}
          onDismiss={() => {
            setOffer(null)
          }}
        />
      )}
      {isFirstUse && (
        <div className="projects-first">
          <Empty icon={FOLDER} title={words.allDefault} hint={words.allDefaultHint} />
          {addButton}
        </div>
      )}
      {list?.file === 'ok' && rows.length === 0 && (
        <Empty icon={FOLDER} title={words.noFolders} hint={words.noFoldersHint} />
      )}
      {list && rows.length > 0 && (
        <ul className="card">
          {rows.map(({ item: rule, gone, index }) =>
            gone ? (
              <RemovedRow key={rule.id} folder={rule.folder} says={removedText(gone)} />
            ) : (
              <RuleRow
                key={rule.id}
                rule={rule}
                profiles={profiles}
                error={failed === rule.id ? `${words.failed.remove} ${why}` : errorAt(rule.id)}
                onChange={(patch) => {
                  void settle(rule.id, words.failed.change, () =>
                    window.browser.projects.change(rule.folder, patch),
                  )
                }}
                onUseNewPlace={(button, to) => {
                  focusAfter(button)
                  void settle(rule.id, words.failed.place, () =>
                    window.browser.projects.useNewPlace(rule.folder, to),
                  )
                }}
                onRemove={(button) => {
                  remove(button, rule, index, async () => {
                    const result = await window.browser.projects.remove(rule.folder)
                    if (!result.ok) throw new Error(words.reasons[result.error])
                    apply(result.list)
                    return result.follows
                  })
                }}
              />
            ),
          )}
        </ul>
      )}
      {list && list.file !== 'none' && (
        <>
          <NoProjectRow
            row={list.noProject}
            profiles={profiles}
            error={errorAt(NO_PROJECT)}
            onPick={(profile) => {
              void settle(NO_PROJECT, words.failed.noProject, () =>
                window.browser.projects.setNoProject(profile),
              )
            }}
          />
          <p className="limit">{words.limit}</p>
        </>
      )}
    </>
  )
}

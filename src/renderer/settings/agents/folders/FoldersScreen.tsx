import { useRef, useState } from 'react'
import type {
  AccessComparison,
  AccessUnreadable,
  PickedFolder,
  ProjectChange,
  ProjectError,
  ProjectRuleView,
  ReplacedRule,
} from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { visible } from '../../../../shared/unseen.ts'
import { FOLDER, FOLDER_PLUS, WARN } from '../../../icons.tsx'
import { useText } from '../../../text.ts'
import { Empty } from '../../Empty.tsx'
import { focusAfter, onScreen } from '../../focus.ts'
import { useRemovals, type Removal } from '../../useRemovals.ts'
import { AddCard } from './AddCard.tsx'
import { FirstRuleCard, UncomparedCard } from './FirstRuleCard.tsx'
import { WithoutFolderRow } from './WithoutFolderRow.tsx'
import type { Replaced } from './ReplaceQuestion.tsx'
import { RemovedRow, RuleRow } from './RuleRow.tsx'
import { useFolders } from './useFolders.ts'
import { isolated } from '../../../isolated.tsx'

type Rule = ProjectRuleView & { id: string }

/** What was tried, for the place that says it did not work. */
const NO_PROJECT = 'no-project'
const ADD = 'add'
const PICK = 'pick'

/** Sends a change with the rules the person agreed to replace. */
async function replacing(
  send: (replaces: ReplacedRule[]) => Promise<ProjectChange>,
  replaces: ReplacedRule[],
): Promise<ProjectChange> {
  const result = await send(replaces)
  // They are gone meanwhile: there is nothing left to ask about.
  const isNothing = !result.ok && result.error === 'replaces-differ' && result.replaces.length === 0
  return isNothing ? send([]) : result
}

interface Props {
  profiles: ProfileSummary[]
  /** `BrowserState.projectRulesVersion`. */
  version: number
  /** Whether the settings are in front: folders may have changed meanwhile. */
  isShown: boolean
}

/** Which profile the agents of each project folder use: one list for every profile. */
export function FoldersScreen({ profiles, version, isShown }: Props) {
  const { page, folders: words, settings: titles } = useText()
  const ids = profiles.map((profile) => profile.id).join()
  const { list, isUnread, apply, reload } = useFolders(version, ids, isShown)
  const { saidOf, remove, rowsOf, failed, why } = useRemovals<Rule>('li.rule')
  const [picked, setPicked] = useState<PickedFolder[] | null>(null)
  const [offer, setOffer] = useState<{
    access: AccessComparison | AccessUnreadable
    profile: string
    isFolder: boolean
    turn: number
  } | null>(null)
  /** The change that waits for a yes, by what was tried. */
  const [asked, setAsked] = useState<{ at: string; replaces: Replaced[] } | null>(null)
  const [error, setError] = useState({ at: '', text: '' })
  const isBusy = useRef(false)
  const offers = useRef(0)

  const errorAt = (at: string): string => (error.at === at ? error.text : '')

  const questionAt = (at: string): Replaced[] | null => (asked?.at === at ? asked.replaces : null)

  /** Nothing was written: the focus goes back to the button that asked for the change. */
  const keep = (button: HTMLElement, around: string, opener: string): void => {
    const place = button.closest(around)
    focusAfter(button, () => place?.querySelector<HTMLElement>(opener))
    setAsked(null)
  }

  /**
   * Makes one change and shows what it answered; true when it was saved. `profile` is the one it
   * gives, which an offer may be about.
   */
  const settle = async (
    at: string,
    operation: string,
    run: () => Promise<ProjectChange>,
    profile: string | null = null,
  ): Promise<boolean> => {
    if (isBusy.current) return false
    isBusy.current = true
    setError({ at: '', text: '' })
    const refused = (reason: ProjectError): void => {
      setAsked(null)
      // With a profile that cannot be read, the one picked is not what is wrong.
      const why =
        reason === 'profile-unavailable' && list && list.unreadableProfiles.length > 0
          ? words.noProfileMeanwhile
          : words.reasons[reason]
      setError({ at, text: `${operation} ${why}` })
      // The list on the screen is behind what is on disk.
      const isBehind =
        reason === 'unknown-rule' || reason === 'place-changed' || reason === 'list-damaged'
      if (isBehind) reload()
    }
    try {
      const result = await run()
      if (!result.ok) {
        if (result.error === 'replaces-differ') setAsked({ at, replaces: result.replaces })
        else refused(result.error)
        return false
      }
      setAsked(null)
      apply(result.list)
      if (result.offer && profile !== null) {
        offers.current += 1
        const isFolder = at !== NO_PROJECT
        setOffer({ access: result.offer, profile, isFolder, turn: offers.current })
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
    setAsked(null)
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
    setAsked(null)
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
  const offered = offer && profiles.find((profile) => profile.id === offer.profile)
  const unreadable = list?.unreadableProfiles ?? []
  const unreadNames = unreadable.map((id) => profiles.find((one) => one.id === id)?.name ?? id)
  const isUnsure = unreadable.length > 0

  const removedText = ({ isDone, answer }: Removal<Rule>): string => {
    if (!isDone) return ''
    const follows = typeof answer === 'string' ? answer : null
    if (follows === null) return words.removed
    const other = list?.rules.find((rule) => rule.folder === follows)
    return other ? words.removedFollows(visible(other.short)) : words.removedOnly
  }
  const lastRemoved = rows.find(({ item, gone }) => gone && item.id === saidOf)?.gone

  return (
    <>
      <header>
        <h1>{titles.folders}</h1>
        <p>
          {words.intro}
          {!isUntouched && ` ${words.sameEverywhere}`}
        </p>
        {list && list.file !== 'unreadable' && !isFirstUse && addButton}
      </header>
      <span className="sr-only" role="status" aria-live="polite">
        {lastRemoved && removedText(lastRemoved)}
      </span>
      {errorAt(PICK) !== '' && (
        <p className="folders-error" role="alert">
          {errorAt(PICK)}
        </p>
      )}
      {isUnread && (
        <p className="folders-error" role="alert">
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
      {list?.file === 'unreadable' && (
        <div className="record-note" role="alert">
          {WARN}
          <span>
            <strong>{words.unread}</strong>
            <br />
            {words.unreadHint}
          </span>
          <button type="button" className="secondary compact" onClick={reload}>
            {page.retry}
          </button>
        </div>
      )}
      {isUnsure && (
        <div className="record-note" role="alert">
          {WARN}
          <span>
            <strong>
              {isolated(
                words.unreadProfiles(unreadNames.join(', '), unreadNames.length),
                unreadNames,
              )}
            </strong>
            <br />
            {words.unreadProfilesHint}
          </span>
          <button
            type="button"
            className="secondary compact"
            onClick={() => {
              void window.browser.run({ type: 'open-settings', section: 'profiles' })
            }}
          >
            {words.openProfiles}
          </button>
        </div>
      )}
      {picked && (
        <AddCard
          key={picked.map((one) => one.folder).join('\n')}
          folders={picked}
          profiles={profiles}
          error={errorAt(ADD)}
          startsOver={list?.file === 'damaged'}
          onCancel={closeAdding}
          question={questionAt(ADD)}
          onKeep={(button) => {
            keep(button, '.add-card', '.actions .primary')
          }}
          onAdd={(profile, inside, replaces) => {
            const folders = picked.map((one) => one.folder)
            const button = document.activeElement
            const startOver = list?.file === 'damaged'
            void settle(
              ADD,
              words.failed.add(folders.length),
              () =>
                replacing(
                  (named) =>
                    window.browser.projects.add(folders, profile, inside, named, startOver),
                  replaces,
                ),
              profile,
            ).then((isSaved) => {
              if (isSaved && button) closeAdding(button)
            })
          }}
        />
      )}
      {offer &&
        offered &&
        (offer.access === 'unreadable' ? (
          <UncomparedCard
            key={offer.turn}
            profile={offered}
            onDismiss={() => {
              setOffer(null)
            }}
          />
        ) : (
          <FirstRuleCard
            key={offer.turn}
            offer={offer.access}
            isFolder={offer.isFolder}
            profile={offered}
            onDismiss={() => {
              setOffer(null)
            }}
          />
        ))}
      {isFirstUse && (
        <div className="folders-first">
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
              <RemovedRow key={rule.id} rule={rule} says={removedText(gone)} />
            ) : (
              <RuleRow
                key={rule.id}
                rule={rule}
                question={questionAt(rule.id)}
                isUnsure={isUnsure}
                onKeep={(button) => {
                  keep(button, 'li.rule', '.new-place button')
                }}
                profiles={profiles}
                error={failed === rule.id ? `${words.failed.remove} ${why}` : errorAt(rule.id)}
                onChange={(patch) => {
                  void settle(
                    rule.id,
                    words.failed.change,
                    () => window.browser.projects.change(rule.folder, patch),
                    patch.profile ?? null,
                  )
                }}
                onUseNewPlace={(button, to, replaces) => {
                  focusAfter(button)
                  void settle(rule.id, words.failed.place, () =>
                    replacing(
                      (named) => window.browser.projects.useNewPlace(rule.folder, to, named),
                      replaces,
                    ),
                  )
                }}
                onRemove={(button) => {
                  remove(button, rule, index, async () => {
                    const result = await window.browser.projects.remove(rule.folder)
                    if (!result.ok) {
                      // Removing replaces nothing, so that answer never comes.
                      const { error } = result
                      const reason = error === 'replaces-differ' ? 'not-saved' : error
                      throw new Error(words.reasons[reason])
                    }
                    apply(result.list)
                    return result.follows
                  })
                }}
              />
            ),
          )}
        </ul>
      )}
      {list?.file === 'ok' && (
        <>
          <WithoutFolderRow
            row={list.noProject}
            profiles={profiles}
            error={errorAt(NO_PROJECT)}
            isUnsure={isUnsure}
            onPick={(profile) => {
              void settle(
                NO_PROJECT,
                words.failed.withoutFolder,
                () => window.browser.projects.setNoProject(profile),
                profile,
              )
            }}
          />
          <p className="limit">{words.limit}</p>
        </>
      )}
    </>
  )
}

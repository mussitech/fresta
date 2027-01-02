// The cards of the agents that wait for a profile: one for each folder, and one for "no project
// folder". Each connection keeps its own answer, and what a card says is worked out from all of
// them, so that no agent's doubt hides another's.
import type { ProfileWaiting, WaitingWhy } from '../shared/agent-routing.ts'
import { nameAgent } from '../shared/agents.ts'
import type { RouteAnswer } from './route-query.ts'
import { shortFolder } from './short-folder.ts'
import { shownPath } from './shown-text.ts'

const MOST_CARDS = 20
const MOST_AGENTS = 10
const MOST_ALSO = 5

export interface Waiter {
  readonly id: string
  readonly hello: { readonly client: string }
  /** As it may be shown. */
  readonly session: string | null
  readonly declined: boolean
  readonly answer: RouteAnswer | null
}

interface Card<W> {
  readonly id: string
  readonly members: Set<W>
}

/** The first of these that any agent on the card has is what the card says. */
const WHYS: readonly WaitingWhy[] = ['unchecked', 'two-rules', 'too-wide', 'folders-differ']

const keyOf = (folder: string | null): string => (folder === null ? 'none' : `folder:${folder}`)

const whyOf = ({ route }: RouteAnswer): WaitingWhy | undefined =>
  route.kind === 'ask' ? route.why : undefined

/** Whether a rule can settle what is asked: a real folder, which the program does not doubt. */
export const settleable = ({ resolved, also }: RouteAnswer): boolean =>
  resolved && also.length === 0

export class WaitingCards<W extends Waiter> {
  readonly #cards = new Map<string, Card<W>>()
  readonly #keys = new Map<W, string>()
  #nextId = 1

  has(one: W): boolean {
    return this.#keys.has(one)
  }

  /** The agents on the card of that id; none when there is no such card. */
  on(id: string): W[] {
    const card = [...this.#cards.values()].find((each) => each.id === id)
    return card ? [...card.members] : []
  }

  /** Whether the card of that id is the one for this folder. */
  isFor(id: string, folder: string | null): boolean {
    return this.#cards.get(keyOf(folder))?.id === id
  }

  /**
   * On the card of the folder of its answer. With no room there, it stays where it is, and one
   * that had no card gets none.
   */
  put(one: W): void {
    if (one.answer === null) return
    const key = keyOf(one.answer.folder)
    const current = this.#keys.get(one)
    if (current === key) return
    let card = this.#cards.get(key)
    const frees = current !== undefined && this.#cards.get(current)?.members.size === 1
    const isFull = card
      ? card.members.size >= MOST_AGENTS
      : this.#cards.size - (frees ? 1 : 0) >= MOST_CARDS
    if (isFull) return
    this.remove(one)
    card ??= { id: `waiting-${this.#nextId++}`, members: new Set() }
    card.members.add(one)
    this.#cards.set(key, card)
    this.#keys.set(one, key)
  }

  remove(one: W): void {
    const key = this.#keys.get(one)
    if (key === undefined) return
    this.#keys.delete(one)
    const card = this.#cards.get(key)
    card?.members.delete(one)
    if (card?.members.size === 0) this.#cards.delete(key)
  }

  get shown(): ProfileWaiting[] {
    return [...this.#cards.values()].map(({ id, members }) => {
      const agents = [...members]
      const answers = agents.flatMap((one) => (one.answer === null ? [] : [one.answer]))
      const folder = answers[0]?.folder ?? null
      const also = [...new Set(answers.flatMap((answer) => answer.also))]
      return {
        id,
        folder: folder === null ? null : shownPath(folder),
        short: folder === null ? null : shownPath(shortFolder(folder)),
        agents: agents.map((one) => ({
          id: one.id,
          name: nameAgent(one.hello.client, []),
          session: one.session,
        })),
        also: also.slice(0, MOST_ALSO).map(shownPath),
        why: WHYS.find((why) => answers.some((answer) => whyOf(answer) === why)) ?? 'no-rule',
        asking: agents.some((one) => !one.declined),
        canRemember: answers.some(settleable),
      }
    })
  }
}

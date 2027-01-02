// The cards of the agents that wait for a profile: one for each folder, and one for "no project
// folder". Each connection keeps its own answer, and what a card says is worked out from all of
// them, so that no agent's doubt hides another's.
import type { ProfileWaiting, WaitingWhy } from '../shared/agent-routing.ts'
import { nameAgent } from '../shared/agents.ts'
import type { RouteAnswer } from './route-query.ts'
import { shownPath, shownShort } from './shown-text.ts'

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
  /** The folder that every agent on it is asked about; null for "no project folder". */
  readonly folder: string | null
  readonly members: Set<W>
}

/** After "Not now" an agent takes no place under a limit. */
const asks = (one: Waiter): boolean => !one.declined
const hasAsking = (card: Card<Waiter>): boolean => [...card.members].some(asks)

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
   * On the card of the folder of its answer, and off any other. With no room there it gets none,
   * and is asked again at its next call.
   */
  put(one: W): void {
    if (one.answer === null) return
    const { folder } = one.answer
    const key = keyOf(folder)
    if (this.#keys.get(one) === key) return
    this.remove(one)
    let card = this.#cards.get(key)
    if (asks(one) && this.#isFull(card)) return
    card ??= { id: `waiting-${this.#nextId++}`, folder, members: new Set() }
    card.members.add(one)
    this.#cards.set(key, card)
    this.#keys.set(one, key)
  }

  #isFull(card: Card<W> | undefined): boolean {
    if (card && hasAsking(card)) return [...card.members].filter(asks).length >= MOST_AGENTS
    return [...this.#cards.values()].filter(hasAsking).length >= MOST_CARDS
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
    return [...this.#cards.values()].map(({ id, folder, members }) => {
      const all = [...members]
      const agents = [...all.filter(asks), ...all.filter((one) => one.declined)]
      const answers = agents.flatMap((one) => (one.answer === null ? [] : [one.answer]))
      const also = [...new Set(answers.flatMap((answer) => answer.also))]
      return {
        id,
        folder: folder === null ? null : shownPath(folder),
        short: folder === null ? null : shownShort(folder),
        agents: agents.slice(0, MOST_AGENTS).map((one) => ({
          id: one.id,
          name: nameAgent(one.hello.client, []),
          session: one.session,
        })),
        agentsHidden: Math.max(0, agents.length - MOST_AGENTS),
        also: also.slice(0, MOST_ALSO).map(shownPath),
        alsoHidden: Math.max(0, also.length - MOST_ALSO),
        why: WHYS.find((why) => answers.some((answer) => whyOf(answer) === why)) ?? 'no-rule',
        asking: agents.some(asks),
        canRemember: answers.some(settleable),
      }
    })
  }
}

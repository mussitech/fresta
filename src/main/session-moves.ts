// What "Move now" and "Wrong profile?" leave for the next connection of one connector, when the
// person did not ask to remember it: a move by rule keeps nothing, the rule decides.
//
// A token is here from the move until a connection made after it has a tool call taken by a
// profile, a move is remembered as a rule, or the browser quits. While it is here, its connections
// never take Default by themselves: they get the profile of the move, or the person is asked.

/** How long the connection of a moved agent has to come back; the move then stays with it. */
const MOVE_WITHIN = 30_000

interface Move {
  readonly profile: string
  readonly until: number
}

export class SessionMoves {
  /** By the token of a connector; null once the move can no longer be made, and is still owed. */
  readonly #moves = new Map<string, Move | null>()
  readonly #now: () => number

  constructor(now: () => number) {
    this.#now = now
  }

  keep(token: string, profile: string): void {
    this.#moves.set(token, { profile, until: this.#now() + MOVE_WITHIN })
  }

  /** Whether an agent of this token was moved and has not worked since. */
  isOwed(token: string | undefined): boolean {
    return token !== undefined && this.#moves.has(token)
  }

  /** The profile to move to: taken once, and only soon. */
  take(token: string): string | null {
    const move = this.#moves.get(token)
    if (!move) return null
    this.#moves.set(token, null)
    return this.#now() <= move.until ? move.profile : null
  }

  end(token: string | undefined): void {
    if (token !== undefined) this.#moves.delete(token)
  }

  /** No move leads to a profile that is being deleted. */
  forget(profile: string): void {
    for (const [token, move] of this.#moves) {
      if (move?.profile === profile) this.#moves.set(token, null)
    }
  }

  clear(): void {
    this.#moves.clear()
  }
}

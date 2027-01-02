// What "Move now" and "Wrong profile?" leave for the next connection of one connector, when the
// person did not ask to remember it: a move by rule keeps nothing, the rule decides.

/** How long the connection of a moved agent has to come back; the move then stays with it. */
const MOVE_WITHIN = 30_000

interface Move {
  readonly profile: string
  readonly until: number
}

export class SessionMoves {
  /** By the token of a connector. */
  readonly #moves = new Map<string, Move>()
  readonly #now: () => number

  constructor(now: () => number) {
    this.#now = now
  }

  keep(token: string, profile: string): void {
    this.#moves.set(token, { profile, until: this.#now() + MOVE_WITHIN })
  }

  /** The profile to move to: taken once, and only soon. */
  take(token: string): string | null {
    const move = this.#moves.get(token)
    this.#moves.delete(token)
    return move && this.#now() <= move.until ? move.profile : null
  }

  delete(token: string): void {
    this.#moves.delete(token)
  }

  /** No move leads to a profile that is being deleted. */
  forget(profile: string): void {
    for (const [token, move] of this.#moves) if (move.profile === profile) this.delete(token)
  }

  clear(): void {
    this.#moves.clear()
  }
}

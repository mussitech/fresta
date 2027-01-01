import { HIDDEN } from '../hidden.ts'
import type { Outcome } from '../vault/login-desk.ts'
import { AgentError } from './agent-error.ts'

/** Below the shortest limit agents put on one call. */
export const HUMAN_WAIT = 45_000

export const CLOSED =
  'The question was closed before the person answered it, with its tab or window. Call this again to ask.'

export function mustBeYes(
  outcome: Outcome,
  what: string,
  /** What a "no" closes the question about. */
  about: 'account' | 'site',
  whenHidden: string,
): void {
  // Only a request to add an account ends 'elsewhere', and it does not come through here.
  if (outcome === 'closed' || outcome === 'elsewhere') throw new AgentError(CLOSED)
  if (outcome === 'changed') {
    throw new AgentError(
      'The person changed or removed that account meanwhile. Call list_logins and try again.',
    )
  }
  if (outcome === 'no') {
    throw new AgentError(
      `The person did not allow you to ${what}. This question about that ${about} stays closed for five minutes.`,
    )
  }
  if (outcome === 'waiting') {
    throw new AgentError(
      HIDDEN
        ? whenHidden
        : `The person has not answered yet whether you may ${what}. Call this again to keep waiting.`,
    )
  }
}

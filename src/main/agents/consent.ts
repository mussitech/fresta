import { HIDDEN } from '../hidden.ts'
import type { Outcome } from '../vault/login-desk.ts'
import { AgentError } from './agent-error.ts'

/** Below the shortest limit agents put on one call. */
export const HUMAN_WAIT = 45_000

export function mustBeYes(outcome: Outcome, what: string, whenHidden: string): void {
  if (outcome === 'changed') {
    throw new AgentError(
      'The person changed or removed that account meanwhile. Call list_logins and try again.',
    )
  }
  if (outcome === 'no') {
    throw new AgentError(
      `The person did not allow you to ${what}. This question about that site stays closed for five minutes.`,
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

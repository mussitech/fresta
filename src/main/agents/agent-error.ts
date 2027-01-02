/** Something the agent can act on, in words meant for it. */
export class AgentError extends Error {}

export const NOT_YOURS = "This tab is no longer yours: it is the person's now. Call list_tabs."

/** The one refusal that must reach the agent also where other failures of a page are put aside. */
export class PersonHasControl extends AgentError {
  constructor(message = 'The person has control of this tab. Call wait_for_human.') {
    super(message)
  }
}

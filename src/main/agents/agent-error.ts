/** Something the agent can act on, in words meant for it. */
export class AgentError extends Error {}

/** The one refusal that must reach the agent also where other failures of a page are put aside. */
export class PersonHasControl extends AgentError {
  constructor() {
    super('The person has control of this tab. Call wait_for_human.')
  }
}

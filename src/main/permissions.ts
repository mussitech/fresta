import { randomUUID } from 'node:crypto'
import type { Session } from 'electron'
import { policyFor } from '../shared/permissions.ts'
import type { PermissionPrompt } from '../shared/types.ts'

interface Pending extends PermissionPrompt {
  key: string
  callbacks: ((allowed: boolean) => void)[]
}

const schemeOf = (url = ''): string => (URL.canParse(url) ? new URL(url).protocol : '')
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : 'null')

/** Decides what sites may use. Questions wait in the toolbar and never block the window. */
export class Permissions {
  readonly #onChange: () => void
  readonly #answers = new Map<string, boolean>()
  #pending: Pending[] = []
  #nextId = 1

  constructor(onChange: () => void) {
    this.#onChange = onChange
  }

  /** Decides for the sites of this session too. */
  watch(session: Session): void {
    // What was allowed in a tab that leaves nothing behind is only for that tab, and the reverse.
    const scope = session.isPersistent() ? '' : `${randomUUID()} `
    session.setPermissionCheckHandler((_page, permission, origin) => {
      const policy = policyFor(permission)
      if (policy !== 'ask') return policy === 'allow'
      return this.#answers.get(`${scope}${originOf(origin)} ${permission}`) === true
    })
    session.setPermissionRequestHandler((_page, permission, callback, details) => {
      const origin = originOf(details.requestingUrl)
      const policy = policyFor(permission)
      // One answer per app: letting a site open one does not let it open the others.
      const app = 'externalURL' in details ? schemeOf(details.externalURL) : ''
      if (policy === 'ask' && origin !== 'null')
        this.#ask({ origin, permission, app }, scope, callback)
      else callback(policy === 'allow')
    })
  }

  get prompt(): PermissionPrompt | null {
    const first = this.#pending[0]
    return first
      ? { id: first.id, origin: first.origin, permission: first.permission, app: first.app }
      : null
  }

  answer(id: number, allowed: boolean): void {
    const asked = this.#pending.find((pending) => pending.id === id)
    if (!asked) return
    this.#pending = this.#pending.filter((pending) => pending !== asked)
    this.#answers.set(asked.key, allowed)
    for (const callback of asked.callbacks) callback(allowed)
    this.#onChange()
  }

  forgetAnswers(): void {
    this.#answers.clear()
  }

  #ask(
    asked: Omit<PermissionPrompt, 'id'>,
    scope: string,
    callback: (allowed: boolean) => void,
  ): void {
    const key = scope + [asked.origin, asked.permission, asked.app].join(' ').trim()
    const known = this.#answers.get(key)
    if (known !== undefined) {
      callback(known)
      return
    }
    const waiting = this.#pending.find((pending) => pending.key === key)
    if (waiting) {
      waiting.callbacks.push(callback)
      return
    }
    this.#pending.push({ id: this.#nextId++, key, ...asked, callbacks: [callback] })
    this.#onChange()
  }
}

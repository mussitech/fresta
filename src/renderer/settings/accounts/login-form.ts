import type { LoginForm } from '../../../shared/logins.ts'

export function hostOf(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin
}

export const EMPTY: LoginForm = {
  origin: '',
  name: '',
  username: '',
  kind: 'password',
  password: '',
  code: '',
}

import type { LoginForm } from '../../../shared/logins.ts'

export const EMPTY: LoginForm = {
  origin: '',
  name: '',
  username: '',
  kind: 'password',
  password: '',
  code: '',
}

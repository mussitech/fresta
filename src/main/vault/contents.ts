/**
 * What the vault file holds, and what can be taken out of it. Nothing here reads or writes: both
 * the vault and the cipher use it.
 */
import { createHash } from 'node:crypto'
import type { AgentAction, LoginForm, SiteInfo } from '../../shared/logins.ts'

/** What an agent asked an account to be called, and whose it is. */
export type Asked = Pick<LoginForm, 'name' | 'username'>

export interface Grant {
  client: string
  folder: string
  label: string
  /** It may also create other accounts on this site. Only grants from 1.1.0 and before have it. */
  canAdd?: boolean
  /** Missing in grants from before dates were kept. */
  at?: number
}

/** "Always on this site": for every agent and every account of the site. */
export interface SiteGrant {
  origin: string
  action: AgentAction
  /** Missing in the upload rules from before 1.1.1, which kept no date. */
  at?: number
}

export interface Login extends LoginForm {
  id: string
  grants: Grant[]
  /**
   * Grants from 1.1.0 whose "sign in" the person removed and whose "create accounts" they kept. Apart,
   * so that an older version does not read them as grants to sign in.
   */
  adders?: Grant[]
  byAgent?: boolean
  /**
   * What an agent that asked for the account chose, of what the account still has. Only for the
   * labels: no rule reads it.
   */
  namedByAgent?: Partial<Asked>
  /**
   * Digest of the password the person typed or imported. Theirs only while it is that of the one in
   * use: an older version keeps this field when it changes the password.
   */
  typedByPerson?: string
  /** A password given to the site that it has not taken yet. */
  next?: string
  /** A sign-in saw the site refuse the one waiting: the one in use is tried first. */
  nextRefused?: true
  /** What an agent or a sign-in put aside: the site may have any of them. */
  discarded?: string[]
  /** The agent that created it said the site did not. */
  isRefused?: true
}

export interface Contents {
  version: 1
  logins: Login[]
  /** Missing in files from before sites could be configured. */
  sites?: SiteInfo[]
  /** Missing in files from before 1.1.1, which ignores it: going back asks again. */
  permissions?: SiteGrant[]
}

/** Only for text this browser encrypted. */
export const parseContents = (text: string): Contents => JSON.parse(text) as Contents

export const digestOf = (password: string): string =>
  createHash('sha256').update(password).digest('base64')

/** Every password an account holds: the one in use, the one waiting and those set aside. */
export const passwordsIn = ({ password, next = '', discarded = [] }: Login): string[] =>
  [password, next, ...discarded].filter((one) => one !== '')

export const permissionId = (
  origin: string,
  action: AgentAction,
  agent: { name: string; folder: string } | null,
  account: string | null,
): string => JSON.stringify([origin, action, agent && [agent.name, agent.folder], account])

export const withoutAdding = (grant: Grant): Grant => {
  const rest = { ...grant }
  delete rest.canAdd
  return rest
}

export const withAdders = (login: Login, adders: Grant[]): Login => {
  const rest = { ...login }
  delete rest.adders
  return adders.length === 0 ? rest : { ...rest, adders }
}

/** What lets programs create accounts on the site of this one. */
export const addingGrants = ({ grants, adders = [] }: Login): Grant[] => [
  ...grants.filter(({ canAdd }) => canAdd),
  ...adders,
]

/** The program of a grant, whose label is "<program> in <folder>". */
export const programOf = ({ label, folder }: Grant): string =>
  label.endsWith(` in ${folder}`) ? label.slice(0, -` in ${folder}`.length) : label

/** What says who typed a password goes with that password. */
export const withoutStaleTyped = (login: Login): Login => {
  const rest = { ...login }
  if (!passwordsIn(rest).some((one) => digestOf(one) === rest.typedByPerson)) {
    delete rest.typedByPerson
  }
  return rest
}

/** A site goes with its last account: nobody could see what it still claims. */
export const sitesWithAccounts = (sites: SiteInfo[], logins: Login[]): SiteInfo[] =>
  sites.filter((site) => logins.some((login) => login.origin === site.origin))

export const withoutSetAside = (login: Login): Login => {
  const rest = { ...login }
  delete rest.discarded
  return withoutStaleTyped(rest)
}

/** What the person takes out. It names things and holds none, so nothing can be added with it. */
export interface Removal {
  readonly kind: 'account' | 'permission' | 'set-aside'
  readonly id: string
}

/** Only what the row of the permission said goes: a grant from 1.1.0 holds two things. */
function withoutPermission(login: Login, id: string): Login {
  const grantee = (grant: Grant) => ({ name: programOf(grant), folder: grant.folder })
  const isSignIn = (grant: Grant): boolean =>
    permissionId(login.origin, 'sign-in', grantee(grant), login.id) === id
  const isCreate = (grant: Grant): boolean =>
    permissionId(login.origin, 'create', grantee(grant), null) === id
  if (!login.grants.some(isSignIn) && !addingGrants(login).some(isCreate)) return login
  const kept = login.grants.filter((grant) => !isSignIn(grant))
  const adders = [
    ...(login.adders ?? []),
    ...login.grants.filter((grant) => grant.canAdd && isSignIn(grant)),
  ]
  const edited = {
    ...login,
    grants: kept.map((grant) => (isCreate(grant) ? withoutAdding(grant) : grant)),
  }
  return withAdders(
    edited,
    adders.filter((grant) => !isCreate(grant)),
  )
}

/** The contents with that taken out, and nothing else changed. */
export function without(contents: Contents, { kind, id }: Removal): Contents {
  const { logins, sites, permissions } = contents
  if (kind === 'account') {
    const left = logins.filter((login) => login.id !== id)
    return {
      ...contents,
      logins: left,
      ...(sites && { sites: sitesWithAccounts(sites, left) }),
    }
  }
  if (kind === 'set-aside') {
    const cleared = logins.map((login) =>
      login.id === id && login.discarded ? withoutSetAside(login) : login,
    )
    const isSame = cleared.every((login, index) => login === logins[index])
    return isSame ? contents : { ...contents, logins: cleared }
  }
  return {
    ...contents,
    logins: logins.map((login) => withoutPermission(login, id)),
    ...(permissions && {
      permissions: permissions.filter(
        ({ origin, action }) => permissionId(origin, action, null, null) !== id,
      ),
    }),
  }
}

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signInStepOf } from '../src/shared/sign-in-pages.ts'

const TOKEN = 'Ab1'.repeat(8)
const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47'

const ADDRESSES = {
  none: [
    '/admin/auth/user/',
    '/r/oauth/',
    '/sst/auth',
    '/auth/dashboard',
    '/blog/login-design',
    '/list?page_token=' + TOKEN,
    '/password/reset/troubleshooting-guide',
  ],
  plain: ['/users/sign_in', '/auth', '/auth/callback', '/#/login', `/${TENANT}/login`],
  passing: [
    '/login.srf?wa=wsignin1.0&wreply=x',
    `/${TENANT}/oauth2/v2.0/authorize?client_id=x`,
    '/realms/acme/login-actions/authenticate?execution=x',
    `/auth/v1/verify?token=${TOKEN}`,
    `/confirm?token_hash=${TOKEN}`,
    `/edit?reset_password_token=${TOKEN}`,
    `/password/reset/${TOKEN}`,
    '/#/auth/callback?x=1',
  ],
}

void test('tells the steps of signing in from the pages that only sound like one', () => {
  for (const [step, addresses] of Object.entries(ADDRESSES))
    for (const address of addresses) {
      const { pathname, search, hash } = new URL(`https://app.test${address}`)
      assert.equal(signInStepOf(pathname, search.slice(1), hash.slice(1)), step, address)
    }
})

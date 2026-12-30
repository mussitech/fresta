import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAddress as resolve } from '../src/shared/address.ts'
import { askedBy } from '../src/shared/permissions.ts'
import {
  DEFAULT_SETTINGS,
  parseSettings,
  SEARCH_ENGINES,
  settingsSectionOf,
} from '../src/shared/settings.ts'

const resolveAddress = (input: string) => resolve(input, SEARCH_ENGINES.duckduckgo.url)

test('opens hosts over https and local servers over http', () => {
  assert.equal(resolveAddress('github.com'), 'https://github.com/')
  assert.equal(resolveAddress('localhost:3000/a'), 'http://localhost:3000/a')
})

test('never turns typed text into a script or a local file', () => {
  for (const input of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x']) {
    assert.match(resolveAddress(input), /^https:\/\/duckduckgo\.com\/\?q=/)
  }
})

test('searches for anything that is not an address', () => {
  assert.equal(
    resolveAddress('como fazer pão'),
    'https://duckduckgo.com/?q=como%20fazer%20p%C3%A3o',
  )
})

test('sites cannot interrupt with routine permissions, nor get unknown ones', () => {
  assert.equal(askedBy('storage-access'), 'allow')
  assert.equal(askedBy('usb'), 'block')
  assert.equal(askedBy('toString'), 'block')
  assert.deepEqual(askedBy('geolocation'), ['geolocation'])
})

test('the microphone alone never brings the camera', () => {
  assert.deepEqual(askedBy('media', ['audio']), ['microphone'])
  assert.deepEqual(askedBy('media', ['audio', 'video']), ['camera', 'microphone'])
  assert.deepEqual(askedBy('media', ['unknown']), ['camera', 'microphone'])
})

test('damaged settings fall back to the defaults', () => {
  assert.deepEqual(parseSettings({ searchEngine: 'toString', homePage: 1 }), DEFAULT_SETTINGS)
})

test('the settings have addresses of their own', () => {
  assert.equal(settingsSectionOf('fresta://settings'), 'accounts')
  assert.equal(settingsSectionOf(' Fresta://Settings/privacy'), 'privacy')
  assert.equal(settingsSectionOf('fresta://settings/unknown'), 'accounts')
  assert.equal(settingsSectionOf('fresta://settingsx'), null)
  assert.equal(settingsSectionOf('https://fresta.test/settings'), null)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SETTINGS_SECTIONS,
  settingsAddress,
  settingsSectionOf,
  visibleSettingsSections,
} from '../src/shared/settings-screens.ts'

void test('every address of the settings leads to its screen', () => {
  const old = {
    'fresta://settings': 'accounts',
    'fresta://settings/agents': 'agents/accounts',
    'fresta://settings/accounts': 'accounts',
    'fresta://settings/browsing': 'browser/appearance',
    'fresta://settings/privacy': 'privacy/ad-blocking',
    'fresta://settings/downloads': 'library/downloads',
    'fresta://settings/history': 'library/history',
    'fresta://settings/bookmarks': 'library/bookmarks',
    'fresta://settings/profiles': 'profiles',
    'fresta://settings/extensions': 'browser/extensions',
    'fresta://settings/about': 'about',
    'fresta://history': 'library/history',
    'fresta://bookmarks': 'library/bookmarks',
    'fresta://downloads': 'library/downloads',
    'fresta://profiles': 'profiles',
    'fresta://extensions': 'browser/extensions',
  }
  for (const [address, section] of Object.entries(old)) {
    assert.equal(settingsSectionOf(address, true), section, address)
  }
  for (const section of SETTINGS_SECTIONS) {
    assert.equal(settingsSectionOf(settingsAddress(section), true), section)
  }
  assert.equal(settingsSectionOf('fresta://settings/constructor'), 'accounts')
  assert.equal(settingsSectionOf(' Fresta://Settings/privacy', true), 'privacy/ad-blocking')
  assert.equal(settingsSectionOf('fresta://settingsx'), null)
  assert.equal(settingsSectionOf('https://fresta.test/settings'), null)
  assert.equal(visibleSettingsSections(false).includes('browser/extensions'), false)
  assert.equal(settingsSectionOf('fresta://settings/browser/extensions', false), 'accounts')
  assert.equal(settingsSectionOf('fresta://extensions', false), 'accounts')
})

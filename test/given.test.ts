import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GivenPasswords } from '../src/main/agents/given.ts'

const PASSWORD = `Tr0ub4 & "dór'\\/(!)~+x`

void test('a password given to a page never comes back to the agent, however it is written', () => {
  const given = new GivenPasswords()
  given.add(PASSWORD, ['https://shop.test'])
  const written = [
    PASSWORD,
    encodeURIComponent(PASSWORD),
    encodeURIComponent(PASSWORD).toLowerCase().replace('tr0', 'Tr0'),
    encodeURIComponent(encodeURIComponent(PASSWORD)),
    new URLSearchParams({ p: PASSWORD }).toString(),
    new URL(`https://shop.test/?p=${PASSWORD}`).href,
    JSON.stringify({ p: PASSWORD }),
    PASSWORD.replace('&', '&amp;').replace('"', '&quot;'),
  ]
  for (const text of written) {
    const shown = given.hide(`before ${text} after`)
    assert.match(shown, /^before .*\[hidden password\].* after$/)
    assert.doesNotMatch(shown, /Tr0ub4/)
  }
  assert.equal(given.hide('nothing here'), 'nothing here')
  assert.deepEqual(given.of('https://other.test'), [])
})

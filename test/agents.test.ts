import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseKey } from '../src/main/agents/keys.ts'
import { nameAgent } from '../src/shared/agents.ts'

void test('agents get a short name, and a number when it is taken', () => {
  assert.equal(nameAgent('claude-code', []), 'Claude')
  assert.equal(nameAgent('claude-code', ['Claude', 'Claude 2']), 'Claude 3')
  assert.equal(nameAgent('codex-mcp-client', ['Claude']), 'Codex')
  assert.equal(nameAgent('my<b>tool', []), 'mybtool')
  assert.equal(nameAgent('', []), 'Agent')
})

void test('keys are read with their modifiers', () => {
  assert.equal(parseKey('Enter')?.text, '\r')
  assert.equal(parseKey('é')?.text, 'é')
  assert.equal(parseKey('+')?.key, '+')
  assert.deepEqual(parseKey('Meta+a')?.commands, ['selectAll'])
  assert.equal(parseKey('Control+K')?.text, undefined)
  assert.equal(parseKey('Hyper+K'), null)
  assert.equal(parseKey('Entr'), null)
})

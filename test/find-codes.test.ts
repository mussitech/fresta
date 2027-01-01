import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCodes } from '../src/shared/find-codes.ts'

/** One message for each rule of the finder: what is listed, and what is filled at once. */
const messages: [what: string, message: string, codes: string[], sure?: string][] = [
  ['the only code', 'Your verification code is:\n\n483920\n\nExpires soon.', ['483920'], '483920'],
  ['split by a space', 'Seu código de acesso é 123 456.', ['123456'], '123456'],
  ['split by a Unicode dash', 'Introduce este código: 918\u2013273', ['918273'], '918273'],
  ['digits of another script', 'Your code: \u0664\u0668\u0663\u0669', ['4839'], '4839'],
  ['unseen characters inside', 'Your code is HJ\u00adJH-AS\u200b9O', ['HJJHAS9O'], 'HJJHAS9O'],
  ['a number glued to letters', 'Your code is 4821-ABCD', ['4821ABCD'], '4821ABCD'],
  ['a word glued to a number', 'Your code is 482913-it', ['482913'], '482913'],
  ['no word for code', 'Votre numéro : 483920', ['483920']],
  ['no spaces around it', 'コードは483920です', ['483920']],
  ['another label', 'Customer code: 88231\nUse 483920 to sign in.', ['88231', '483920']],
  ['two halves and a number', 'Your code is 1234 5678.\nAccount: 88231', ['12345678', '88231']],
  ['a code in bold', 'Your code is **483920**.\nAccount: 771204', ['483920', '771204']],
  ['a year is listed', 'Your PIN\n2041\nCard 4821', ['2041', '4821']],
  [
    'parts of longer numbers, a link and a UUID',
    'Code: 7051. 12/03/2027, +1 800 555 0199, https://a.example/998877 123e4567-e89b-12d3-a456-426614174000',
    ['7051'],
    '7051',
  ],
]

for (const [what, message, codes, sure] of messages) {
  void test(`codes of a message: ${what}`, () => {
    const found = findCodes(message)
    assert.deepEqual(
      found.listed.map(({ code }) => code),
      codes,
    )
    assert.equal(found.sure, sure)
  })
}

void test('a field of digits takes a code without its letter, one of text the whole', () => {
  const message = 'G-123456 is your code'
  assert.equal(findCodes(message).sure, 'G123456')
  assert.equal(findCodes(message, (code) => /^\d+$/.test(code)).sure, '123456')
})

void test('no code is in the words around one, however it is written again', () => {
  const message =
    'Code K7QX2M or k 7 q x 2 m, QWKZP (q-w-k-z-p), 483920, 4 8 3 9 2 0, 48.39.20 and \u0664\u0668\u0663\u0669\u0662\u0660'
  const shown = findCodes(message).listed.map(({ around }) => around)
  assert.doesNotMatch(shown.join('\n').replace(/\[\d+\]/g, ''), /\d|k.?7.?q|q.?x|q.?w.?k/i)
})

void test('a text with no end of codes is read at once', () => {
  for (const text of ['pin 1234 ', 'AB12-', 'A1 ', 'a-', 'QWKZP ', 'code 12 34 ']) {
    const started = performance.now()
    findCodes(text.repeat(Math.ceil(50_000 / text.length)))
    findCodes(`${text.repeat(50_000 / text.length)}é`)
    assert.ok(performance.now() - started < 2000, text)
  }
})

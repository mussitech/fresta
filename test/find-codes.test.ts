import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCodes } from '../src/shared/find-codes.ts'

/** One message for each rule of the finder: what is listed. */
const messages: [what: string, message: string, codes: string[]][] = [
  ['the only code', 'Your verification code is:\n\n483920\n\nExpires soon.', ['483920']],
  ['split by a space', 'Seu código de acesso é 123 456.', ['123456']],
  ['split by a Unicode dash', 'Introduce este código: 918\u2013273', ['918273']],
  ['digits of another script', 'Your code: \u0664\u0668\u0663\u0669', ['4839']],
  ['unseen characters inside', 'Your code is HJ\u00adJH-AS\u200b9O', ['AS9O', 'HJJHAS9O', 'HJJH']],
  ['other scripts around it', 'コードは483920です', ['483920']],
  ['a number beside, after a full width comma', '483920，5分钟内', ['483920']],
  ['a number beside, after a space', 'Code 483920 10 min, 1) 7051', ['483920', '7051']],
  [
    'one character in each cell',
    '4\n8\n3\n9\n2\n0\nExpires',
    ['483920', '48392', '4839', '83920', '8392', '3920'],
  ],
  ['groups of two', 'Code 48 39 20', ['483920', '4839', '3920']],
  [
    'capitals only in parts, with a word on both sides',
    'A Q W K Z P A B',
    ['AQWKZPAB', 'AQWKZPA', 'AQWKZP', 'QWKZPAB', 'QWKZPA', 'QWKZP', 'WKZPAB', 'WKZPA', 'WKZP'],
  ],
  ['a half in small letters', 'Code ab12c-defgh', ['ab12c', 'ab12cdefgh']],
  ['marked as slanted', '_483920_', ['483920']],
  ['halves, one of letters alone', 'Code X7K QRT', ['X7KQRT']],
  ['a letter before a number', 'G-123456 is your code', ['123456', 'G123456']],
  [
    'what may be part of a longer number',
    '12/03/2027, +1 800 555 0199',
    ['2027', '0199', '800555'],
  ],
  [
    'an address, links with and without a scheme, and a UUID are none',
    'a1234@site.example HTTPS://A.EXAMPLE/998877 BANK.EXAMPLE/r/AB12CD34 123e4567-e89b-12d3-a456-426614174000',
    [],
  ],
]

for (const [what, message, codes] of messages) {
  void test(`codes of a message: ${what}`, () => {
    assert.deepEqual(
      findCodes(message).listed.map(({ code }) => code),
      codes,
    )
  })
}

void test('the field says which codes are listed, and the rest is hidden', () => {
  const message = 'Order 123456789, ref AB12CD34: code 483920 [1]'
  const [only, ...rest] = findCodes(message, (code) => /^\d{6}$/.test(code)).listed
  assert.deepEqual(rest, [])
  assert.equal(only?.around, 'Order [-], ref [-]: code [1] (•)')
})

void test('no code is in the words around one, however it is written again', () => {
  const message =
    'Code K7QX2M or k 7 q x 2 m, QWKZP (q-w-k-z-p), 483920, 4 8 3 9 2 0, 48.39.20 and \u0664\u0668\u0663\u0669\u0662\u0660'
  const shown = findCodes(message).listed.map(({ around }) => around)
  assert.doesNotMatch(shown.join('\n').replace(/\[(\d+|-)\]/g, ''), /\d|k.?7.?q|q.?x|q.?w.?k/i)
})

void test('capitals no reading takes are hidden where the field takes letters, and only there', () => {
  // Parts of two sizes, parts with marks between them, and a word too long to be listed.
  const message = 'YOUR OTP, REF NO: QWK ZP, QWK - ZPT, QWKZPTRSB: 483920'
  const aroundCode = (takesLetters: boolean): string =>
    findCodes(message, (code) => /^\d{6}$/.test(code), takesLetters).listed[0]?.around ?? ''
  assert.doesNotMatch(aroundCode(true), /QW|ZP/)
  assert.equal(aroundCode(false), 'YOUR OTP, REF NO: QWK ZP, QWK - ZPT, QWKZPTRSB: [1]')
  // With a digit it is a code of its own, which a field for digits takes no part of.
  const [only] = findCodes('HJJH-AS9O: 483920', (code) => /^\d{6}$/.test(code), false).listed
  assert.equal(only?.around, '[-]: [1]')
})

void test('a list that leaves codes out says how many there are, and a cut text that it was', () => {
  const many = findCodes(Array.from({ length: 45 }, (_, at) => `${5000 + at}.`).join(' '))
  assert.deepEqual([many.listed.length, many.count, many.cut], [40, 45, false])
  assert.equal(findCodes(`${'a '.repeat(25_000)}483920`).cut, true)
})

void test('a text with no end of codes is read at once', () => {
  const units = ['pin 1234 ', 'AB12-', 'A1 ', 'a-', 'a.', 'a@', '4 ', '4\n', '48 ', 'code 12 34 ']
  for (const text of units) {
    const started = performance.now()
    findCodes(text.repeat(Math.ceil(50_000 / text.length)))
    findCodes(`${text.repeat(50_000 / text.length)}é`)
    assert.ok(performance.now() - started < 2000, text)
  }
})

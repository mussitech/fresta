import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCodes } from '../src/shared/find-codes.ts'

/** One message for each rule of the finder. */
const messages: [what: string, message: string, codes: string[], near?: string][] = [
  [
    'the next line',
    'Your verification code is:\n\n483920\n\nIt expires in 10 minutes.',
    ['483920'],
  ],
  ['the code before its word', 'G-583014 is your Google verification code.', ['583014']],
  ['Portuguese, split by a space', 'Seu código de acesso é 123 456. Não compartilhe.', ['123456']],
  ['Spanish, split by a dash', 'Introduce este código para continuar: 918-273', ['918273']],
  ['letters and digits', 'Use the code K7QX2M to sign in.', ['K7QX2M']],
  ['capitals alone after the word', 'Your code is:\nQWKZP', ['QWKZP']],
  ['capitals in a sentence', 'Your code is READY for you', []],
  [
    'with a phone, a date, a price and a link',
    'Code: 7051. Sent on 12/03/2027 about your R$ 1500 plan. Help: (11) 98765-4321 or +1 800 555 0199, https://example.com/c/998877',
    ['7051'],
  ],
  ['two codes', 'Old code: 111222\nNew code: 333444', ['111222', '333444']],
  ['the same code twice', 'Your code 555123. Type the code 555 123.', ['555123']],
  ['a longer code cut by a dash', 'Code AB12-CD34', []],
  ['no word for code', 'Your order 483920 has shipped.', []],
  ['numbers of another kind', 'Zip code 90210. Pedido nº 445566. Código postal 01310100.', []],
  ['a year as the code', 'Your code is 2041', ['2041']],
  ['a year elsewhere', 'Code of conduct 2027', []],
  ['sent to the phone', 'Code sent. On your phone: 483920', ['483920']],
  ['a phone number', 'For the code, phone number 483920', []],
  [
    'an address in the footer',
    'Your code is 483920\nAcme, 1 Main St, San Francisco, CA 94103',
    ['483920'],
  ],
  ['words that lead to their code', 'Old code: 111222 New code: 483920', ['483920'], 'New code'],
  ['old line first', 'Old code: 111222\nNew code: 483920', ['483920'], 'New code'],
  ['old line last', 'New code: 483920\nOld code: 111222', ['483920'], 'New code'],
  ['the code before the words', '483920 is your code', ['483920'], 'is your code'],
  [
    'two codes on the line of the words',
    '483920 is your code, not 111222',
    ['483920', '111222'],
    'your code',
  ],
  [
    'a code on the line and one led to below',
    '111222 was your code. New code:\n483920',
    ['111222', '483920'],
    'New code',
  ],
  ['under words that say it', 'Your code is\n\n483920', ['483920'], 'Your code is'],
  ['a table', 'Old code\n111222\nNew code:\n483920', ['483920'], 'New code'],
  ['under the words', 'Old code: 111222\nNew code\n483920', ['483920'], 'New code'],
  ['above the words', '483920\nType it to go on', ['483920'], 'Type it'],
  ['alone above and below', '483920\nNew code\n111222\nOld code', ['483920', '111222'], 'New code'],
  ['a row of two columns', 'Old New\n111222 483920', [], 'New'],
  ['under another label', 'Old code\n111222\nNew code\nis on the way', [], 'New code'],
  ['the next line names another', 'New code\nOld code: 111222', [], 'New code'],
  ['words that are not there', 'Your code is 483920', [], 'Your PIN is'],
  ['a run with no end', `${'a@'.repeat(500_000)} code 483920`, []],
]

for (const [what, message, codes, near] of messages) {
  void test(`codes of a message: ${what}`, () => {
    assert.deepEqual(findCodes(message, { near }), codes)
  })
}

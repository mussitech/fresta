import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCodes } from '../src/shared/find-codes.ts'

const messages: [what: string, message: string, codes: string[], near?: string][] = [
  ['English', 'Your verification code is:\n\n483920\n\nIt expires in 10 minutes.', ['483920']],
  ['the code before its word', 'G-583014 is your Google verification code.', ['583014']],
  ['Portuguese, split by a space', 'Seu código de acesso é 123 456. Não compartilhe.', ['123456']],
  ['Spanish, split by a dash', 'Introduce este código para continuar: 918-273', ['918273']],
  ['letters and digits', 'Use the code K7QX2M to sign in.', ['K7QX2M']],
  [
    'with a phone, a date, a price and a link',
    'Code: 7051. Sent on 12/03/2027 about your R$ 1500 plan. Help: (11) 98765-4321 or +1 800 555 0199, https://example.com/c/998877',
    ['7051'],
  ],
  ['two codes', 'Old code: 111222\nNew code: 333444', ['111222', '333444']],
  ['the same code twice', 'Your code 555123. Type the code 555 123.', ['555123']],
  [
    'a longer code cut by a dash, and a phone',
    'Code AB12-CD34. O código foi ao telefone 99887766.',
    [],
  ],
  ['no word for code', 'Your order 483920 has shipped.', []],
  ['numbers of another kind', 'Zip code 90210. Pedido nº 445566. Código postal 01310100.', []],
  ['a token', 'Seu token: 448 201', ['448201']],
  ['a one-time password', 'Your one-time password is 70514', ['70514']],
  ['a senha de uso único', 'Sua senha de uso único: 662210', ['662210']],
  ['a clave of one use', 'Tu contraseña de un solo uso es 551902', ['551902']],
  ['two groups with a dash', 'Your code is ABC-1D2', ['ABC1D2']],
  ['digits and then capitals', 'Your code: 1234AB', ['1234AB']],
  ['capitals alone after the word', 'Your code is:\nQWKZP', ['QWKZP']],
  ['capitals in a sentence', 'Your code is READY for you', []],
  ['a year as the code', 'Your code is 2041', ['2041']],
  ['a year elsewhere', 'Code of conduct 2027', []],
  ['sent to the phone', 'Code sent. On your phone: 483920', ['483920']],
  ['a phone number', 'For the code, phone number 483920', []],
  [
    'an address in the footer',
    'Your code is 483920\nAcme, 1 Main St, San Francisco, CA 94103',
    ['483920'],
  ],
  [
    'the closest to the words given',
    'Order 2231 ref 99120.\nType this to go on: 483920\nRoom 7781',
    ['483920'],
    'type this to go on',
  ],
  ['words that are not there', 'Your code is 483920', [], 'Your PIN is'],
  ['a run with no end', `${'a@'.repeat(500_000)} code 483920`, []],
]

for (const [what, message, codes, near] of messages) {
  void test(`codes of a message: ${what}`, () => {
    assert.deepEqual(findCodes(message, { near }), codes)
  })
}

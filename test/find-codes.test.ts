import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCodes } from '../src/shared/find-codes.ts'

const messages: [what: string, message: string, codes: string[]][] = [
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
]

for (const [what, message, codes] of messages) {
  void test(`codes of a message: ${what}`, () => {
    assert.deepEqual(findCodes(message), codes)
  })
}

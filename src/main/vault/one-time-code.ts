import { createHmac } from 'node:crypto'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const HASHES = ['SHA1', 'SHA256', 'SHA512']

export interface CodeKey {
  secret: string
  digits: number
  period: number
  hash: string
}

/** Generates TOTP codes at a given timestamp without exposing the underlying secret. */
export interface CodeGenerator {
  readonly period: number
  at: (time: number) => string
}

function decode(secret: string): Buffer {
  let bits = ''
  for (const letter of secret) bits += ALPHABET.indexOf(letter).toString(2).padStart(5, '0')
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
}

/** Reads the key a site shows when 2FA is set up. Null when it is not one. */
export function parseCodeKey(input: string): CodeKey | null {
  const text = input.trim()
  const isUrl = /^otpauth:\/\/totp\//i.test(text) && URL.canParse(text)
  const params = isUrl ? new URL(text).searchParams : new URLSearchParams({ secret: text })
  const secret = (params.get('secret') ?? '').replace(/[\s=-]/g, '').toUpperCase()
  const digits = Number(params.get('digits') ?? 6)
  const period = Number(params.get('period') ?? 30)
  const hash = (params.get('algorithm') ?? 'SHA1').toUpperCase()
  const valid =
    /^[A-Z2-7]{16,}$/.test(secret) &&
    [6, 7, 8].includes(digits) &&
    Number.isInteger(period) &&
    period > 0 &&
    HASHES.includes(hash)
  return valid ? { secret, digits, period, hash } : null
}

/** The code an authenticator app would show at that moment (RFC 6238). */
export function codeAt({ secret, digits, period, hash }: CodeKey, time: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 1000 / period)))
  const digest = createHmac(hash, decode(secret)).update(counter).digest()
  const offset = (digest.at(-1) ?? 0) & 15
  const number = digest.readUInt32BE(offset) & 0x7fffffff
  return String(number % 10 ** digits).padStart(digits, '0')
}

/** Milliseconds remaining before the current TOTP window rolls over. */
export function msUntilNextCode(period: number, time: number): number {
  const periodMs = period * 1000
  return periodMs - (((time % periodMs) + periodMs) % periodMs)
}

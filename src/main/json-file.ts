import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { codeOf } from './error-code.ts'

/** What Windows answers while something else, such as an antivirus, holds a file for a moment. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])
/** The waits before each new try, in milliseconds: 310 in all. */
const WAITS = [10, 20, 40, 80, 160]

/**
 * `renameSync` that tries again when the file is held. It blocks meanwhile, as callers also save
 * while the app quits. The last failure is thrown, and the file at `to` stays as it was.
 */
export function renameWhenFree(from: string, to: string): void {
  for (const wait of WAITS) {
    try {
      renameSync(from, to)
      return
    } catch (error: unknown) {
      if (!HELD.has(codeOf(error))) throw error
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
  }
  renameSync(from, to)
}

/** What is in the file; undefined when there is none. Throws when it cannot be read or parsed. */
export function readJsonIfThere(path: string): unknown {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error: unknown) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
  return JSON.parse(text)
}

/** What is in the file; null on the first run, or when it is damaged. */
export function readJson(path: string): unknown {
  try {
    return readJsonIfThere(path) ?? null
  } catch {
    return null
  }
}

/** Replaces the file in one go, readable only by the person. */
export function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 })
  renameWhenFree(`${path}.tmp`, path)
}

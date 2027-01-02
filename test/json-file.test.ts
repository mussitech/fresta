import assert from 'node:assert/strict'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readJson, writeJson } from '../src/main/json-file.ts'

void test('a file held for a moment is still saved', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-json-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'file.json')
  writeJson(path, 'old')
  const rename = fs.renameSync
  let held = 2
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (held-- > 0) throw Object.assign(new Error('held'), { code: 'EPERM' })
    rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  writeJson(path, 'new')
  assert.equal(held, -1, 'two renames failed, and the third went through')
  assert.equal(readJson(path), 'new')
})

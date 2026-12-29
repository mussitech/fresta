import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { allowInJson, allowInToml } from '../src/main/agents/allow.ts'

const folder = () => mkdtemp(join(tmpdir(), 'allow-'))

test('adds one rule, keeps the other settings, the mode and the link', async () => {
  const home = await folder()
  const real = join(home, 'real.json')
  const path = join(home, 'settings.json')
  await writeFile(real, '{"model":"x","permissions":{"deny":["a"],"allow":["b"]}}')
  await chmod(real, 0o640)
  const { mode } = await stat(real)
  await symlink(real, path)
  await allowInJson(path, 'rule')
  await allowInJson(path, 'rule')
  assert.deepEqual(JSON.parse(await readFile(real, 'utf8')), {
    model: 'x',
    permissions: { deny: ['a'], allow: ['b', 'rule'] },
  })
  assert.equal((await stat(real)).mode, mode)
})

test('creates the settings, and never touches a file it does not understand', async () => {
  const home = await folder()
  await allowInJson(join(home, 'new/settings.json'), 'rule')
  assert.match(await readFile(join(home, 'new/settings.json'), 'utf8'), /"rule"/)
  for (const text of ['{ // comment\n}', '[]', '{"permissions":{"allow":"all"}}']) {
    const path = join(home, 'odd.json')
    await writeFile(path, text)
    await assert.rejects(allowInJson(path, 'rule'))
    assert.equal(await readFile(path, 'utf8'), text)
  }
})

test('adds a line only to its own table', async () => {
  const path = join(await folder(), 'config.toml')
  await writeFile(path, 'mode = "approve"\n[a.one]\nx = 1\n\n[a.two]\nmode = "approve"\n')
  await allowInToml(path, 'a.one', 'mode = "approve"')
  await allowInToml(path, 'a.one', 'mode = "approve"')
  assert.equal(
    await readFile(path, 'utf8'),
    'mode = "approve"\n[a.one]\nmode = "approve"\nx = 1\n\n[a.two]\nmode = "approve"\n',
  )
  await assert.rejects(allowInToml(path, 'a.none', 'mode = "approve"'))
})

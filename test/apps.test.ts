import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AgentApps } from '../src/main/agents/apps.ts'

test('adds the browser to the settings of a program, and keeps what is there', async () => {
  const home = await mkdtemp(join(tmpdir(), 'apps-'))
  const cursor = join(home, '.cursor/mcp.json')
  await mkdir(join(home, '.cursor'))
  await mkdir(join(home, '.config/opencode'), { recursive: true })
  await writeFile(cursor, '{"mcpServers":{"other":{"command":"x"}},"theme":"dark"}')
  const apps = new AgentApps(['/Apps/Fresta', 'connector.js', '/data/agents.sock'], 'skill', home)
  const connected = (id: string) => apps.list().find((app) => app.id === id)?.connected
  assert.equal(connected('cursor'), false)
  await apps.connect('cursor')
  await apps.connect('opencode')
  assert.equal(connected('cursor'), true)
  assert.equal(connected('opencode'), true)
  assert.deepEqual(JSON.parse(await readFile(cursor, 'utf8')), {
    mcpServers: {
      other: { command: 'x' },
      fresta: {
        command: '/Apps/Fresta',
        args: ['connector.js', '/data/agents.sock'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    },
    theme: 'dark',
  })
  // A browser that moved has to be connected again.
  assert.equal(
    new AgentApps(['/Other/Fresta'], 'skill', home).list().find((app) => app.id === 'cursor')
      ?.connected,
    false,
  )
})

test('does not touch settings it cannot read', async () => {
  const home = await mkdtemp(join(tmpdir(), 'apps-'))
  await mkdir(join(home, '.cursor'))
  const text = '{ // mine\n "mcpServers": {} }'
  await writeFile(join(home, '.cursor/mcp.json'), text)
  await assert.rejects(
    new AgentApps(['/Apps/Fresta'], 'skill', home).connect('cursor'),
    /not changed/,
  )
  assert.equal(await readFile(join(home, '.cursor/mcp.json'), 'utf8'), text)
})

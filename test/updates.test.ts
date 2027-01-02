import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'

const app = Object.assign(new EventEmitter(), {
  // As the real one: the app ends later, or not at all if a page refuses.
  quit: () => undefined,
  getPath: () => '/home/owner',
})

class AppImageUpdater {
  readonly kind = 'AppImage'
}
class DebUpdater extends EventEmitter {
  isUpdaterActive = () => false
  install = () => true
}

Object.assign(globalThis, {
  __updates: { app, AppImageUpdater, DebUpdater, autoUpdater: new DebUpdater() },
})
const fake = (names: string[]): string =>
  `data:text/javascript,export const { ${names.join()} } = globalThis.__updates`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { url: fake(['app']), shortCircuit: true }
    if (specifier === 'electron-updater') {
      const url = fake(['AppImageUpdater', 'DebUpdater', 'autoUpdater'])
      return { url, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
Object.assign(process, { resourcesPath: '/opt/Fresta/resources' })
const { Updates } = await import('../src/main/updates.ts')

void test('a .deb restarts only into a version that dpkg says is installed', (t) => {
  let installed = 'installed 1.1.1'
  t.mock.method(childProcess, 'execFileSync', () => installed)
  const spawn = t.mock.method(childProcess, 'spawn', () => ({ unref: () => undefined }))
  syncBuiltinESMExports()
  const argv = process.argv
  t.after(() => {
    process.argv = argv
  })
  process.argv = ['/opt/Fresta/fresta', '--user-data-dir=/tmp/a "b"', 'https://example.com/']

  // A refused password: the library still says yes.
  const refused = new Updates(() => undefined)
  refused.state = { step: 'ready', version: '1.1.2', isAnnounced: true }
  refused.install()
  assert.equal(refused.state.step, 'by-hand')
  assert.equal(spawn.mock.callCount(), 0)

  installed = 'installed 1.1.2'
  const updates = new Updates(() => undefined)
  updates.state = { step: 'ready', version: '1.1.2', isAnnounced: true }
  updates.install()
  assert.equal(spawn.mock.callCount(), 0)
  app.emit('quit')
  assert.equal(spawn.mock.callCount(), 1)
  const [command, args] = spawn.mock.calls[0]?.arguments ?? []
  assert.equal(command, '/bin/bash')
  assert.ok(Array.isArray(args))
  // After the constant script: its name, the process to wait for, and what to start.
  assert.deepEqual(args.slice(3), [
    'restart',
    String(process.pid),
    process.execPath,
    '--user-data-dir=/tmp/a "b"',
  ])
})

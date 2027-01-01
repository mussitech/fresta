// The install scripts run on people's computers. The network, the process list and the Windows
// installer are replaced here; the checks of the scripts are the real ones.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const script = readFileSync('install.sh', 'utf8')
const LAST_CALL = '\nmain\n'

function sumLine(content: string, name: string): string {
  return `${createHash('sha256').update(content).digest('hex')}  ${name}\n`
}

/** Ways SHA256SUMS.txt can be wrong for the one file that is installed. */
function badSums(name: string): Record<string, string> {
  const good = sumLine('new', name)
  return {
    wrong: sumLine('other', name),
    missing: sumLine('new', `x${name}`),
    duplicated: good + good,
    'second bad line': `${good}junk  ${name}\n`,
    'short hash': good.slice(1),
  }
}

const HOSTILE = ['1.1.0; touch pwned', '$(id)', '../../x', '1.1.0\n2.2.2', 'latest', '1.1', '1..0']

function sandbox(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'fresta-install-'))
  context.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const folders = { fixtures: 'fixtures', temp: 'temp', home: 'home', bin: 'bin', dir: 'app dir' }
  for (const folder of Object.values(folders)) mkdirSync(join(root, folder))
  const at = (name: keyof typeof folders, ...rest: string[]) => join(root, folders[name], ...rest)
  const env = { FIXTURES: at('fixtures'), CALLS: join(root, 'calls') }
  const calls = () => (existsSync(env.CALLS) ? readFileSync(env.CALLS, 'utf8') : '')
  return { root, at, env, calls }
}

type Sandbox = ReturnType<typeof sandbox>

// Replaces, after the functions of the script and before it runs, what reaches outside.
const REPLACEMENTS = `
fetch() {
  echo "$1" >>"$CALLS"
  cp "$FIXTURES/\${1##*/}" "$2"
  [ "\${FAULT:-}" != download ] || kill -TERM $$
}
latest_url() { echo "$repo/releases/tag/v9.9.9"; }
id() { echo 1000; }
uname() { if [ "$1" = -s ]; then echo "$FAKE_OS"; else echo x86_64; fi; }
mv() {
  if [ "$1" = "\${app:-}" ]; then
    case \${FAULT:-} in
      move) return 1 ;;
      signal) kill -TERM $$ ;;
    esac
  fi
  command mv "$@"
}
`

function install(box: Sandbox, os: 'Darwin' | 'Linux', env: Record<string, string> = {}) {
  assert.ok(script.endsWith(LAST_CALL))
  const harness = join(box.root, 'harness.sh')
  writeFileSync(harness, `${script.slice(0, -LAST_CALL.length)}${REPLACEMENTS}main\n`)
  writeFileSync(box.at('bin', 'ps'), '#!/bin/sh\nprintf \'%s\\n\' "${FAKE_PS:-}"\n')
  chmodSync(box.at('bin', 'ps'), 0o755)
  const run = spawnSync('sh', [harness], {
    encoding: 'utf8',
    env: {
      ...box.env,
      PATH: `${box.at('bin')}:${process.env.PATH ?? ''}`,
      HOME: box.at('home'),
      TMPDIR: box.at('temp'),
      FAKE_OS: os,
      FRESTA_INSTALL_DIR: box.at('dir'),
      ...env,
    },
  })
  assert.deepEqual(readdirSync(box.at('temp')), [], 'the temporary folder is gone')
  return { status: run.status, output: run.stdout + run.stderr }
}

function release(box: Sandbox, name: string, content: string, sums = sumLine(content, name)) {
  writeFileSync(box.at('fixtures', name), content)
  writeFileSync(box.at('fixtures', 'SHA256SUMS.txt'), sums)
}

void test('Linux: only a download that matches its one checksum line is installed', (context) => {
  if (windows) return
  const box = sandbox(context)
  const name = 'Fresta-linux-x86_64.AppImage'
  const target = box.at('dir', 'Fresta.AppImage')
  writeFileSync(target, 'old')
  const appimage = { FRESTA_PACKAGE: 'appimage' }

  for (const [why, sums] of Object.entries(badSums(name))) {
    release(box, name, 'new', sums)
    assert.equal(install(box, 'Linux', appimage).status, 1, why)
    assert.equal(readFileSync(target, 'utf8'), 'old', why)
    assert.deepEqual(readdirSync(box.at('dir')), ['Fresta.AppImage'], why)
  }

  release(box, name, 'new')
  assert.equal(install(box, 'Linux', { ...appimage, FAKE_PS: '/opt/Fresta/fresta' }).status, 1)
  assert.equal(install(box, 'Linux', { ...appimage, FAULT: 'download' }).status, 143)
  assert.equal(readFileSync(target, 'utf8'), 'old')

  const done = install(box, 'Linux', appimage)
  assert.equal(done.status, 0, done.output)
  assert.equal(readFileSync(target, 'utf8'), 'new')
  assert.deepEqual(readdirSync(box.at('dir')), ['Fresta.AppImage'])

  release(box, 'Fresta-linux-amd64.deb', 'new')
  const deb = install(box, 'Linux', { FRESTA_PACKAGE: 'deb' })
  assert.equal(deb.status, 2, deb.output)
  assert.match(deb.output, /NOT installed yet[\s\S]*sudo apt install/)
  assert.equal(readFileSync(box.at('dir', 'Fresta-linux-amd64.deb'), 'utf8'), 'new')
})

void test('a version that is not three numbers downloads nothing', (context) => {
  if (windows) return
  const box = sandbox(context)
  for (const version of HOSTILE) {
    assert.equal(install(box, 'Linux', { FRESTA_VERSION: version }).status, 1, version)
  }
  assert.equal(box.calls(), '')
})

void test('a script cut short runs nothing', (context) => {
  if (windows) return
  const box = sandbox(context)
  writeFileSync(box.at('bin', 'curl'), '#!/bin/sh\necho curl >>"$CALLS"\n')
  chmodSync(box.at('bin', 'curl'), 0o755)
  const lines = script.split('\n').slice(0, -2)
  const cuts = lines.map((_, count) => lines.slice(0, count + 1).join('\n'))
  for (const cut of [...cuts, `${lines.join('\n')}\nmai`]) {
    spawnSync('sh', {
      input: cut,
      env: {
        ...box.env,
        PATH: `${box.at('bin')}:${process.env.PATH ?? ''}`,
        HOME: box.at('home'),
        TMPDIR: box.at('temp'),
        FRESTA_INSTALL_DIR: box.at('dir'),
      },
    })
  }
  assert.equal(box.calls(), '')
  assert.deepEqual(readdirSync(box.at('dir')), [])
  assert.deepEqual(readdirSync(box.at('temp')), [])
})

/** A zip of a Fresta.app that holds only what the script looks at. */
function macRelease(box: Sandbox, version: string, sums?: (name: string) => string) {
  const app = join(box.root, 'build', 'Fresta.app')
  rmSync(app, { recursive: true, force: true })
  fakeApp(app, version, 'tech.mussi.fresta')
  const names = ['Fresta-mac-arm64.zip', 'Fresta-mac-x64.zip']
  const lines = names.map((name) => {
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, box.at('fixtures', name)])
    const content = readFileSync(box.at('fixtures', name))
    return sums?.(name) ?? `${createHash('sha256').update(content).digest('hex')}  ${name}\n`
  })
  writeFileSync(box.at('fixtures', 'SHA256SUMS.txt'), lines.join(''))
}

function fakeApp(app: string, version: string, id: string) {
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`,
  )
  writeFileSync(join(app, 'Contents', 'MacOS', 'Fresta'), version)
}

void test('macOS: the app is replaced whole, marked for Gatekeeper, or left as it was', (context) => {
  if (!mac) return
  const box = sandbox(context)
  const target = box.at('dir', 'Fresta.app')
  const installed = () => {
    assert.deepEqual(readdirSync(box.at('dir')), ['Fresta.app'], 'nothing else is left')
    return readFileSync(join(target, 'Contents', 'MacOS', 'Fresta'), 'utf8')
  }

  macRelease(box, 'old')
  assert.equal(install(box, 'Darwin').status, 0)
  const mark = execFileSync('xattr', ['-p', 'com.apple.quarantine', target], { encoding: 'utf8' })
  assert.match(mark, /^0181;/)

  for (const why of Object.keys(badSums(''))) {
    macRelease(box, 'new', (name) => badSums(name)[why] ?? '')
    assert.equal(install(box, 'Darwin').status, 1, why)
    assert.equal(installed(), 'old', why)
  }

  macRelease(box, 'new')
  const program = join(execFileSync('realpath', [target], { encoding: 'utf8' }).trim(), 'Contents')
  const running = install(box, 'Darwin', { FAKE_PS: `${program}/MacOS/Fresta` })
  assert.match(running.output, /Fresta is running/)
  assert.equal(installed(), 'old')

  assert.equal(install(box, 'Darwin', { FAULT: 'download' }).status, 143)
  assert.equal(installed(), 'old')
  assert.equal(install(box, 'Darwin', { FAULT: 'move' }).status, 1)
  assert.equal(installed(), 'old')

  // A signal between the two renames waits, and an agent's connector does not count as running.
  const connector = `${program}/MacOS/Fresta ${program}/Resources/app.asar/out/main/connector.js`
  assert.equal(install(box, 'Darwin', { FAULT: 'signal', FAKE_PS: connector }).status, 0)
  assert.equal(installed(), 'new')
})

void test('macOS: what is not Fresta is never replaced', (context) => {
  if (!mac) return
  const box = sandbox(context)
  const target = box.at('dir', 'Fresta.app')
  macRelease(box, 'new')

  fakeApp(target, 'theirs', 'com.example.other')
  assert.equal(install(box, 'Darwin').status, 1)
  assert.equal(readFileSync(join(target, 'Contents', 'MacOS', 'Fresta'), 'utf8'), 'theirs')

  rmSync(target, { recursive: true })
  symlinkSync(box.at('home'), target)
  assert.equal(install(box, 'Darwin').status, 1)
  assert.equal(box.calls(), '')
})

void test('Windows: the installer runs only when it matches, and keeps its mark', (context) => {
  if (!windows) return
  const box = sandbox(context)
  const name = 'Fresta-win-x64.exe'
  // Windows PowerShell cannot load its own modules with the module path of PowerShell 7.
  const inherited = Object.entries(process.env).filter(([key]) => !/^psmodulepath$/i.test(key))

  for (const shell of ['powershell', ...(process.env.CI ? ['pwsh'] : [])]) {
    const run = (env: Record<string, string> = {}) => {
      rmSync(box.env.CALLS, { force: true })
      const { status } = spawnSync(
        shell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'].concat(
          resolve('test/install/harness.ps1'),
          '-Script',
          resolve('install.ps1'),
        ),
        {
          env: {
            ...Object.fromEntries(inherited),
            ...box.env,
            TMP: box.at('temp'),
            TEMP: box.at('temp'),
            ...env,
          },
        },
      )
      return status
    }

    release(box, name, 'new')
    assert.equal(run(), 0, shell)
    assert.match(box.calls(), /v9\.9\.9[\s\S]*ran \[ZoneTransfer\] ZoneId=3/, shell)

    for (const [why, sums] of Object.entries(badSums(name))) {
      release(box, name, 'new', sums)
      assert.notEqual(run(), 0, why)
      assert.doesNotMatch(box.calls(), /ran/, why)
    }
    for (const version of HOSTILE) {
      assert.notEqual(run({ FRESTA_VERSION: version }), 0, version)
      assert.equal(box.calls(), '', version)
    }
    assert.notEqual(run({ FAKE_RUNNING: '1' }), 0, shell)
    assert.equal(box.calls(), '', shell)
    // PowerShell may keep caches of its own in TEMP.
    assert.deepEqual(
      readdirSync(box.at('temp')).filter((entry) => entry.startsWith('fresta-')),
      [],
      shell,
    )
  }
})

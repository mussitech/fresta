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

function sumLine(content: string | Buffer, name: string): string {
  return `${createHash('sha256').update(content).digest('hex')}  ${name}\n`
}

/** The two ways a list fails: a hash that does not match, and more than one line for the file. */
function badSums(name: string): Record<string, string> {
  const good = sumLine('new', name)
  return { wrong: sumLine('other', name), 'second bad line': `${good}junk  ${name}\n` }
}

/** One with characters of the shell, and one of the wrong shape. */
const HOSTILE = ['1.1.0; touch pwned', '1.1']

function tempBox(context: TestContext) {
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

type TempBox = ReturnType<typeof tempBox>

// Replaces, after the functions of the script and before it runs, what reaches outside.
const REPLACEMENTS = `
fetch() {
  echo "$1" >>"$CALLS"
  cp "$FIXTURES/\${1##*/}" "$2"
  [ "\${FAULT:-}" != download ] || kill -TERM $$
}
latest_url() { echo "$repo/releases/tag/v9.9.9"; }
id() { echo 1000; }
userns_restriction() { echo "\${FAKE_RESTRICTED:-0}"; }
unshare() { [ -z "\${FAKE_NO_SANDBOX:-}" ]; }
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

function install(box: TempBox, os: 'Darwin' | 'Linux', env: Record<string, string> = {}) {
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

function release(box: TempBox, name: string, content: string, sums = sumLine(content, name)) {
  writeFileSync(box.at('fixtures', name), content)
  writeFileSync(box.at('fixtures', 'SHA256SUMS.txt'), sums)
}

const noShell = windows && 'install.sh is for macOS and Linux'

void test(
  'Linux: only a download that matches its one checksum line is installed',
  { skip: noShell },
  (context) => {
    const box = tempBox(context)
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
    assert.equal(
      install(box, 'Linux', { ...appimage, FAKE_PS: '1000 /opt/Fresta/fresta' }).status,
      1,
    )
    assert.equal(install(box, 'Linux', { ...appimage, FAULT: 'download' }).status, 143)
    assert.equal(readFileSync(target, 'utf8'), 'old')

    const done = install(box, 'Linux', appimage)
    assert.equal(done.status, 0, done.output)
    assert.equal(readFileSync(target, 'utf8'), 'new')
    assert.deepEqual(readdirSync(box.at('dir')), ['Fresta.AppImage'])
  },
)

void test(
  'Linux: without a sandbox the AppImage is refused, and the .deb is only saved',
  { skip: noShell },
  (context) => {
    const box = tempBox(context)
    const none = { FAKE_NO_SANDBOX: '1' }
    const refused = install(box, 'Linux', { ...none, FRESTA_PACKAGE: 'appimage' })
    assert.equal(refused.status, 1, refused.output)
    assert.match(refused.output, /Use the \.deb/)
    assert.equal(box.calls(), '')

    const restricted = { FAKE_RESTRICTED: '1', FRESTA_PACKAGE: 'appimage' }
    assert.equal(install(box, 'Linux', restricted).status, 1, 'unshare passes, AppArmor restricts')
    assert.equal(box.calls(), '')

    release(box, 'Fresta-linux-amd64.deb', 'new')
    const deb = install(box, 'Linux', { ...none, FRESTA_PACKAGE: 'deb' })
    assert.equal(deb.status, 2, deb.output)
    assert.match(deb.output, /NOT installed yet[\s\S]*sudo apt install/)
    assert.doesNotMatch(deb.output, /appimage/i)
    assert.equal(readFileSync(box.at('dir', 'Fresta-linux-amd64.deb'), 'utf8'), 'new')
  },
)

void test('a version that is not three numbers downloads nothing', { skip: noShell }, (context) => {
  const box = tempBox(context)
  for (const version of HOSTILE) {
    assert.equal(install(box, 'Linux', { FRESTA_VERSION: version }).status, 1, version)
  }
  assert.equal(box.calls(), '')
})

void test('a script cut short runs nothing', { skip: noShell }, (context) => {
  const box = tempBox(context)
  writeFileSync(box.at('bin', 'curl'), '#!/bin/sh\necho curl >>"$CALLS"\n')
  chmodSync(box.at('bin', 'curl'), 0o755)
  const body = script.slice(0, -LAST_CALL.length)
  // In the middle, right before the last line, and in the middle of the last line.
  for (const cut of [body.slice(0, body.length / 2), body, `${body}\nmai`]) {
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
function macRelease(box: TempBox, version: string) {
  const app = join(box.root, 'build', 'Fresta.app')
  rmSync(app, { recursive: true, force: true })
  fakeApp(app, version, 'tech.mussi.fresta')
  const names = ['Fresta-mac-arm64.zip', 'Fresta-mac-x64.zip']
  const lines = names.map((name) => {
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, box.at('fixtures', name)])
    return sumLine(readFileSync(box.at('fixtures', name)), name)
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

const notMac = !mac && 'needs ditto and xattr of macOS'

void test(
  'macOS: the app is replaced whole, marked, or left as it was',
  { skip: notMac },
  (context) => {
    const box = tempBox(context)
    const target = box.at('dir', 'Fresta.app')
    const installed = () => {
      assert.deepEqual(readdirSync(box.at('dir')), ['Fresta.app'], 'nothing else is left')
      return readFileSync(join(target, 'Contents', 'MacOS', 'Fresta'), 'utf8')
    }

    macRelease(box, 'old')
    assert.equal(install(box, 'Darwin').status, 0)
    const mark = execFileSync('xattr', ['-p', 'com.apple.quarantine', target], { encoding: 'utf8' })
    assert.match(mark, /^0181;/)

    macRelease(box, 'new')
    const program = join(
      execFileSync('realpath', [target], { encoding: 'utf8' }).trim(),
      'Contents',
    )
    const translocated =
      '/private/var/folders/x/AppTranslocation/y/d/Fresta.app/Contents/MacOS/Fresta'
    for (const [why, processes] of Object.entries({
      'this copy': `1000 ${program}/MacOS/Fresta`,
      'another letter case': `1000 ${program.toUpperCase()}/MACOS/FRESTA`,
      translocated: `1000 ${translocated}`,
      'this copy, by another person': `  502 ${program}/MacOS/Fresta`,
    })) {
      const running = install(box, 'Darwin', { FAKE_PS: processes })
      assert.match(running.output, /Fresta is running/, why)
      assert.equal(installed(), 'old', why)
    }

    assert.equal(install(box, 'Darwin', { FAULT: 'download' }).status, 143)
    assert.equal(installed(), 'old')
    assert.equal(install(box, 'Darwin', { FAULT: 'move' }).status, 1)
    assert.equal(installed(), 'old')

    // A signal between the two renames waits, and an agent's connector does not count as running.
    // Nor does another person's own copy.
    const connector = `1000 ${program}/MacOS/Fresta ${program}/Resources/app.asar/out/main/connector.js`
    const others = `${connector}\n502 /Users/other/Applications/Fresta.app/Contents/MacOS/Fresta`
    assert.equal(install(box, 'Darwin', { FAULT: 'signal', FAKE_PS: others }).status, 0)
    assert.equal(installed(), 'new')
  },
)

void test('macOS: what is not Fresta is never replaced', { skip: notMac }, (context) => {
  const box = tempBox(context)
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

void test(
  'Windows: the installer runs only when it matches, and success is confirmed',
  { skip: !windows && 'needs Windows PowerShell' },
  (context) => {
    const box = tempBox(context)
    const name = 'Fresta-win-x64.exe'
    // Windows PowerShell cannot load its own modules with the module path of PowerShell 7.
    const inherited = Object.entries(process.env).filter(([key]) => !/^psmodulepath$/i.test(key))
    const run = (env: Record<string, string> = {}, shell = 'powershell') => {
      rmSync(box.env.CALLS, { force: true })
      return spawnSync(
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
            FAKE_LOCAL: box.at('temp'),
            ...env,
          },
        },
      ).status
    }

    release(box, name, 'new')
    // `irm | iex` is also typed into PowerShell 7, which CI has.
    for (const shell of ['powershell', ...(process.env.CI ? ['pwsh'] : [])]) {
      assert.equal(run({}, shell), 0, shell)
      assert.match(box.calls(), /v9\.9\.9[\s\S]*ran \[ZoneTransfer\] ZoneId=3/, shell)
    }
    assert.equal(run({ FAKE_RUNNING: 'other' }), 0, "another person's Fresta")
    assert.notEqual(run({ FAKE_RUNNING: 'elsewhere' }), 0, 'yours, in another session')
    assert.notEqual(run({ FAKE_CANCELLED: '1' }), 0, 'not installed')
    assert.notEqual(run({ FAKE_RUNNING: 'late' }), 0, 'opened during the download')
    assert.doesNotMatch(box.calls(), /ran/)
    assert.notEqual(run({ FAKE_ELEVATED: '1' }), 0, 'elevated')
    assert.equal(box.calls(), '')
    assert.notEqual(run({ FRESTA_VERSION: HOSTILE[0] ?? '' }), 0, 'version')
    assert.equal(box.calls(), '')

    for (const [why, sums] of Object.entries(badSums(name))) {
      release(box, name, 'new', sums)
      assert.notEqual(run(), 0, why)
      assert.doesNotMatch(box.calls(), /ran/, why)
    }
    assert.deepEqual(readdirSync(box.at('temp', 'Temp')), [])
  },
)

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, parse, posix, win32 } from 'node:path'
import { test, type TestContext } from 'node:test'
import { mayCoverInside, routeAgent } from '../src/main/profile-route.ts'
import { rulesLeadingTo } from '../src/main/route-query.ts'
import {
  readProfileRules,
  RULES_FILE_NAME,
  RULES_MARKER_NAME,
  writeProfileRules,
  type ProfileRule,
} from '../src/main/profile-rules.ts'
import { pointedAt, resolvePlace, type Disk } from '../src/main/real-path.ts'
import { trySymlinkFile } from './symlink.ts'

function workspace(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fresta-rules-')))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const data = join(root, 'data')
  mkdirSync(data)
  const dir = (...parts: string[]): string => {
    const path = join(root, ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const save = (rules: ProfileRule[], noProject: string | null = null): void => {
    writeProfileRules(data, { version: 1, noProject, rules })
  }
  /** The profile's name, or "ask" or "off". The key `gone` stands for a profile that is not there. */
  const route = (folder: string, sharesProcess = false): string => {
    const answer = routeAgent({
      stored: readProfileRules(data),
      folder,
      sharesProcess,
      profileOf: (key) => (key === 'gone' ? null : key),
      downloadFolders: [join(root, 'downloads', 'fresta')],
    })
    return answer.kind === 'profile' ? answer.profile : answer.kind
  }
  return { root, data, dir, save, route }
}

const covering = (folder: string, profile: string): ProfileRule => ({
  folder,
  profile,
  inside: true,
})
const exact = (folder: string, profile: string): ProfileRule => ({
  folder,
  profile,
  inside: false,
})

/** Junctions need no privilege on Windows. */
const linkFolder = (target: string, path: string): void => {
  symlinkSync(target, path, 'junction')
}

const git = (cwd: string, ...args: string[]): void => {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  // A hook sets GIT_DIR and others, which would point these calls at the caller's repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  )
  execFileSync('git', [...identity, ...args], { cwd, env, stdio: 'ignore' })
}

function repository(path: string): string {
  git(path, 'init', '--quiet')
  git(path, 'commit', '--quiet', '--allow-empty', '-m', 'first')
  return path
}

const addWorktree = (main: string, path: string): string => {
  git(main, 'worktree', 'add', '--quiet', '--detach', path)
  return path
}

void test('the closest rule decides, by whole segments, and never gives way to one above', (t) => {
  const { dir, save, route, root } = workspace(t)
  const work = dir('work')
  const app = dir('work', 'app')
  const appSub = dir('work', 'app', 'sub')
  const app2 = dir('work', 'app-2')
  const docs = dir('work', 'docs')
  const gone = dir('work', 'gone')
  const lost = dir('work', 'lost')
  assert.equal(route(app), 'off', 'no rule was ever saved')

  save([
    covering(work, 'top'),
    exact(app, 'app'),
    exact(docs, 'gone'),
    covering(gone, 'left'),
    { folder: lost, profile: null, inside: true },
  ])
  assert.equal(route(app), 'app')
  assert.equal(route(appSub), 'ask', 'below an exact rule, not the rule above it')
  assert.equal(route(app2), 'top', 'app does not cover app-2')
  assert.equal(route(docs), 'ask', 'its profile cannot be used')
  assert.equal(route(lost), 'ask', 'a rule that says ask')
  assert.equal(route(join(work, 'missing')), 'ask', 'a folder that is not there')
  assert.equal(route('work'), 'ask', 'a relative folder')
  assert.equal(route(dir('work-evil')), 'ask')
  assert.equal(route(root), 'ask')
  rmSync(gone, { recursive: true })
  assert.equal(route(gone), 'ask')
})

void test('programs sharing a process and the disk root use only the row without a folder', (t) => {
  const { dir, save, route, root } = workspace(t)
  const app = dir('app')
  const top = parse(root).root
  save([covering(app, 'app')])
  assert.equal(route(app, true), 'ask', 'an empty row asks')
  assert.equal(route(top), 'ask')

  save([covering(app, 'app')], 'loose')
  assert.equal(route(app, true), 'loose')
  // Only `/` is that row by folder, never the top of a Windows drive.
  assert.equal(route(top), top === '/' ? 'loose' : 'ask')
  assert.equal(route(dir('other')), 'ask', 'a real folder never falls in that row')
})

void test('links lead to the real folder, and a rule that now leads elsewhere asks', (t) => {
  const { dir, save, route, root } = workspace(t)
  const work = dir('work')
  const app = dir('work', 'app')
  const other = dir('other')
  save([covering(work, 'top'), covering(app, 'app')])

  linkFolder(other, join(work, 'shortcut'))
  assert.equal(route(join(work, 'shortcut')), 'ask', 'the agent is really outside')
  linkFolder(app, join(root, 'way-in'))
  assert.equal(route(join(root, 'way-in')), 'app')

  renameSync(app, join(work, 'app-moved'))
  linkFolder(join(work, 'app-moved'), app)
  assert.equal(route(app), 'ask', 'not the rule above')
  assert.equal(route(join(work, 'app-moved')), 'ask')

  rmSync(app, { recursive: true })
  linkFolder(other, app)
  assert.equal(route(app), 'ask', 'named by the path of the broken rule')
})

void test('the case of a name follows the disk', (t) => {
  const { dir, save, route, root } = workspace(t)
  const app = dir('Work')
  save([covering(app, 'app')])
  const lower = join(root, 'work')
  // The same folder on macOS and Windows; another one where the disk tells them apart.
  const same = existsSync(lower)
  if (!same) mkdirSync(lower)
  assert.equal(route(lower), same ? 'app' : 'ask')
})

void test('covering everything inside is refused for wide folders', (t) => {
  const { dir, save, route, root } = workspace(t)
  const downloads = join(root, 'downloads', 'fresta')
  mkdirSync(downloads, { recursive: true })
  const places = [parse(root).root, homedir(), tmpdir(), root, downloads]
  for (const wide of places.map((place) => realpathSync.native(place))) {
    assert.equal(mayCoverInside(wide, [downloads]), false, wide)
  }
  assert.equal(mayCoverInside(dir('work'), [downloads]), true)

  // Written by hand: the file is good, and the rule still covers no more than its own folder.
  save([covering(root, 'all')])
  assert.equal(route(root), 'all')
  assert.equal(route(dir('work')), 'ask')
})

void test('a worktree takes its own rule, then the main repository, then what is around', (t) => {
  const { dir, save, route } = workspace(t)
  const main = repository(dir('work', 'app'))
  dir('work', 'app', 'packages', 'ui')
  const parent = dir('elsewhere')
  const tree = addWorktree(main, join(parent, 'wt'))
  const deep = dir('elsewhere', 'wt', 'packages', 'ui')

  save([covering(parent, 'around')])
  assert.equal(route(tree), 'around', 'the main repository has no rule')

  save([covering(parent, 'around'), exact(main, 'app')])
  assert.equal(route(tree), 'app')
  assert.equal(route(deep), 'ask', 'an exact rule on the main repository covers only its top')

  save([covering(parent, 'around'), exact(join(main, 'packages'), 'pkg')])
  assert.equal(route(tree), 'ask', 'a rule inside the main repository bars those around')

  save([covering(parent, 'around'), covering(join(main, 'packages'), 'pkg')])
  assert.equal(route(deep), 'pkg', 'the same place in the main repository')

  save([covering(main, 'app'), exact(tree, 'own')])
  assert.equal(route(tree), 'own')
  assert.equal(route(deep), 'ask', 'its own rule ends the search')

  // On another disk, or reached by a link, as `.worktrees` is on this project.
  const moved = dir('volume')
  linkFolder(moved, join(main, '.worktrees'))
  const linked = addWorktree(main, join(main, '.worktrees', 'two'))
  save([covering(main, 'app'), covering(moved, 'disk')])
  assert.equal(route(linked), 'app', 'a covered parent does not come before the main repository')
  save([covering(moved, 'disk')])
  assert.equal(route(linked), 'disk')

  rmSync(join(main, 'packages'), { recursive: true })
  linkFolder(join(main, 'nowhere'), join(main, 'packages'))
  save([covering(parent, 'around')])
  assert.equal(route(deep), 'ask', 'a broken link on the way in the main repository')
})

void test('what only looks like a worktree is an ordinary folder', (t) => {
  const { dir, save, route } = workspace(t)
  const main = repository(dir('work', 'app'))
  const parent = dir('elsewhere')
  const tree = addWorktree(main, join(parent, 'wt'))
  save([covering(parent, 'around'), covering(main, 'app')])
  assert.equal(route(tree), 'app')
  const nested = repository(dir('elsewhere', 'wt', 'vendor'))
  assert.equal(route(nested), 'ask', 'a repository nested in a worktree')
  const pointer = readFileSync(join(tree, '.git'), 'utf8')

  const forged = dir('elsewhere', 'forged')
  writeFileSync(join(forged, '.git'), pointer)
  assert.equal(route(forged), 'around', "a copy of another worktree's pointer")
  writeFileSync(join(forged, '.git'), `gitdir: ${join(main, '.git')}\n`)
  assert.equal(route(forged), 'around', 'the git folder itself, as a submodule or clone names it')

  const linked = dir('elsewhere', 'linked')
  if (trySymlinkFile(join(tree, '.git'), join(linked, '.git'))) {
    assert.equal(route(linked), 'around', '.git as a link to a real worktree')
  }

  // A stale entry: the repository still names the place the worktree has left.
  const stale = join(parent, 'stale')
  renameSync(tree, stale)
  assert.equal(route(stale), 'around')

  const back = join(main, '.git', 'worktrees', 'wt', 'gitdir')
  writeFileSync(back, `${join(stale, '.git')}\n`)
  assert.equal(route(stale), 'app', 'named back again')
})

void test('a link on the way of either git pointer asks', (t) => {
  const { dir, save, route } = workspace(t)
  const main = repository(dir('work', 'app'))
  const parent = dir('elsewhere')
  const tree = addWorktree(main, join(parent, 'wt'))
  save([covering(parent, 'around'), covering(main, 'app')])
  const dotGit = join(tree, '.git')
  const pointer = readFileSync(dotGit, 'utf8')
  // Git for Windows hides `.git`, and Windows refuses to write over a hidden file.
  const repoint = (text: string): void => {
    rmSync(dotGit)
    writeFileSync(dotGit, text)
  }

  linkFolder(main, join(tree, 'x'))
  repoint('gitdir: x/.git/worktrees/wt\n')
  assert.equal(route(tree), 'ask', 'on the way of the .git pointer')

  repoint(pointer)
  linkFolder(tree, join(tree, 'y'))
  writeFileSync(join(main, '.git', 'worktrees', 'wt', 'gitdir'), `${join(tree, 'y', '.git')}\n`)
  assert.equal(route(tree), 'ask', 'on the way of the back pointer')
})

void test('a pointer to a network or device path is refused before it is opened', () => {
  const at = (folder: string, pointer: string): string => pointedAt(folder, folder, pointer, win32)
  const refused = [
    '\\\\host\\share\\x',
    '//host/share/x',
    '\\/host/share/x',
    '\\\\?\\UNC\\host\\share\\x',
    '//?/C:/x',
    '\\\\.\\pipe\\x',
  ]
  for (const pointer of refused) assert.throws(() => at('C:\\repo', pointer), pointer)
  assert.throws(() => at('\\\\host\\share\\repo', '\\\\other\\share\\x'))
  assert.equal(at('C:\\repo', 'c:/main/.git'), 'c:\\main\\.git')
  assert.equal(at('C:\\repo', 'D:/main/.git'), 'D:\\main\\.git', 'another local drive')
  assert.throws(() => pointedAt('/repo', '/repo', '/net/host/share', posix))
  assert.equal(at('\\\\host\\share\\repo', '../main'), '\\\\host\\share\\main')
})

void test('a rule whose folder became a link asks only the agents it could decide', (t) => {
  const { dir, save, route } = workspace(t)
  const app = dir('work', 'app')
  const moved = dir('around', 'moved')
  const other = dir('other')
  save([covering(app, 'app'), covering(other, 'other'), covering(dirname(moved), 'around')])
  rmSync(app, { recursive: true })

  linkFolder(moved, app)
  assert.equal(route(other), 'other', 'an ordinary link says nothing of an unrelated folder')
  assert.equal(route(moved), 'ask', 'where the link leads, the broken rule is the closest')
  assert.equal(route(app), 'ask')

  // A link to itself is never resolved: refused, as a target on the network is.
  rmSync(app, { recursive: true })
  linkFolder(app, app)
  assert.equal(route(other), 'other')
  assert.equal(route(app), 'ask')
})

/** A disk of links only, which notes every path it is asked about. */
function linksOnly(links: Readonly<Record<string, string>>, asked: string[]): Disk {
  const note = (path: string): string => {
    asked.push(path)
    return path
  }
  return {
    lstat: (path) => {
      const link = note(path) in links
      return { isSymbolicLink: () => link, isDirectory: () => !link }
    },
    readlink: (path) => links[note(path)] ?? '',
    realpath: note,
  }
}

void test('a target on the network or a device is refused without being asked about', () => {
  const cases = [
    { paths: win32, local: 'C:\\repo', target: '\\\\host\\share' },
    { paths: win32, local: 'C:\\repo', target: '//host/share' },
    { paths: win32, local: 'C:\\repo', target: '\\\\?\\UNC\\host\\share' },
    { paths: win32, local: 'C:\\repo', target: '//./pipe/host' },
    { paths: win32, local: 'C:\\repo', target: '\\??\\UNC\\host\\share' },
    { paths: posix, local: '/repo', target: '/net/host/share' },
    { paths: posix, local: '/repo', target: '../net/host/share' },
    { paths: posix, local: '/repo', target: '/System/Volumes/Data/net/host' },
  ]
  for (const { paths, local, target } of cases) {
    const link = paths.join(local, 'link')
    for (const named of [paths.join(link, 'x'), target]) {
      // A relative or `\??\` form is only ever what a link says.
      if (named === target && !/^(\/|\\\\)/.test(target)) continue
      const asked: string[] = []
      const place = resolvePlace(named, local, paths, linksOnly({ [link]: target }, asked))
      assert.equal(place.kind, 'refused', target)
      assert.deepEqual(
        asked.filter((path) => path.includes('host')),
        [],
        target,
      )
    }
  }

  // Nor is the share of a saved rule, when the folder asked about is not on it.
  const leading: string[] = []
  const saved = ['\\\\host\\share', 'C:\\repo\\link']
  const rules = saved.map((folder) => ({ folder, profile: 'key', inside: false }))
  const stored = { state: 'ok', rules: { version: 1, noProject: null, rules } } as const
  const links = linksOnly({ 'C:\\repo\\link': 'D:\\there' }, leading)
  assert.deepEqual(rulesLeadingTo(stored, 'D:\\there', win32, links), ['C:\\repo\\link'])
  assert.deepEqual(
    leading.filter((path) => path.includes('host')),
    [],
  )

  // A local link is gone on with.
  const asked: string[] = []
  const disk = linksOnly({ 'C:\\repo\\link': 'D:\\there' }, asked)
  const place = resolvePlace('C:\\repo\\link\\x', 'C:\\repo', win32, disk)
  assert.equal(place.kind === 'there' && place.path, 'D:\\there\\x')
})

void test('only a missing name means gone; a disk that will not answer is its own answer', () => {
  const kind = (code: string): string => {
    const fail = (): never => {
      throw Object.assign(new Error(code), { code })
    }
    return resolvePlace('/a/b', '/a', posix, { lstat: fail, readlink: fail, realpath: fail }).kind
  }
  assert.equal(kind('ENOENT'), 'gone')
  assert.equal(kind('ENOTDIR'), 'gone')
  assert.equal(kind('EACCES'), 'unreadable')
  assert.equal(kind('EPERM'), 'unreadable')
})

void test('routing stays on once a rule was saved, and anything unreadable asks', (t) => {
  const { dir, data, save, route } = workspace(t)
  const app = dir('app')
  const file = join(data, RULES_FILE_NAME)
  const marker = join(data, RULES_MARKER_NAME)

  // The marker cannot be written: the rule is not saved either.
  mkdirSync(marker)
  assert.throws(() => {
    save([covering(app, 'app')])
  })
  assert.equal(existsSync(file), false)
  assert.equal(route(app), 'ask', 'something is there, so routing is on')
  rmSync(marker, { recursive: true })

  save([covering(app, 'app')])
  rmSync(file)
  assert.equal(route(app), 'ask', 'the marker without the file')

  save([covering(app, 'app')])
  rmSync(marker)
  assert.equal(route(app), 'app', 'the file without the marker')

  const rule = covering(app, 'app')
  const bad: unknown[] = [
    { version: 1, noProject: null, rules: [rule, { folder: dirname(app) }] },
    { version: 1, noProject: null, rules: [rule, exact(app, 'twice')] },
    { version: 1, noProject: null, rules: [rule, exact(`${app}/../app`, 'dots')] },
    { version: 2, noProject: null, rules: [rule] },
  ]
  for (const text of [...bad.map((value) => JSON.stringify(value)), '{"version":1,"rules":[']) {
    writeFileSync(file, text)
    assert.equal(route(app), 'ask', text)
  }

  // The next write keeps what it could not read.
  writeFileSync(file, 'broken')
  save([rule])
  const kept = readdirSync(data).filter((name) => name.startsWith(`${RULES_FILE_NAME}.corrupt.`))
  assert.equal(kept.length, 1)
  assert.equal(readFileSync(join(data, kept[0] ?? ''), 'utf8'), 'broken')
  assert.equal(route(app), 'app')

  renameSync(file, join(data, 'real.json'))
  if (trySymlinkFile(join(data, 'real.json'), file)) {
    assert.equal(route(app), 'ask', 'a link where the file should be')
  }
})

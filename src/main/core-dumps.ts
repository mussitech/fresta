import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { codeOf } from './error-code.ts'

/** Nothing, for a thread or a process that ended while it was read. */
function unlessEnded(read: () => string[]): string[] {
  try {
    return read()
  } catch (error: unknown) {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ESRCH') return []
    throw error
  }
}

/** Linux only: the processes that this one started and that still run. */
export function childrenOf(pid: number): number[] {
  return unlessEnded(() => readdirSync(`/proc/${pid}/task`))
    .flatMap((task) =>
      unlessEnded(() => readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').split(' ')),
    )
    .filter(Boolean)
    .map(Number)
}

/**
 * A process that crashes leaves a core dump of its memory, with what was typed in it, passwords
 * included, and Linux may keep it for weeks. A soft core limit of exactly 1 stops that: for a crash
 * handler that takes the dump through a pipe, the kernel reads 1 as "none" and ignores 0, and for a
 * file 1 byte is less than any dump (`fs/coredump.c`). A process takes the limit from the one that
 * starts it. Chromium's zygotes, which pages and the GPU process come from, run before this code
 * does: they get it too, each before its children are listed, so that none is missed. Node has no
 * call for it, hence `prlimit` of util-linux.
 */
export function turnOffCoreDumps(): void {
  if (process.platform !== 'linux') return
  // Not by what PATH says, where the system has it in its usual place.
  const prlimit = existsSync('/usr/bin/prlimit') ? '/usr/bin/prlimit' : 'prlimit'
  const pids = [process.pid]
  for (const pid of pids) {
    try {
      execFileSync(prlimit, ['--pid', String(pid), '--core=1:'], {
        stdio: 'ignore',
        timeout: 5000,
      })
    } catch (error: unknown) {
      console.error(`A crash may leave a core dump (${codeOf(error)})`)
    }
    // Apart: a child can still be limited when its parent could not.
    try {
      pids.push(...childrenOf(pid))
    } catch (error: unknown) {
      console.error(`A child may leave a core dump, as they were not listed (${codeOf(error)})`)
    }
  }
}

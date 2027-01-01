import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { codeOf } from './error-code.ts'

/** Linux only: the processes that this one started and that still run. */
export function childrenOf(pid: number): number[] {
  return readdirSync(`/proc/${pid}/task`).flatMap((task) =>
    readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8')
      .split(' ')
      .filter(Boolean)
      .map(Number),
  )
}

/**
 * A process that crashes leaves a core dump of its memory, with what was typed in it, passwords
 * included, and Linux may keep it for weeks. A soft core limit of 0 stops that, and a process takes
 * it from the one that starts it. Chromium's zygotes, which pages and the GPU process come from, run
 * before this code does: they get it too, each before its children are listed, so that none is
 * missed. Node has no call for it, hence `prlimit` of util-linux.
 */
export function turnOffCoreDumps(): void {
  if (process.platform !== 'linux') return
  const pids = [process.pid]
  for (const pid of pids) {
    try {
      execFileSync('prlimit', ['--pid', String(pid), '--core=0:'], { stdio: 'ignore' })
      pids.push(...childrenOf(pid))
    } catch (error: unknown) {
      console.error(`A crash may leave a core dump (${codeOf(error)})`)
    }
  }
}

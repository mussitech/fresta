// Asks the matcher in a thread of its own: a rule, or a folder, on a share that is away can hold a
// disk call for minutes.
import { Worker } from 'node:worker_threads'
import { codeOf } from './error-code.ts'
import { unchecked, type RouteAnswer, type RouteQuery } from './route-query.ts'

const LIMIT = 5_000
const AT_ONCE = 4
/** In each line; far more than the agents that one person runs. */
const MOST_WAITING = 64

/** When a question gets its turn. */
export interface Turn {
  /** Of an agent with no profile yet: ahead of the re-checks of those that have one. */
  readonly first: boolean
  /** False once no one waits for the answer, and the question is then dropped. */
  readonly isWanted: () => boolean
}

let running = 0
const firstCalls: (() => void)[] = []
const reChecks: (() => void)[] = []

function ask(script: string, query: RouteQuery): Promise<RouteAnswer> {
  const worker = new Worker(script, { workerData: query })
  return new Promise<RouteAnswer>((resolve) => {
    const timer = setTimeout(() => {
      done(unchecked(query))
    }, LIMIT)
    const done = (answer: RouteAnswer): void => {
      clearTimeout(timer)
      resolve(answer)
      void worker.terminate()
    }
    worker.once('message', (answer: RouteAnswer) => {
      done(answer)
    })
    worker.once('error', (error) => {
      console.error('The project folder could not be matched:', codeOf(error))
      done(unchecked(query))
    })
    worker.once('exit', () => {
      done(unchecked(query))
    })
  })
}

/**
 * At most a few threads at once; the rest wait their turn, and past the limit of the line are not
 * asked at all. Every question gets an answer.
 */
export async function routeOffThread(
  script: string,
  query: RouteQuery,
  { first, isWanted }: Turn,
): Promise<RouteAnswer> {
  const line = first ? firstCalls : reChecks
  if (running < AT_ONCE) running += 1
  else if (line.length >= MOST_WAITING) return unchecked(query)
  else await new Promise<void>((resolve) => line.push(resolve))
  try {
    return isWanted() ? await ask(script, query) : unchecked(query)
  } catch (error: unknown) {
    console.error('The project folder could not be matched:', codeOf(error))
    return unchecked(query)
  } finally {
    // shortcut: the turn passes on once there is an answer, though a thread stuck in a disk call
    // may live on; count the stuck ones if that ever piles up.
    const next = firstCalls.shift() ?? reChecks.shift()
    if (next) next()
    else running -= 1
  }
}

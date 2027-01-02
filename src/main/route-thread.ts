// Asks the matcher in a thread of its own: a rule, or a folder, on a share that is away can hold a
// disk call for minutes.
import { Worker } from 'node:worker_threads'
import type { RouteAnswer, RouteQuery } from './route-query.ts'

const LIMIT = 5_000

export function routeOffThread(script: string, query: RouteQuery): Promise<RouteAnswer> {
  const worker = new Worker(script, { workerData: query })
  const unsure: RouteAnswer = {
    route: { kind: 'ask' },
    ruled: 'ask',
    folder: query.sharesProcess ? null : query.folder,
    resolved: false,
    also: [],
  }
  return new Promise<RouteAnswer>((resolve) => {
    const timer = setTimeout(() => {
      done(unsure)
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
      console.error('The project folder could not be matched:', error)
      done(unsure)
    })
    worker.once('exit', () => {
      done(unsure)
    })
  })
}

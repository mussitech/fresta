// The thread that answers one route question, and ends.
import { parentPort, workerData } from 'node:worker_threads'
import { answerRoute, type RouteQuery } from './route-query.ts'

// Only `routeOffThread` starts this file, with a query.
parentPort?.postMessage(answerRoute(workerData as RouteQuery))

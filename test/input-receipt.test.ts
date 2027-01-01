/** When a press is sent again: only when it surely did not arrive. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InputReceipts } from '../src/main/agents/input-receipt.ts'
import type { Frame } from '../src/main/agents/page-frames.ts'

const PAGE: Frame = { id: 'page', parent: null, origin: 'https://a.test', session: undefined }
const CHILD: Frame = { id: 'child', parent: PAGE, origin: 'https://a.test', session: undefined }

/**
 * A page whose frames count as `counts` says, reading after reading; 'gone' is a document that is no
 * longer there. A frame with no entry has no preload. Gives the answer and how often it was sent.
 */
type Readings = Readonly<Record<string, readonly (number | 'gone')[]>>

async function deliver(frames: Frame[], readings: Readings) {
  const counts = new Map(Object.entries(readings).map(([id, list]) => [id, [...list]]))
  const receipts = new InputReceipts(
    (_method, params) => {
      const context: unknown = Reflect.get(params ?? {}, 'uniqueContextId')
      const count = counts.get(String(context))?.shift()
      return count === 'gone'
        ? Promise.reject(new Error('uniqueContextId not found'))
        : Promise.resolve({ result: { value: count } })
    },
    () => Promise.resolve(frames),
  )
  for (const id of counts.keys()) {
    receipts.onCreated(undefined, { uniqueId: id, auxData: { frameId: id, type: 'isolated' } })
  }
  let sent = 0
  const receipt = await receipts.deliver(
    () => Promise.resolve(sent++),
    () => undefined,
    () => false,
  )
  return { receipt, sent }
}

void test('a press is sent again only when it surely did not arrive', async () => {
  const cases = [
    ['dropped once', [PAGE], { page: [0, 0, 0, 1] }, 'received', 2],
    ['a frame got it', [PAGE, CHILD], { page: [0, 0], child: [0, 1] }, 'received', 1],
    ['the page went elsewhere', [PAGE], { page: [0, 'gone'] }, 'received', 1],
    ['a frame went elsewhere', [PAGE, CHILD], { page: [0, 0], child: [0, 'gone'] }, 'unknown', 1],
    ['a frame that does not count', [PAGE, CHILD], { page: [0, 0] }, 'unknown', 1],
  ] as const
  for (const [name, frames, counts, receipt, sent] of cases) {
    assert.deepEqual(await deliver([...frames], counts), { receipt, sent }, name)
  }
})

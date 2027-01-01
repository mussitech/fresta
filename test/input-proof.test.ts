/** A press waits for the document that will get it, and never goes to one that took its place. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InputProofs } from '../src/main/agents/input-proof.ts'
import type { Frame } from '../src/main/agents/page-frames.ts'

const PAGE: Frame = { id: 'page', parent: null, origin: 'https://a.test', session: undefined }

void test('nothing is sent to a document that takes the place of the one waited for', async () => {
  let document = 'first'
  const proofs = new InputProofs(
    // Neither has drawn: it has got nothing, the probe included.
    () => Promise.resolve({ result: { value: [0, 0] } }),
    () => Promise.resolve([PAGE]),
  )
  const load = (uniqueId: string): void => {
    proofs.onCreated(undefined, { uniqueId, auxData: { frameId: PAGE.id, type: 'isolated' } })
  }
  load(document)
  let probes = 0
  const proving = proofs.prove({
    probe: () => {
      probes += 1
      if (probes === 3) {
        proofs.onDestroyed(undefined, document)
        document = 'second'
        load(document)
      }
      return Promise.resolve()
    },
    check: () => undefined,
    isClosed: () => false,
    undone: 'Nothing was pressed',
  })
  await assert.rejects(proving, /The page changed\. Nothing was pressed/)
  assert.equal(probes, 3)
})

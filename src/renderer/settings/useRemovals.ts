import { useState } from 'react'
import { messageOf } from '../message-of.ts'
import { focusAfterRemoving } from './focus.ts'

/** A row removed on this screen, which says so in its place for as long as the screen is open. */
export interface Removal<T> {
  item: T
  /** Where its row was. */
  index: number
  /** What the screen noted when it was removed, to tell whether what it says is still so. */
  seen: string
  isDone: boolean
  /** What the removal answered with. */
  answer: unknown
}

/** The removals of a screen: the row stays, the focus moves on and a failure is said on the row. */
export function useRemovals<T extends { id: string }>(row = 'li.permission') {
  const [removed, setRemoved] = useState<Removal<T>[]>([])
  /** The removal that did not work, and why. */
  const [failure, setFailure] = useState({ id: '', why: '' })
  /** The removal read out last: what its row says now is what is said. */
  const [saidOf, setSaidOf] = useState('')

  const remove = (
    button: HTMLElement,
    item: T,
    index: number,
    run: () => Promise<unknown>,
    seen = '',
  ): void => {
    const { id } = item
    const others = (known: Removal<T>[]) => known.filter((one) => one.item.id !== id)
    setFailure({ id: '', why: '' })
    setRemoved((known) => [
      ...others(known),
      { item, index, seen, isDone: false, answer: undefined },
    ])
    focusAfterRemoving(button, row, 'button.remove')
    run().then(
      (answer) => {
        setRemoved((known) =>
          known.map((one) => (one.item.id === id ? { ...one, isDone: true, answer } : one)),
        )
        setSaidOf(id)
      },
      (error: unknown) => {
        setRemoved(others)
        setFailure({ id, why: messageOf(error) })
      },
    )
  }

  /** What is there, with a row left in the place of each one removed here. */
  const rowsOf = (items: readonly T[]): { item: T; gone?: Removal<T>; index: number }[] => {
    const kept = new Set(items.map(({ id }) => id))
    const rows: { item: T; gone?: Removal<T> }[] = items.map((item) => ({ item }))
    for (const gone of removed.toSorted((one, other) => one.index - other.index)) {
      if (!kept.has(gone.item.id)) rows.splice(gone.index, 0, { item: gone.item, gone })
    }
    return rows.map((row, index) => ({ ...row, index }))
  }

  return { removed, failed: failure.id, why: failure.why, saidOf, remove, rowsOf }
}

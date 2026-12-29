/** Every name in use once: the usual ones first, in their order, then the others. */
export function namesOf(names: string[], usual: string[] = []): string[] {
  const used = new Set(names.filter((name) => name !== ''))
  const others = [...used].filter((name) => !usual.includes(name))
  return [
    ...usual.filter((name) => used.has(name)),
    ...others.sort((one, other) => one.localeCompare(other)),
  ]
}

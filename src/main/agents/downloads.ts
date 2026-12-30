import { existsSync } from 'node:fs'
import { join, parse } from 'node:path'

/** Next unused file path in `folder`, counting both files on disk and downloads still starting. */
export function freePath(
  folder: string,
  name: string,
  reserved: ReadonlySet<string> = new Set(),
): string {
  const { name: stem, ext } = parse(name)
  const base = stem || 'download'
  let path = join(folder, `${base}${ext}`)
  for (let count = 2; existsSync(path) || reserved.has(path); count++) {
    path = join(folder, `${base} ${count}${ext}`)
  }
  return path
}

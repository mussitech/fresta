import { lstatSync } from 'node:fs'
import { join, parse } from 'node:path'

const MAX_FILENAME_BYTES = 200
const MAX_EXTENSION_BYTES = 40

function stripControlChars(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) out += ch
  }
  return out
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let out = ''
  let bytes = 0
  for (const ch of value) {
    const next = Buffer.byteLength(ch, 'utf8')
    if (bytes + next > maxBytes) break
    out += ch
    bytes += next
  }
  return out
}

function sanitizeFilename(rawName: string): { base: string; ext: string } {
  const withoutControls = stripControlChars(rawName)
  // Keep only the final path segment across POSIX and Windows separators so traversal cannot survive.
  const segment = withoutControls.split(/[/\\]/).at(-1) ?? ''
  const cleaned = segment.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '')
  if (cleaned === '') return { base: 'download', ext: '' }
  const parsed = parse(cleaned)
  const rawExt = parsed.ext
  const useExt =
    rawExt !== '' && rawExt !== '.' && Buffer.byteLength(rawExt, 'utf8') <= MAX_EXTENSION_BYTES
  const ext = useExt ? rawExt : ''
  const rawBase = useExt ? parsed.name : cleaned
  const maxBaseBytes = MAX_FILENAME_BYTES - Buffer.byteLength(ext, 'utf8')
  const base = truncateUtf8(rawBase, maxBaseBytes).trimEnd() || 'download'
  return { base, ext }
}

function pathOccupied(filePath: string): boolean {
  try {
    lstatSync(filePath)
    return true
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') return false
    throw error
  }
}

/** Next unused file path in `folder`, counting both files/links on disk and downloads still starting. */
export function freePath(
  folder: string,
  rawName: string,
  reserved: ReadonlySet<string> = new Set(),
): string {
  const { base, ext } = sanitizeFilename(rawName)
  const extBytes = Buffer.byteLength(ext, 'utf8')
  const lowerReserved = new Set<string>()
  for (const entry of reserved) lowerReserved.add(entry.toLowerCase())
  const taken = (candidate: string): boolean =>
    lowerReserved.has(candidate.toLowerCase()) || pathOccupied(candidate)

  let path = join(folder, `${base}${ext}`)
  for (let count = 2; taken(path); count++) {
    const suffix = ` ${count}`
    const maxStemBytes = MAX_FILENAME_BYTES - extBytes - Buffer.byteLength(suffix, 'utf8')
    const stem = truncateUtf8(base, maxStemBytes).trimEnd() || 'download'
    path = join(folder, `${stem}${suffix}${ext}`)
  }
  return path
}

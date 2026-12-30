import { isLocalHost } from '../../shared/address.ts'
import { siteOf } from '../../shared/logins.ts'

/** Maximum CSV file size accepted for password import (10 MB). */
export const MAX_CSV_BYTES = 10 * 1024 * 1024

export interface CsvLoginRow {
  name: string
  url: string
  username: string
  password: string
  code: string
}

export interface CsvParseResult {
  rows: CsvLoginRow[]
  invalid: number
  hasColumns: boolean
}

const NAME_COLUMNS = ['name', 'title'] as const
const URL_COLUMNS = ['url', 'login_uri', 'website', 'uri'] as const
const USERNAME_COLUMNS = ['username', 'login_username', 'user'] as const
const PASSWORD_COLUMNS = ['password', 'login_password', 'pass'] as const
const CODE_COLUMNS = ['otpauth', 'login_totp', 'totp', 'otp'] as const

const normalizeHeader = (cell: string): string =>
  cell
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')

function findColumn(headers: readonly string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const index = headers.indexOf(alias)
    if (index !== -1) return index
  }
  return -1
}

/**
 * Resolves a CSV URL field to an http(s) origin, rejecting non-web schemes such as
 * `chrome://FirefoxAccounts`, `android://`, `ftp://`, `mailto:`, and stray non-host text.
 */
export function originOfCsvUrl(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed === '') return null
  const hasHttpScheme = /^https?:\/\//i.test(trimmed)
  if (!hasHttpScheme) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(trimmed)) {
      return null
    }
    if (!URL.canParse(`https://${trimmed}`)) return null
    const parsed = new URL(`https://${trimmed}`)
    if (parsed.username !== '' || parsed.password !== '') return null
    if (!parsed.hostname.includes('.') && !isLocalHost(parsed.hostname)) return null
  }
  return siteOf(trimmed)
}

/** RFC 4180 CSV tokenizer supporting UTF-8 BOM, CRLF/LF, quoted fields, escaped quotes, and multiline values. */
function parseCsvRecords(input: string): { records: string[][]; malformed: number } {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input
  const records: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let atFieldStart = true

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i)
    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true
      atFieldStart = false
    } else if (ch === ',') {
      row.push(field)
      field = ''
      atFieldStart = true
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text.charAt(i + 1) === '\n') i++
      row.push(field)
      if (row.some((cell) => cell.trim() !== '')) records.push(row)
      row = []
      field = ''
      atFieldStart = true
    } else {
      field += ch
      atFieldStart = false
    }
  }

  let malformed = 0
  if (inQuotes) {
    // Discard an unclosed quoted record at EOF so swallowed rows never merge into one login.
    malformed = 1
  } else if (field !== '' || row.length > 0) {
    row.push(field)
    if (row.some((cell) => cell.trim() !== '')) records.push(row)
  }

  return { records, malformed }
}

/**
 * Parses password exports from Chromium browsers, Safari, Firefox, 1Password, and Bitwarden.
 * Never throws on malformed rows and never includes row values in errors.
 */
export function parsePasswordCsv(text: string): CsvParseResult {
  const { records, malformed } = parseCsvRecords(text)
  const [headerRow, ...dataRows] = records
  if (!headerRow) return { rows: [], invalid: 0, hasColumns: false }

  const headers = headerRow.map(normalizeHeader)
  const urlCol = findColumn(headers, URL_COLUMNS)
  const passwordCol = findColumn(headers, PASSWORD_COLUMNS)
  if (urlCol === -1 || passwordCol === -1) {
    return { rows: [], invalid: 0, hasColumns: false }
  }

  const nameCol = findColumn(headers, NAME_COLUMNS)
  const usernameCol = findColumn(headers, USERNAME_COLUMNS)
  const codeCol = findColumn(headers, CODE_COLUMNS)

  const rows: CsvLoginRow[] = []
  let invalid = malformed

  for (const record of dataRows) {
    const rawUrl = (record[urlCol] ?? '').trim()
    const password = record[passwordCol] ?? ''
    if (password.trim() === '' || originOfCsvUrl(rawUrl) === null) {
      invalid++
      continue
    }
    rows.push({
      name: nameCol === -1 ? '' : (record[nameCol] ?? '').trim(),
      url: rawUrl,
      username: usernameCol === -1 ? '' : (record[usernameCol] ?? '').trim(),
      password,
      code: codeCol === -1 ? '' : (record[codeCol] ?? '').trim(),
    })
  }

  return { rows, invalid, hasColumns: true }
}

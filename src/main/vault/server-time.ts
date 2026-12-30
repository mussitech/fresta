import type { ClockWarning } from '../../shared/types.ts'
import { sleep } from '../sleep.ts'
import { msUntilNextCode, type CodeGenerator } from './one-time-code.ts'

export type { ClockWarning }

/** How long to wait for the server's Date header before falling back to local time. */
const PROBE_TIMEOUT = 3_000
/** Differences smaller than this are left untouched to avoid jitter. */
const MIN_OFFSET = 2_000
/** Differences larger than this surface a non-intrusive clock warning to the person. */
const WARN_OFFSET = 30_000
/** Wait for the next TOTP window when fewer than this many milliseconds remain. */
const ROLLOVER_GUARD = 5_000
const ROLLOVER_PAD = 100

export interface FetchResponse {
  readonly headers: {
    has: (name: string) => boolean
    get: (name: string) => string | null
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<FetchResponse>

/**
 * Estimates `(serverTime - localTime)` in milliseconds from an uncached HEAD Date header.
 * Returns null on invalid origins, network errors, cached responses (`Age`), or missing/invalid
 * `Date`; returns 0 when measured skew is under 2 s, else the measured offset in milliseconds.
 */
export async function measureClockOffset(
  origin: string,
  fetchFn: FetchLike,
  now: () => number = Date.now,
): Promise<number | null> {
  if (!/^https?:\/\//i.test(origin) || !URL.canParse(origin)) return null
  const sentAt = now()
  let response: FetchResponse
  try {
    response = await fetchFn(origin, {
      method: 'HEAD',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
    })
  } catch {
    return null
  }
  const receivedAt = now()
  if (response.headers.has('age')) return null
  const date = response.headers.get('date')
  if (date === null) return null
  const serverMs = Date.parse(date)
  if (Number.isNaN(serverMs)) return null
  // HTTP Date has 1-second resolution (truncated); +500 ms centers the rounding error.
  const offset = Math.round(serverMs + 500 - (sentAt + receivedAt) / 2)
  return Math.abs(offset) < MIN_OFFSET ? 0 : offset
}

/**
 * Computes a fresh, clock-skew-compensated TOTP code for `origin`, waiting past an imminent
 * window rollover so the server still accepts it after network transit.
 */
export async function freshCode(
  code: CodeGenerator,
  origin: string,
  {
    fetchFn,
    now = Date.now,
    wait = sleep,
    onSkew,
  }: {
    fetchFn: FetchLike
    now?: () => number
    wait?: (ms: number) => Promise<void>
    onSkew?: (warning: ClockWarning | null) => void
  },
): Promise<{ code: string; offsetMs: number }> {
  const measured = await measureClockOffset(origin, fetchFn, now)
  if (measured !== null) {
    const host = URL.canParse(origin) ? new URL(origin).host : origin
    onSkew?.(Math.abs(measured) > WARN_OFFSET ? { offsetMs: measured, host } : null)
  }
  const offsetMs = measured ?? 0
  const corrected = now() + offsetMs
  const remaining = msUntilNextCode(code.period, corrected)
  if (remaining < ROLLOVER_GUARD) await wait(remaining + ROLLOVER_PAD)
  return { code: code.at(now() + offsetMs), offsetMs }
}

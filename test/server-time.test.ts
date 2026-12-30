import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeAt, msUntilNextCode, parseCodeKey } from '../src/main/vault/one-time-code.ts'
import {
  freshCode,
  measureClockOffset,
  type ClockWarning,
  type FetchLike,
} from '../src/main/vault/server-time.ts'

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' // RFC 6238 test vector, gitleaks:allow
const ORIGIN = 'https://auth.example.test'
/** Exact 30-second TOTP window boundary (`1_700_000_010 % 30 === 0`). */
const WINDOW_START = 1_700_000_010_000

function headersOf(entries: Record<string, string>): Headers {
  return new Headers(entries)
}

function makeCodeKey() {
  const key = parseCodeKey(`otpauth://totp/Example:user?secret=${RFC_SECRET}&digits=6`)
  assert.ok(key)
  return key
}

void test('measureClockOffset computes server-local skew with midpoint RTT and +500 ms rounding', async () => {
  const trueTime = WINDOW_START + 10_000 // exact second boundary, 10s into a 30s window
  const serverDate = new Date(trueTime).toUTCString()
  let seenInit: RequestInit | undefined
  let seenUrl = ''

  for (const localSkewMs of [-58_000, 0, 58_000]) {
    let clock = trueTime + localSkewMs
    const fetchFn: FetchLike = (url, init) => {
      seenUrl = url
      seenInit = init
      // Simulate 200 ms round-trip latency.
      clock += 200
      return Promise.resolve({ headers: headersOf({ Date: serverDate }) })
    }

    const offset = await measureClockOffset(ORIGIN, fetchFn, () => clock)
    const expectedRaw = Math.round(trueTime + 500 - (trueTime + localSkewMs + 100))
    const expected = Math.abs(expectedRaw) < 2_000 ? 0 : expectedRaw
    assert.equal(offset, expected, `skew=${localSkewMs}`)

    // Verify exact true-time TOTP code is produced for -58s, 0s, and +58s offsets.
    const key = makeCodeKey()
    let freshClock = trueTime + localSkewMs
    const { code } = await freshCode(
      { period: key.period, at: (time) => codeAt(key, time) },
      ORIGIN,
      {
        fetchFn: () => {
          freshClock += 200
          return Promise.resolve({ headers: headersOf({ Date: serverDate }) })
        },
        now: () => freshClock,
        wait: () => Promise.resolve(),
      },
    )
    assert.equal(code, codeAt(key, trueTime), `code for skew=${localSkewMs}`)
  }

  assert.equal(seenUrl, ORIGIN)
  assert.ok(seenInit)
  assert.equal(seenInit.method, 'HEAD')
  assert.equal(seenInit.cache, 'no-store')
  assert.equal(seenInit.credentials, 'omit')
  assert.equal(seenInit.redirect, 'follow')
  assert.ok(seenInit.signal instanceof AbortSignal)
})

void test('measureClockOffset returns null on cached Age responses, missing/invalid Date, and errors; returns 0 on <2s skew', async () => {
  const trueTime = 1_700_000_010_000
  const skewedDate = new Date(trueTime + 60_000).toUTCString()

  assert.equal(
    await measureClockOffset(
      ORIGIN,
      () => Promise.resolve({ headers: headersOf({ Date: skewedDate, Age: '12' }) }),
      () => trueTime,
    ),
    null,
    'cached response with Age header',
  )
  assert.equal(
    await measureClockOffset(
      ORIGIN,
      () => Promise.resolve({ headers: headersOf({}) }),
      () => trueTime,
    ),
    null,
    'missing Date header',
  )
  assert.equal(
    await measureClockOffset(
      ORIGIN,
      () => Promise.resolve({ headers: headersOf({ Date: 'not-a-date' }) }),
      () => trueTime,
    ),
    null,
    'unparseable Date header',
  )
  assert.equal(
    await measureClockOffset(
      ORIGIN,
      () => Promise.reject(new Error('network down')),
      () => trueTime,
    ),
    null,
    'network error',
  )
  // +1.0s server ahead (+500ms = +1.5s < 2s threshold) -> measured as 0, not null.
  assert.equal(
    await measureClockOffset(
      ORIGIN,
      () =>
        Promise.resolve({ headers: headersOf({ Date: new Date(trueTime + 1_000).toUTCString() }) }),
      () => trueTime,
    ),
    0,
    'sub-2s offset',
  )

  // Failed or cached probes must not call onSkew(null) and wipe an existing clock warning.
  const key = makeCodeKey()
  const failedWarnings: (ClockWarning | null)[] = []
  const onSkew = (warning: ClockWarning | null): void => {
    failedWarnings.push(warning)
  }
  const fallback = await freshCode(
    { period: key.period, at: (time) => codeAt(key, time) },
    ORIGIN,
    {
      fetchFn: () => Promise.reject(new Error('network down')),
      now: () => trueTime,
      wait: () => Promise.resolve(),
      onSkew,
    },
  )
  assert.equal(fallback.offsetMs, 0)
  assert.equal(fallback.code, codeAt(key, trueTime))

  await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () => Promise.resolve({ headers: headersOf({ Date: skewedDate, Age: '5' }) }),
    now: () => trueTime,
    wait: () => Promise.resolve(),
    onSkew,
  })
  await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () => Promise.resolve({ headers: headersOf({}) }),
    now: () => trueTime,
    wait: () => Promise.resolve(),
    onSkew,
  })
  assert.deepEqual(failedWarnings, [])
})

void test('freshCode waits past an imminent window rollover and reports skew warnings above 30s', async () => {
  const key = makeCodeKey()
  // 27s into a 30s window -> 3000ms remaining (< 5000ms guard).
  const start = WINDOW_START + 27_000
  assert.equal(msUntilNextCode(30, start), 3_000)

  let clock = start
  const waited: number[] = []
  const warnings: (ClockWarning | null)[] = []

  const first = await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () => Promise.resolve({ headers: headersOf({ Date: new Date(clock).toUTCString() }) }),
    now: () => clock,
    wait: (ms) => {
      waited.push(ms)
      clock += ms
      return Promise.resolve()
    },
    onSkew: (warning) => {
      warnings.push(warning)
    },
  })

  assert.deepEqual(waited, [3_100])
  assert.equal(first.offsetMs, 0)
  assert.equal(first.code, codeAt(key, start + 3_100))
  assert.notEqual(first.code, codeAt(key, start))
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0], null)

  // Now simulate a 45s behind local clock (offset > 30s) -> warning fires; then <= 30s -> clears.
  const base = WINDOW_START + 10_000
  const skewed = await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () =>
      Promise.resolve({ headers: headersOf({ Date: new Date(base + 45_000).toUTCString() }) }),
    now: () => base,
    wait: () => Promise.resolve(),
    onSkew: (warning) => {
      warnings.push(warning)
    },
  })
  assert.equal(skewed.offsetMs, 45_500)
  assert.deepEqual(warnings.at(-1), { offsetMs: 45_500, host: 'auth.example.test' })

  await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () =>
      Promise.resolve({ headers: headersOf({ Date: new Date(base + 15_000).toUTCString() }) }),
    now: () => base,
    wait: () => Promise.resolve(),
    onSkew: (warning) => {
      warnings.push(warning)
    },
  })
  assert.equal(warnings.at(-1), null)
})

void test('freshCode rolls over <5s window using skew-corrected time with +58s offset', async () => {
  const key = makeCodeKey()
  // Local clock is 0.5s into a local window (29.5s left locally), while server is +58s ahead:
  // corrected time is 28.5s into the server window (1.5s left -> must wait 1600ms).
  let clock = WINDOW_START + 500
  const serverDate = new Date(WINDOW_START + 58_000).toUTCString()
  const waited: number[] = []
  const warnings: (ClockWarning | null)[] = []

  const rolled = await freshCode({ period: key.period, at: (time) => codeAt(key, time) }, ORIGIN, {
    fetchFn: () => Promise.resolve({ headers: headersOf({ Date: serverDate }) }),
    now: () => clock,
    wait: (ms) => {
      waited.push(ms)
      clock += ms
      return Promise.resolve()
    },
    onSkew: (warning) => {
      warnings.push(warning)
    },
  })

  assert.equal(rolled.offsetMs, 58_000)
  assert.deepEqual(waited, [1_600])
  assert.equal(rolled.code, codeAt(key, WINDOW_START + 60_000))
  assert.notEqual(rolled.code, codeAt(key, WINDOW_START + 58_500))
  assert.deepEqual(warnings, [{ offsetMs: 58_000, host: 'auth.example.test' }])
})

import type { Certificate } from 'electron'
import type { SiteCertificate } from '../shared/types.ts'

/** Subset of Electron's `Certificate` needed for display, intentionally excluding PEM `data`. */
export type RawCertificate = Pick<
  Certificate,
  'subjectName' | 'issuerName' | 'validStart' | 'validExpiry' | 'fingerprint' | 'serialNumber'
>

/** Extracts display fields from an Electron certificate without raw PEM key material. */
export function toSiteCertificate(cert: RawCertificate): SiteCertificate {
  return {
    subject: cert.subjectName,
    issuer: cert.issuerName,
    validFrom: Number.isFinite(cert.validStart) ? cert.validStart * 1000 : 0,
    validTo: Number.isFinite(cert.validExpiry) ? cert.validExpiry * 1000 : 0,
    fingerprint: cert.fingerprint,
    serialNumber: cert.serialNumber,
  }
}

export interface AllowedCertificate {
  certificate: SiteCertificate | null
  error: string | null
}

/**
 * In-memory, per-session allowlist of invalid certificates explicitly bypassed by the person.
 * Scoped to `(session, origin, fingerprint)` to match Chromium's TLS socket pool boundary,
 * cleared when a session ends, never persisted to disk, and never usable by agent tabs.
 */
export class CertificateAllowlist<S extends object = object> {
  readonly #allowed = new Map<S, Map<string, Map<string, AllowedCertificate>>>()
  /** The sessions that Settings shows: none of a private tab is among them. */
  readonly #listed = new Set<S>()
  /** Taken back, with connections or pages that may still be open: the latest try for each origin. */
  readonly #leaving = new Map<S, Map<string, symbol>>()
  readonly #onChange: () => void

  constructor(onChange: () => void = () => undefined) {
    this.#onChange = onChange
  }

  /**
   * Allows `(origin, fingerprint)` for one human session. Agent tabs and empty values are rejected.
   * Only what says it is not private is ever listed.
   */
  allow(
    session: S,
    origin: string,
    fingerprint: string,
    isAgent: boolean,
    details?: { certificate: SiteCertificate; error: string; isPrivate?: boolean },
  ): boolean {
    if (isAgent || origin === '' || origin === 'null' || fingerprint === '') return false
    let origins = this.#allowed.get(session)
    if (!origins) {
      origins = new Map()
      this.#allowed.set(session, origins)
    }
    let fingerprints = origins.get(origin)
    if (!fingerprints) {
      fingerprints = new Map()
      origins.set(origin, fingerprints)
    }
    const known = details ?? fingerprints.get(fingerprint)
    const entry: AllowedCertificate = {
      certificate: known?.certificate ? { ...known.certificate } : null,
      error: known?.error ?? null,
    }
    // Re-insert so the most recently allowed certificate is last for `allowedInfo`.
    fingerprints.delete(fingerprint)
    fingerprints.set(fingerprint, entry)
    if (details?.isPrivate === false) {
      this.#listed.add(session)
      this.#onChange()
    }
    return true
  }

  /** The origins with an exception, or one not yet taken back, in a session that is not private. */
  listed(): string[] {
    const held = [...this.#listed].flatMap((session) => [
      ...this.originsOf(session),
      ...(this.#leaving.get(session)?.keys() ?? []),
    ])
    return [...new Set(held)]
  }

  /** The listed sessions with an exception for `origin`: what Settings may take back. */
  listedWith(origin: string): S[] {
    return [...this.#listed].filter((session) => this.hasOrigin(session, origin))
  }

  /** Whether `(origin, fingerprint)` was explicitly allowed for this human session. */
  isAllowed(session: S, origin: string, fingerprint: string, isAgent: boolean): boolean {
    if (isAgent || origin === '' || origin === 'null' || fingerprint === '') return false
    return this.#allowed.get(session)?.get(origin)?.has(fingerprint) === true
  }

  /**
   * Whether `session` currently has any bypassed invalid-certificate exception for `origin`, or one
   * taken back that an open connection may still go by.
   */
  hasOrigin(session: S, origin: string): boolean {
    if (origin === '' || origin === 'null') return false
    if (this.#leaving.get(session)?.has(origin)) return true
    const fingerprints = this.#allowed.get(session)?.get(origin)
    return fingerprints !== undefined && fingerprints.size > 0
  }

  /** Snapshot of every origin with a bypassed invalid-certificate exception in `session`. */
  originsOf(session: S): Set<string> {
    const origins = this.#allowed.get(session)
    if (!origins) return new Set()
    const result = new Set<string>()
    for (const [origin, fingerprints] of origins) {
      if (fingerprints.size > 0) result.add(origin)
    }
    return result
  }

  /** Stored certificate details and error for an allowed bad-cert origin in `session`. */
  allowedInfo(session: S, origin: string): AllowedCertificate | null {
    if (origin === '' || origin === 'null') return null
    const fingerprints = this.#allowed.get(session)?.get(origin)
    if (!fingerprints || fingerprints.size === 0) return null
    const latest = [...fingerprints.values()].at(-1)
    if (!latest) return null
    return {
      certificate: latest.certificate ? { ...latest.certificate } : null,
      error: latest.error,
    }
  }

  /** Removes a session's certificate exception for `origin`. Returns whether one existed. */
  revoke(session: S, origin: string): boolean {
    if (origin === '' || origin === 'null') return false
    const origins = this.#allowed.get(session)
    if (!origins?.delete(origin)) return false
    if (origins.size === 0) this.#allowed.delete(session)
    this.#onChange()
    return true
  }

  /**
   * Takes back the exceptions of `origins` in `session`. Nothing is allowed from this call on, and
   * `hasOrigin` holds until `close` ends the connections and pages that went by them. If it fails,
   * it goes on holding, until a later try succeeds.
   */
  async takeBack(
    session: S,
    origins: ReadonlySet<string>,
    close: () => Promise<void>,
  ): Promise<void> {
    const leaving = this.#leaving.get(session) ?? new Map<string, symbol>()
    this.#leaving.set(session, leaving)
    const ticket = Symbol()
    for (const origin of origins) {
      leaving.set(origin, ticket)
      this.revoke(session, origin)
    }
    await close()
    // The latest try started after every other one, so it closed what they were closing.
    for (const origin of origins) if (leaving.get(origin) === ticket) leaving.delete(origin)
    if (leaving.size === 0) this.#leaving.delete(session)
    this.#onChange()
  }

  /** Removes every certificate exception associated with `session`. */
  forgetSession(ended: object): void {
    for (const session of [...this.#allowed.keys(), ...this.#listed]) {
      if (session !== ended) continue
      this.#allowed.delete(session)
      if (this.#listed.delete(session)) this.#onChange()
    }
  }
}

const MAX_CERTS_PER_SESSION = 500

function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase()
  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  return unbracketed.endsWith('.') ? unbracketed.slice(0, -1) : unbracketed
}

/**
 * In-memory, per-session cache of verified TLS certificates observed during handshakes.
 * Bounded per session with FIFO eviction and keyed by lowercase hostname.
 */
export class SiteCertStore {
  readonly #certs = new WeakMap<object, Map<string, SiteCertificate>>()
  readonly #maxPerSession: number

  constructor(maxPerSession = MAX_CERTS_PER_SESSION) {
    this.#maxPerSession = Math.max(1, Math.floor(maxPerSession))
  }

  record(session: object, hostname: string, cert: SiteCertificate): void {
    const key = normalizeHostname(hostname)
    if (key === '') return
    let map = this.#certs.get(session)
    if (!map) {
      map = new Map()
      this.#certs.set(session, map)
    }
    if (!map.has(key)) {
      while (map.size >= this.#maxPerSession) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
      }
    }
    map.set(key, { ...cert })
  }

  get(session: object, hostname: string): SiteCertificate | null {
    const key = normalizeHostname(hostname)
    if (key === '') return null
    const cert = this.#certs.get(session)?.get(key)
    return cert ? { ...cert } : null
  }

  forgetSession(session: object): void {
    this.#certs.delete(session)
  }
}

/**
 * Normalizes a URL to the origin key used by `CertificateAllowlist`, mapping `wss:` onto
 * its `https:` TLS origin so WebSocket upgrades share the same socket-pool boundary.
 */
export function certOriginOf(url: string): string {
  if (!URL.canParse(url)) return ''
  const parsed = new URL(url)
  if (parsed.protocol === 'wss:') return parsed.host === '' ? '' : `https://${parsed.host}`
  return parsed.origin === 'null' ? '' : parsed.origin
}

/** Chromium `net::ERR_CERT_*` error codes lie in `(-300, -200]`. */
export const isCertificateErrorCode = (code: number): boolean => code <= -200 && code > -300

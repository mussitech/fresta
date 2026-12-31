import { createHash, createPublicKey, createVerify, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { isExtensionId } from '../shared/extensions.ts'
import { MAX_EXTENSION_JSON_BYTES, readBoundedJson, resolveInside } from './extension-security.ts'

export const MAX_CRX_DOWNLOAD_BYTES = 50 * 1024 * 1024
export const MAX_ZIP_ENTRIES = 2000
export const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
/** SHA-256 hash of Chromium's official Chrome Web Store DER SPKI "ecdsa_2017_public" CRX3 publisher key. */
export const CHROME_WEB_STORE_PUBLISHER_KEY_HASH = Buffer.from([
  0x61, 0xf7, 0xf2, 0xa6, 0xbf, 0xcf, 0x74, 0xcd, 0x0b, 0xc1, 0xfe, 0x24, 0x97, 0xcc, 0x9b, 0x04,
  0x25, 0x4c, 0x65, 0x8f, 0x79, 0xf2, 0x14, 0x53, 0x92, 0x86, 0x7e, 0xa8, 0x36, 0x63, 0x67, 0xcf,
])

const MAX_CRX_HEADER_BYTES = 1024 * 1024
const MAX_REDIRECTS = 5
const DOWNLOAD_TIMEOUT_MS = 30_000
const CRX3_MAGIC = Buffer.from('Cr24', 'ascii')
const CRX3_VERSION = 3
const CRX3_SIGNED_DATA_PREFIX = Buffer.from('CRX3 SignedData\x00', 'ascii')
const MANIFEST_VERSION_PATTERN = /^\d+(?:\.\d+){0,3}$/
const CHROME_VERSION_PATTERN = /^\d+(?:\.\d+){0,3}$/

const ZIP_EOCD_SIG = 0x06054b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const ZIP_CD_SIG = 0x02014b50
const ZIP_LOCAL_SIG = 0x04034b50
const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_SYMLINK_MODE = 0o120000
const UNIX_REGULAR_FILE_MODE = 0o100000
const UNIX_DIRECTORY_MODE = 0o040000

interface KeyProof {
  publicKey: Uint8Array
  signature: Uint8Array
}

interface ParsedCrxHeader {
  rsaProofs: KeyProof[]
  ecdsaProofs: KeyProof[]
  signedHeaderData: Uint8Array
}

interface ParsedZipEntry {
  normalizedPath: string
  isDirectory: boolean
  compressionMethod: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  dataStart: number
  dataEnd: number
}

export interface InstalledCrxResult {
  id: string
  version: string
  path: string
}

export interface DownloadCrxOptions {
  fetchImpl?: typeof fetch
  maxBytes?: number
  timeoutMs?: number
}

export interface ExtractZipLimits {
  maxEntries?: number
  maxUncompressedBytes?: number
}

/** Maps a 16-byte Chrome CRX ID to its 32-character `a`–`p` extension ID. */
export function crxIdToExtensionId(crxId: Uint8Array): string {
  if (crxId.length !== 16) {
    throw new Error('CRX ID must be exactly 16 bytes')
  }
  let result = ''
  for (const byte of crxId) {
    result += String.fromCharCode(97 + (byte >>> 4), 97 + (byte & 0x0f))
  }
  return result
}

/** Derives the 32-character Chrome extension ID from a DER-encoded SPKI public key. */
export function publicKeyToExtensionId(publicKeyDer: Uint8Array): string {
  const digest = createHash('sha256').update(publicKeyDer).digest().subarray(0, 16)
  return crxIdToExtensionId(digest)
}

function readVarint(buf: Uint8Array, startOffset: number): { value: number; nextOffset: number } {
  let value = 0
  let multiplier = 1
  let offset = startOffset
  for (let i = 0; i < 8; i += 1) {
    const byte = buf[offset]
    if (byte === undefined) throw new Error('Truncated protobuf varint')
    offset += 1
    value += (byte & 0x7f) * multiplier
    if (!Number.isSafeInteger(value)) throw new Error('Protobuf varint overflow')
    if ((byte & 0x80) === 0) return { value, nextOffset: offset }
    multiplier *= 128
  }
  throw new Error('Protobuf varint exceeds supported width')
}

function readProtoFields(
  buf: Uint8Array,
): { fieldNumber: number; wireType: number; value: Uint8Array | number }[] {
  const fields: { fieldNumber: number; wireType: number; value: Uint8Array | number }[] = []
  let offset = 0
  while (offset < buf.length) {
    const tag = readVarint(buf, offset)
    offset = tag.nextOffset
    const wireType = tag.value & 0x07
    const fieldNumber = Math.floor(tag.value / 8)
    if (fieldNumber <= 0) throw new Error('Invalid protobuf field number')

    if (wireType === 0) {
      const val = readVarint(buf, offset)
      offset = val.nextOffset
      fields.push({ fieldNumber, wireType, value: val.value })
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) throw new Error('Truncated protobuf 64-bit field')
      offset += 8
      fields.push({ fieldNumber, wireType, value: 0 })
    } else if (wireType === 2) {
      const len = readVarint(buf, offset)
      offset = len.nextOffset
      if (len.value < 0 || offset + len.value > buf.length) {
        throw new Error('Truncated protobuf length-delimited field')
      }
      const slice = buf.subarray(offset, offset + len.value)
      offset += len.value
      fields.push({ fieldNumber, wireType, value: slice })
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) throw new Error('Truncated protobuf 32-bit field')
      offset += 4
      fields.push({ fieldNumber, wireType, value: 0 })
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`)
    }
  }
  return fields
}

function parseKeyProof(buf: Uint8Array): KeyProof | null {
  let publicKey: Uint8Array | null = null
  let signature: Uint8Array | null = null
  for (const field of readProtoFields(buf)) {
    if (field.fieldNumber === 1 && field.wireType === 2 && field.value instanceof Uint8Array) {
      publicKey = field.value
    } else if (
      field.fieldNumber === 2 &&
      field.wireType === 2 &&
      field.value instanceof Uint8Array
    ) {
      signature = field.value
    }
  }
  if (
    publicKey === null ||
    signature === null ||
    publicKey.length === 0 ||
    signature.length === 0
  ) {
    return null
  }
  return { publicKey, signature }
}

function parseCrxHeader(headerBytes: Uint8Array): ParsedCrxHeader {
  const rsaProofs: KeyProof[] = []
  const ecdsaProofs: KeyProof[] = []
  let signedHeaderData: Uint8Array | null = null

  for (const field of readProtoFields(headerBytes)) {
    if (field.fieldNumber === 2 && field.wireType === 2 && field.value instanceof Uint8Array) {
      const proof = parseKeyProof(field.value)
      if (proof !== null) rsaProofs.push(proof)
    } else if (
      field.fieldNumber === 3 &&
      field.wireType === 2 &&
      field.value instanceof Uint8Array
    ) {
      const proof = parseKeyProof(field.value)
      if (proof !== null) ecdsaProofs.push(proof)
    } else if (
      field.fieldNumber === 10000 &&
      field.wireType === 2 &&
      field.value instanceof Uint8Array
    ) {
      if (signedHeaderData !== null) throw new Error('Duplicate CRX3 signed_header_data field')
      signedHeaderData = field.value
    }
  }

  if (signedHeaderData === null || signedHeaderData.length === 0) {
    throw new Error('CRX3 header is missing signed_header_data')
  }
  return { rsaProofs, ecdsaProofs, signedHeaderData }
}

function parseSignedHeaderCrxId(signedHeaderData: Uint8Array): Uint8Array {
  let crxId: Uint8Array | null = null
  for (const field of readProtoFields(signedHeaderData)) {
    if (field.fieldNumber === 1 && field.wireType === 2 && field.value instanceof Uint8Array) {
      if (crxId !== null) throw new Error('Duplicate CRX3 crx_id field')
      crxId = field.value
    }
  }
  if (crxId === null || crxId.length !== 16) {
    throw new Error('CRX3 signed_header_data is missing a 16-byte crx_id')
  }
  return crxId
}

function verifyProofSignature(
  proof: KeyProof,
  expectedKeyType: 'rsa' | 'ec',
  algorithm: 'RSA-SHA256' | 'SHA256',
  signedHeaderLenBuf: Buffer,
  signedHeaderData: Uint8Array,
  zipBytes: Buffer,
): boolean {
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(proof.publicKey),
      format: 'der',
      type: 'spki',
    })
    if (publicKey.asymmetricKeyType !== expectedKeyType) return false
    const verifier = createVerify(algorithm)
    verifier.update(CRX3_SIGNED_DATA_PREFIX)
    verifier.update(signedHeaderLenBuf)
    verifier.update(signedHeaderData)
    verifier.update(zipBytes)
    return verifier.verify(publicKey, proof.signature)
  } catch {
    return false
  }
}

/**
 * Verifies a CRX3 package header, signed `crx_id`, and RSA/ECDSA cryptographic signature against
 * `expectedExtensionId` (and optionally a required publisher key SHA-256 hash), returning the
 * verified embedded ZIP payload bytes.
 */
export function verifyCrx3(
  crxBytes: Buffer,
  expectedExtensionId: string,
  requiredPublisherKeyHash?: Buffer,
): Buffer {
  if (!isExtensionId(expectedExtensionId)) {
    throw new Error('Invalid expected extension ID')
  }
  if (requiredPublisherKeyHash !== undefined && requiredPublisherKeyHash.length !== 32) {
    throw new Error('Invalid publisher key hash length')
  }
  if (crxBytes.length < 12) {
    throw new Error('CRX3 payload is too short')
  }
  if (!crxBytes.subarray(0, 4).equals(CRX3_MAGIC)) {
    throw new Error('Invalid CRX3 magic header')
  }
  const version = crxBytes.readUInt32LE(4)
  if (version !== CRX3_VERSION) {
    throw new Error(`Unsupported CRX version: ${version}`)
  }
  const headerLength = crxBytes.readUInt32LE(8)
  if (
    headerLength === 0 ||
    headerLength > MAX_CRX_HEADER_BYTES ||
    12 + headerLength >= crxBytes.length
  ) {
    throw new Error('Invalid CRX3 header length')
  }

  const headerBytes = crxBytes.subarray(12, 12 + headerLength)
  const zipBytes = crxBytes.subarray(12 + headerLength)
  const header = parseCrxHeader(headerBytes)
  const crxId = parseSignedHeaderCrxId(header.signedHeaderData)
  const signedExtensionId = crxIdToExtensionId(crxId)
  if (signedExtensionId !== expectedExtensionId) {
    throw new Error('CRX3 signed crx_id does not match requested extension ID')
  }

  const signedHeaderLenBuf = Buffer.alloc(4)
  signedHeaderLenBuf.writeUInt32LE(header.signedHeaderData.length, 0)

  let extensionVerified = false
  let publisherVerified = requiredPublisherKeyHash === undefined

  const proofGroups: readonly (readonly [
    readonly KeyProof[],
    'rsa' | 'ec',
    'RSA-SHA256' | 'SHA256',
  ])[] = [
    [header.rsaProofs, 'rsa', 'RSA-SHA256'],
    [header.ecdsaProofs, 'ec', 'SHA256'],
  ]

  for (const [proofs, expectedKeyType, algorithm] of proofGroups) {
    for (const proof of proofs) {
      const matchesExtension =
        !extensionVerified && publicKeyToExtensionId(proof.publicKey) === expectedExtensionId
      const matchesPublisher =
        !publisherVerified &&
        requiredPublisherKeyHash !== undefined &&
        createHash('sha256').update(proof.publicKey).digest().equals(requiredPublisherKeyHash)
      if (!matchesExtension && !matchesPublisher) continue
      if (
        verifyProofSignature(
          proof,
          expectedKeyType,
          algorithm,
          signedHeaderLenBuf,
          header.signedHeaderData,
          zipBytes,
        )
      ) {
        if (matchesExtension) extensionVerified = true
        if (matchesPublisher) publisherVerified = true
        if (extensionVerified && publisherVerified) break
      }
    }
    if (extensionVerified && publisherVerified) break
  }

  if (!extensionVerified) {
    throw new Error('CRX3 signature verification failed for requested extension ID')
  }
  if (!publisherVerified) {
    throw new Error('CRX3 publisher signature verification failed')
  }
  return zipBytes
}

function validateZipEntryPath(rawName: string): { normalizedPath: string; isDirectory: boolean } {
  if (rawName === '' || rawName.includes('\0') || rawName.includes('\\')) {
    throw new Error('Unsafe ZIP entry path')
  }
  if (rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) {
    throw new Error('Absolute ZIP entry path is not allowed')
  }
  const isDirectory = rawName.endsWith('/')
  const withoutTrailingSlash = isDirectory ? rawName.slice(0, -1) : rawName
  if (withoutTrailingSlash === '') {
    throw new Error('Empty ZIP entry path')
  }
  const segments = withoutTrailingSlash.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`Unsafe ZIP entry segment: ${rawName}`)
    }
  }
  return { normalizedPath: segments.join('/'), isDirectory }
}

function findZipEocdOffset(zipBytes: Buffer): number {
  if (zipBytes.length < 22) throw new Error('ZIP archive is too short')
  const minOffset = Math.max(0, zipBytes.length - 22 - 65535)
  for (let offset = zipBytes.length - 22; offset >= minOffset; offset -= 1) {
    if (zipBytes.readUInt32LE(offset) !== ZIP_EOCD_SIG) continue
    const commentLen = zipBytes.readUInt16LE(offset + 20)
    if (offset + 22 + commentLen === zipBytes.length) return offset
  }
  throw new Error('ZIP end-of-central-directory record not found')
}

function parseZipEntries(
  zipBytes: Buffer,
  maxEntries: number,
  maxUncompressedBytes: number,
): ParsedZipEntry[] {
  const eocdOffset = findZipEocdOffset(zipBytes)
  if (eocdOffset >= 20 && zipBytes.readUInt32LE(eocdOffset - 20) === ZIP64_LOCATOR_SIG) {
    throw new Error('Zip64 archives are not supported')
  }

  const diskNumber = zipBytes.readUInt16LE(eocdOffset + 4)
  const cdDiskNumber = zipBytes.readUInt16LE(eocdOffset + 6)
  const entriesOnDisk = zipBytes.readUInt16LE(eocdOffset + 8)
  const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBytes.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBytes.readUInt32LE(eocdOffset + 16)

  if (diskNumber !== 0 || cdDiskNumber !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Multi-disk ZIP archives are not supported')
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Zip64 archives are not supported')
  }
  if (totalEntries === 0 || totalEntries > maxEntries) {
    throw new Error(`ZIP entry count out of bounds: ${totalEntries}`)
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('ZIP central directory bounds are invalid')
  }

  const entries: ParsedZipEntry[] = []
  const seenPaths = new Set<string>()
  const cdEnd = cdOffset + cdSize
  let cdPos = cdOffset
  let declaredUncompressedTotal = 0

  for (let i = 0; i < totalEntries; i += 1) {
    if (cdPos + 46 > cdEnd) throw new Error('Truncated ZIP central directory entry')
    if (zipBytes.readUInt32LE(cdPos) !== ZIP_CD_SIG) {
      throw new Error('Invalid ZIP central directory signature')
    }

    const flags = zipBytes.readUInt16LE(cdPos + 8)
    const compressionMethod = zipBytes.readUInt16LE(cdPos + 10)
    const entryCrc32 = zipBytes.readUInt32LE(cdPos + 16)
    const compressedSize = zipBytes.readUInt32LE(cdPos + 20)
    const uncompressedSize = zipBytes.readUInt32LE(cdPos + 24)
    const nameLen = zipBytes.readUInt16LE(cdPos + 28)
    const extraLen = zipBytes.readUInt16LE(cdPos + 30)
    const commentLen = zipBytes.readUInt16LE(cdPos + 32)
    const externalAttrs = zipBytes.readUInt32LE(cdPos + 38)
    const localHeaderOffset = zipBytes.readUInt32LE(cdPos + 42)

    if ((flags & 0x0001) !== 0) throw new Error('Encrypted ZIP entries are not supported')
    if ((flags & 0x0008) !== 0) throw new Error('ZIP data descriptors are not supported')
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('Zip64 entry sizes are not supported')
    }
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new Error(`Unsupported ZIP compression method: ${compressionMethod}`)
    }

    const unixType = (externalAttrs >>> 16) & UNIX_FILE_TYPE_MASK
    if (unixType === UNIX_SYMLINK_MODE) {
      throw new Error('Symlinks inside extension ZIP archives are forbidden')
    }
    if (unixType !== 0 && unixType !== UNIX_REGULAR_FILE_MODE && unixType !== UNIX_DIRECTORY_MODE) {
      throw new Error('Unsupported special file type in ZIP archive')
    }

    const nameEnd = cdPos + 46 + nameLen
    const nextCdPos = nameEnd + extraLen + commentLen
    if (nextCdPos > cdEnd) throw new Error('ZIP central directory entry exceeds bounds')

    const cdNameBytes = zipBytes.subarray(cdPos + 46, nameEnd)
    const rawName = cdNameBytes.toString('utf8')
    const validated = validateZipEntryPath(rawName)
    const isDirectory = validated.isDirectory || unixType === UNIX_DIRECTORY_MODE
    if (seenPaths.has(validated.normalizedPath)) {
      throw new Error(`Duplicate ZIP entry: ${validated.normalizedPath}`)
    }
    seenPaths.add(validated.normalizedPath)

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error('ZIP local file header offset out of bounds')
    }
    if (zipBytes.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_SIG) {
      throw new Error('Invalid ZIP local file header signature')
    }
    const localFlags = zipBytes.readUInt16LE(localHeaderOffset + 6)
    const localCompressionMethod = zipBytes.readUInt16LE(localHeaderOffset + 8)
    const localCrc32 = zipBytes.readUInt32LE(localHeaderOffset + 14)
    const localCompressedSize = zipBytes.readUInt32LE(localHeaderOffset + 18)
    const localUncompressedSize = zipBytes.readUInt32LE(localHeaderOffset + 22)
    const localNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28)

    if ((localFlags & 0x0008) !== 0) {
      throw new Error('ZIP data descriptors are not supported')
    }
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      throw new Error('ZIP entry payload exceeds archive bounds')
    }
    if (
      localFlags !== flags ||
      localCompressionMethod !== compressionMethod ||
      localCrc32 !== entryCrc32 ||
      localCompressedSize !== compressedSize ||
      localUncompressedSize !== uncompressedSize ||
      localNameLen !== nameLen
    ) {
      throw new Error(`ZIP local file header mismatch with central directory: ${rawName}`)
    }
    const localNameBytes = zipBytes.subarray(
      localHeaderOffset + 30,
      localHeaderOffset + 30 + localNameLen,
    )
    if (!localNameBytes.equals(cdNameBytes)) {
      throw new Error(`ZIP local file header filename mismatch: ${rawName}`)
    }

    if (isDirectory) {
      if (compressedSize !== 0 || uncompressedSize !== 0) {
        throw new Error('ZIP directory entry must not carry data')
      }
    } else {
      declaredUncompressedTotal += uncompressedSize
      if (
        uncompressedSize > maxUncompressedBytes ||
        declaredUncompressedTotal > maxUncompressedBytes
      ) {
        throw new Error('ZIP archive exceeds maximum uncompressed size limit')
      }
    }

    entries.push({
      normalizedPath: validated.normalizedPath,
      isDirectory,
      compressionMethod,
      crc32: entryCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      dataStart,
      dataEnd,
    })
    cdPos = nextCdPos
  }

  if (cdPos !== cdEnd) throw new Error('Unexpected trailing bytes in ZIP central directory')

  const sortedByOffset = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset)
  for (let i = 1; i < sortedByOffset.length; i += 1) {
    const prev = sortedByOffset[i - 1]
    const curr = sortedByOffset[i]
    if (prev !== undefined && curr !== undefined && prev.dataEnd > curr.localHeaderOffset) {
      throw new Error('Overlapping ZIP entry ranges detected')
    }
  }

  return entries
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function ensurePrivateDirChain(rootReal: string, relativeDir: string): string {
  if (relativeDir === '' || relativeDir === '.') return rootReal
  const segments = relativeDir.split('/')
  let current = rootReal
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    current = join(current, segment)
    let stat: ReturnType<typeof lstatSync> | null = null
    try {
      stat = lstatSync(current)
    } catch (error: unknown) {
      if (!isEnoentError(error)) throw error
    }
    if (stat === null) {
      mkdirSync(current, { mode: 0o700 })
      chmodSync(current, 0o700)
    } else if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('ZIP extraction encountered non-directory or symlink path collision')
    }
  }
  const verified = realpathSync(current)
  if (verified !== rootReal && !verified.startsWith(`${rootReal}${sep}`)) {
    throw new Error('ZIP directory escaped destination root')
  }
  return verified
}

/**
 * Safely extracts a verified ZIP buffer into `destDir` using Node's built-in `zlib`, enforcing
 * entry count, zip-bomb output limits, CRC-32 integrity, symlink rejection, and `0o700`/`0o600` modes.
 */
export function extractZipSafely(
  zipBytes: Buffer,
  destDir: string,
  limits?: ExtractZipLimits,
): void {
  const maxEntries = limits?.maxEntries ?? MAX_ZIP_ENTRIES
  const maxUncompressedBytes = limits?.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES
  const entries = parseZipEntries(zipBytes, maxEntries, maxUncompressedBytes)

  mkdirSync(destDir, { recursive: true, mode: 0o700 })
  chmodSync(destDir, 0o700)
  const realDest = realpathSync(destDir)
  let totalWrittenBytes = 0

  for (const entry of entries) {
    const targetPath = resolveInside(realDest, entry.normalizedPath)
    if (targetPath === null) {
      throw new Error(`ZIP entry escaped destination directory: ${entry.normalizedPath}`)
    }

    if (entry.isDirectory) {
      ensurePrivateDirChain(realDest, entry.normalizedPath)
      continue
    }

    const parentRel = dirname(entry.normalizedPath)
    if (parentRel !== '.' && parentRel !== '') {
      ensurePrivateDirChain(realDest, parentRel)
    }

    const compressed = zipBytes.subarray(entry.dataStart, entry.dataEnd)
    const remainingBudget = maxUncompressedBytes - totalWrittenBytes
    let content: Buffer
    if (entry.compressionMethod === 0) {
      if (entry.compressedSize !== entry.uncompressedSize) {
        throw new Error('Stored ZIP entry size mismatch')
      }
      if (compressed.length > remainingBudget) {
        throw new Error('ZIP archive exceeds maximum uncompressed size limit')
      }
      content = compressed
    } else {
      if (entry.uncompressedSize > remainingBudget) {
        throw new Error('ZIP archive exceeds maximum uncompressed size limit')
      }
      const cap = Math.min(entry.uncompressedSize, remainingBudget)
      content = inflateRawSync(compressed, { maxOutputLength: Math.max(1, cap) })
      if (content.length !== entry.uncompressedSize) {
        throw new Error('Deflated ZIP entry size mismatch')
      }
    }

    totalWrittenBytes += content.length
    if (totalWrittenBytes > maxUncompressedBytes) {
      throw new Error('ZIP archive exceeds maximum uncompressed size limit')
    }
    if (crc32(content) !== entry.crc32) {
      throw new Error(`ZIP entry CRC-32 mismatch: ${entry.normalizedPath}`)
    }

    const verifiedTarget = resolveInside(realDest, entry.normalizedPath)
    if (verifiedTarget === null) {
      throw new Error(`ZIP entry escaped destination directory: ${entry.normalizedPath}`)
    }
    writeFileSync(verifiedTarget, content, { mode: 0o600, flag: 'wx' })
    chmodSync(verifiedTarget, 0o600)
  }
}

function isAllowedGoogleCrxHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === '' || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    return false
  }
  return host.endsWith('.google.com') || host.endsWith('.googleusercontent.com')
}

function assertAllowedGoogleDownloadUrl(url: URL): void {
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') {
    throw new Error('Only credential-free HTTPS URLs are allowed for extension downloads')
  }
  if (!isAllowedGoogleCrxHost(url.hostname)) {
    throw new Error('Extension download host must match *.google.com or *.googleusercontent.com')
  }
}

/**
 * Downloads a CRX3 extension package from Google's update endpoint over strict HTTPS with manual
 * redirect checking (max 5 hops, Google-owned hosts only), a single total timeout budget, and a
 * streaming 50 MB size cap.
 */
export async function downloadCrx(
  extensionId: string,
  chromeVersion: string,
  options?: DownloadCrxOptions,
): Promise<Buffer> {
  if (!isExtensionId(extensionId)) {
    throw new Error('Invalid Chrome extension ID')
  }
  const prodVersion = CHROME_VERSION_PATTERN.test(chromeVersion) ? chromeVersion : '130.0.0.0'
  const fetchImpl = options?.fetchImpl ?? fetch
  const maxBytes = options?.maxBytes ?? MAX_CRX_DOWNLOAD_BYTES
  const timeoutMs = options?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS
  const signal = AbortSignal.timeout(timeoutMs)

  let currentUrl = new URL(
    `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(prodVersion)}&acceptformat=crx3&x=id%3D${extensionId}%26uc`,
  )

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertAllowedGoogleDownloadUrl(currentUrl)
    const response = await fetchImpl(currentUrl.href, {
      redirect: 'manual',
      signal,
    })

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      await response.body?.cancel().catch(() => undefined)
      if (hop === MAX_REDIRECTS) {
        throw new Error('CRX download exceeded maximum redirect limit')
      }
      const location = response.headers.get('location')
      if (location === null || location.trim() === '') {
        throw new Error('CRX download redirect is missing Location header')
      }
      let nextUrl: URL
      try {
        nextUrl = new URL(location, currentUrl)
      } catch {
        throw new Error('CRX download redirect returned an invalid URL')
      }
      assertAllowedGoogleDownloadUrl(nextUrl)
      currentUrl = nextUrl
      continue
    }

    if (response.status === 204) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('Extension is not available from Chrome Web Store')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`CRX download failed with HTTP ${response.status}`)
    }

    const declaredLengthHeader = response.headers.get('content-length')
    if (declaredLengthHeader !== null) {
      const declaredLength = Number.parseInt(declaredLengthHeader, 10)
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error('CRX download exceeds maximum allowed size')
      }
    }

    if (response.body === null) {
      throw new Error('CRX download returned an empty response body')
    }

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      for (;;) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined)
          throw new Error('CRX download timed out')
        }
        const { done, value } = await reader.read()
        if (done) break
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error('CRX download exceeds maximum allowed size')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks, totalBytes)
  }

  throw new Error('CRX download exceeded maximum redirect limit')
}

export function verifyManifestKey(rawKey: unknown, expectedExtensionId: string): void {
  if (rawKey === undefined) return
  if (typeof rawKey !== 'string') {
    throw new Error('Extension manifest.key is invalid')
  }
  const compact = rawKey.replace(/\s+/g, '')
  if (compact === '' || compact.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new Error('Extension manifest.key is invalid')
  }
  const derBytes = Buffer.from(compact, 'base64')
  if (
    derBytes.length === 0 ||
    derBytes.toString('base64').replace(/=+$/, '') !== compact.replace(/=+$/, '')
  ) {
    throw new Error('Extension manifest.key is invalid')
  }
  try {
    createPublicKey({ key: derBytes, format: 'der', type: 'spki' })
  } catch {
    throw new Error('Extension manifest.key is not a valid DER SPKI public key')
  }
  if (publicKeyToExtensionId(derBytes) !== expectedExtensionId) {
    throw new Error('Extension manifest.key does not match expected extension ID')
  }
}

/**
 * Verifies CRX3 cryptographic signature, safely extracts into a private staging directory,
 * validates `manifest.json`, `manifest.version`, and optional `manifest.key`, and atomically
 * installs into `<storeDir>/<extensionId>/<version>_0` via backup swap on reinstall.
 */
export function installVerifiedCrx(
  storeDir: string,
  extensionId: string,
  crxBytes: Buffer,
  limits?: ExtractZipLimits,
  requiredPublisherKeyHash?: Buffer,
): InstalledCrxResult {
  if (!isExtensionId(extensionId)) {
    throw new Error('Invalid Chrome extension ID')
  }
  const zipBytes = verifyCrx3(crxBytes, extensionId, requiredPublisherKeyHash)

  mkdirSync(storeDir, { recursive: true, mode: 0o700 })
  chmodSync(storeDir, 0o700)
  const realStoreDir = realpathSync(storeDir)

  const stagingDir = mkdtempSync(join(realStoreDir, '.staging-'))
  chmodSync(stagingDir, 0o700)
  let moved = false
  let realExtRoot: string | null = null
  try {
    extractZipSafely(zipBytes, stagingDir, limits)

    const manifestPath = resolveInside(stagingDir, 'manifest.json')
    if (manifestPath === null) {
      throw new Error('Extension archive is missing manifest.json')
    }
    const rawManifest = readBoundedJson(manifestPath, MAX_EXTENSION_JSON_BYTES)
    if (typeof rawManifest !== 'object' || rawManifest === null || Array.isArray(rawManifest)) {
      throw new Error('Extension manifest.json is invalid')
    }
    const holder: { name?: unknown; version?: unknown; key?: unknown } = rawManifest
    if (typeof holder.name !== 'string' || holder.name.trim() === '') {
      throw new Error('Extension manifest.json is missing name')
    }
    if (typeof holder.version !== 'string' || !MANIFEST_VERSION_PATTERN.test(holder.version)) {
      throw new Error('Extension manifest.version is invalid')
    }
    verifyManifestKey(holder.key, extensionId)
    const version = holder.version

    const extRoot = join(realStoreDir, extensionId)
    if (dirname(extRoot) !== realStoreDir) {
      throw new Error('Extension storage directory escaped store root')
    }
    let extRootStat: ReturnType<typeof lstatSync> | null = null
    try {
      extRootStat = lstatSync(extRoot)
    } catch (error: unknown) {
      if (!isEnoentError(error)) throw error
    }
    if (extRootStat === null) {
      mkdirSync(extRoot, { mode: 0o700 })
    } else if (extRootStat.isSymbolicLink() || !extRootStat.isDirectory()) {
      throw new Error('Extension storage directory is not a regular directory')
    }
    chmodSync(extRoot, 0o700)
    realExtRoot = realpathSync(extRoot)
    if (
      realExtRoot !== extRoot ||
      dirname(realExtRoot) !== realStoreDir ||
      !realExtRoot.startsWith(`${realStoreDir}${sep}`)
    ) {
      throw new Error('Extension storage directory escaped store root')
    }

    const versionDirName = `${version}_0`
    const targetDir = join(realExtRoot, versionDirName)
    if (dirname(targetDir) !== realExtRoot) {
      throw new Error('Extension version directory escaped extension root')
    }

    chmodSync(stagingDir, 0o700)

    let backupDir: string | null = null
    let targetStat: ReturnType<typeof lstatSync> | null = null
    try {
      targetStat = lstatSync(targetDir)
    } catch (error: unknown) {
      if (!isEnoentError(error)) throw error
    }
    if (targetStat !== null) {
      if (targetStat.isSymbolicLink()) {
        unlinkSync(targetDir)
      } else {
        backupDir = join(realExtRoot, `.backup-${versionDirName}-${randomBytes(6).toString('hex')}`)
        renameSync(targetDir, backupDir)
      }
    }

    try {
      renameSync(stagingDir, targetDir)
      moved = true
    } catch (error: unknown) {
      if (backupDir !== null) {
        try {
          renameSync(backupDir, targetDir)
        } catch {
          // Best-effort restore if atomic swap failed.
        }
      }
      throw error
    }

    if (backupDir !== null) {
      rmSync(backupDir, { recursive: true, force: true })
    }
    return { id: extensionId, version, path: targetDir }
  } finally {
    if (!moved) {
      rmSync(stagingDir, { recursive: true, force: true })
      if (realExtRoot !== null) {
        try {
          if (readdirSync(realExtRoot).length === 0) {
            rmdirSync(realExtRoot)
          }
        } catch {
          // Ignore cleanup errors when extension directory is non-empty or already removed.
        }
      }
    }
  }
}

/** Downloads, cryptographically verifies, and atomically installs a Chrome Web Store extension. */
export async function installStoreExtension(params: {
  storeDir: string
  extensionId: string
  chromeVersion: string
  downloadOptions?: DownloadCrxOptions
  requiredPublisherKeyHash?: Buffer | null
}): Promise<InstalledCrxResult> {
  const crxBytes = await downloadCrx(
    params.extensionId,
    params.chromeVersion,
    params.downloadOptions,
  )
  const publisherKeyHash =
    params.requiredPublisherKeyHash === null
      ? undefined
      : (params.requiredPublisherKeyHash ?? CHROME_WEB_STORE_PUBLISHER_KEY_HASH)
  return installVerifiedCrx(
    params.storeDir,
    params.extensionId,
    crxBytes,
    undefined,
    publisherKeyHash,
  )
}

/** Safely deletes `<storeDir>/<id>` after validating `id` and `realpathSync` containment. */
export function removeStoredExtension(storeDir: string, id: string): boolean {
  if (!isExtensionId(id) || !existsSync(storeDir)) return false
  let realStore: string
  try {
    realStore = realpathSync(storeDir)
  } catch {
    return false
  }
  const candidate = join(realStore, id)
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(candidate)
  } catch {
    return false
  }
  if (stat.isSymbolicLink()) {
    unlinkSync(candidate)
    return true
  }
  let realCandidate: string
  try {
    realCandidate = realpathSync(candidate)
  } catch {
    return false
  }
  if (dirname(realCandidate) !== realStore || !realCandidate.startsWith(`${realStore}${sep}`)) {
    return false
  }
  rmSync(realCandidate, { recursive: true, force: true })
  return true
}

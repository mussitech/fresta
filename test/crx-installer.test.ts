import assert from 'node:assert/strict'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import {
  crxIdToExtensionId,
  downloadCrx,
  extractZipSafely,
  installVerifiedCrx,
  publicKeyToExtensionId,
  removeStoredExtension,
  verifyCrx3,
} from '../src/main/crx-installer.ts'

interface ZipEntryInput {
  name: string
  data: Buffer
  method?: 0 | 8
  externalAttrs?: number
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  let remaining = value
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80)
    remaining = Math.floor(remaining / 128)
  }
  bytes.push(remaining)
  return Buffer.from(bytes)
}

function protoBytesField(fieldNumber: number, payload: Uint8Array): Buffer {
  const tag = encodeVarint(fieldNumber * 8 + 2)
  const len = encodeVarint(payload.length)
  return Buffer.concat([tag, len, payload])
}

function buildZip(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const method = entry.method ?? 8
    const compressed = method === 8 ? deflateRawSync(entry.data) : entry.data
    const entryCrc = crc32(entry.data)
    const externalAttrs = entry.externalAttrs ?? 0o100644 << 16

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(entryCrc >>> 0, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)

    localParts.push(local, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(entryCrc >>> 0, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(externalAttrs >>> 0, 38)
    central.writeUInt32LE(offset, 42)

    centralParts.push(central, nameBuf)
    offset += local.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function createSignedCrx3(
  zipBytes: Buffer,
  options?: { withPublisherKey?: boolean },
): {
  crxBytes: Buffer
  extensionId: string
  publicKeyDer: Buffer
  publisherKeyHash?: Buffer
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' })
  const crxId = createHash('sha256').update(publicKeyDer).digest().subarray(0, 16)
  const extensionId = crxIdToExtensionId(crxId)
  assert.equal(publicKeyToExtensionId(publicKeyDer), extensionId)

  const signedHeaderData = protoBytesField(1, crxId)
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32LE(signedHeaderData.length, 0)

  const signer = createSign('RSA-SHA256')
  signer.update(Buffer.from('CRX3 SignedData\x00', 'ascii'))
  signer.update(lenBuf)
  signer.update(signedHeaderData)
  signer.update(zipBytes)
  const signature = signer.sign(privateKey)

  const rsaProof = Buffer.concat([protoBytesField(1, publicKeyDer), protoBytesField(2, signature)])
  const headerParts: Buffer[] = [protoBytesField(2, rsaProof)]

  let publisherKeyHash: Buffer | undefined
  if (options?.withPublisherKey) {
    const pubEc = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const pubEcDer = pubEc.publicKey.export({ type: 'spki', format: 'der' })
    publisherKeyHash = createHash('sha256').update(pubEcDer).digest()
    const ecSigner = createSign('SHA256')
    ecSigner.update(Buffer.from('CRX3 SignedData\x00', 'ascii'))
    ecSigner.update(lenBuf)
    ecSigner.update(signedHeaderData)
    ecSigner.update(zipBytes)
    const ecSig = ecSigner.sign(pubEc.privateKey)
    const ecProof = Buffer.concat([protoBytesField(1, pubEcDer), protoBytesField(2, ecSig)])
    headerParts.push(protoBytesField(3, ecProof))
  }

  headerParts.push(protoBytesField(10000, signedHeaderData))
  const crxHeader = Buffer.concat(headerParts)

  const preamble = Buffer.alloc(12)
  preamble.write('Cr24', 0, 'ascii')
  preamble.writeUInt32LE(3, 4)
  preamble.writeUInt32LE(crxHeader.length, 8)

  return {
    crxBytes: Buffer.concat([preamble, crxHeader, zipBytes]),
    extensionId,
    publicKeyDer,
    ...(publisherKeyHash !== undefined ? { publisherKeyHash } : {}),
  }
}

test('installVerifiedCrx verifies RSA-SHA256 CRX3, writes 0o700/0o600 permissions, and removeStoredExtension cleans up safely', () => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-crx-ok-'))
  try {
    const storeDir = join(root, 'Extensions')
    const zip = buildZip([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({ manifest_version: 3, name: 'Signed Helper', version: '2.1.4' }),
        ),
      },
      { name: 'scripts/bg.js', data: Buffer.from('console.log("ok")') },
    ])
    const { crxBytes, extensionId } = createSignedCrx3(zip)

    const installed = installVerifiedCrx(storeDir, extensionId, crxBytes)
    assert.equal(installed.id, extensionId)
    assert.equal(installed.version, '2.1.4')
    assert.equal(existsSync(join(installed.path, 'manifest.json')), true)
    assert.equal(readFileSync(join(installed.path, 'scripts/bg.js'), 'utf8'), 'console.log("ok")')

    if (process.platform !== 'win32') {
      assert.equal(statSync(storeDir).mode & 0o777, 0o700)
      assert.equal(statSync(installed.path).mode & 0o777, 0o700)
      assert.equal(statSync(join(installed.path, 'scripts')).mode & 0o777, 0o700)
      assert.equal(statSync(join(installed.path, 'manifest.json')).mode & 0o777, 0o600)
      assert.equal(statSync(join(installed.path, 'scripts/bg.js')).mode & 0o777, 0o600)
    }

    assert.equal(removeStoredExtension(storeDir, '../escape'), false)
    assert.equal(removeStoredExtension(storeDir, extensionId), true)
    assert.equal(existsSync(join(storeDir, extensionId)), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('verifyCrx3 rejects tampered ZIP payloads and mismatched extension IDs', () => {
  const zip = buildZip([
    {
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Test', version: '1.0' })),
    },
  ])
  const { crxBytes, extensionId } = createSignedCrx3(zip)

  const tampered = Buffer.from(crxBytes)
  const lastIndex = tampered.length - 1
  tampered[lastIndex] = (tampered[lastIndex] ?? 0) ^ 0xff
  assert.throws(() => verifyCrx3(tampered, extensionId), /signature verification failed/i)

  const wrongId = extensionId === 'a'.repeat(32) ? 'b'.repeat(32) : 'a'.repeat(32)
  assert.throws(() => verifyCrx3(crxBytes, wrongId), /does not match/i)
})

test('installVerifiedCrx rejects manifest.version path traversal, Zip Slip, symlinks, and zip bombs', () => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-crx-attacks-'))
  try {
    const storeDir = join(root, 'Extensions')

    // 1. manifest.version path traversal
    const badVersionZip = buildZip([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({ manifest_version: 3, name: 'Bad', version: '../../../evil' }),
        ),
      },
    ])
    const badVersion = createSignedCrx3(badVersionZip)
    assert.throws(
      () => installVerifiedCrx(storeDir, badVersion.extensionId, badVersion.crxBytes),
      /manifest\.version is invalid/i,
    )

    // 2. Zip Slip ../escape
    const zipSlip = buildZip([
      { name: '../escape.txt', data: Buffer.from('owned') },
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Slip', version: '1.0' })),
      },
    ])
    const slipCrx = createSignedCrx3(zipSlip)
    assert.throws(
      () => installVerifiedCrx(storeDir, slipCrx.extensionId, slipCrx.crxBytes),
      /Unsafe ZIP entry segment/i,
    )
    assert.equal(existsSync(join(root, 'escape.txt')), false)

    // 3. Symlink entry inside ZIP
    const symlinkZip = buildZip([
      {
        name: 'evil-link',
        data: Buffer.from('/etc/passwd'),
        method: 0,
        externalAttrs: (0o120777 << 16) >>> 0,
      },
    ])
    assert.throws(() => {
      extractZipSafely(symlinkZip, join(root, 'symlink-out'))
    }, /Symlinks inside extension ZIP archives are forbidden/i)

    // 4. Zip bomb exceeding max uncompressed byte cap
    const bigZeroPayload = Buffer.alloc(2 * 1024 * 1024, 0x41)
    const bombZip = buildZip([
      { name: 'bomb.bin', data: bigZeroPayload, method: 8 },
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Bomb', version: '1.0' })),
      },
    ])
    const bombCrx = createSignedCrx3(bombZip)
    assert.throws(
      () =>
        installVerifiedCrx(storeDir, bombCrx.extensionId, bombCrx.crxBytes, {
          maxUncompressedBytes: 512 * 1024,
        }),
      /maximum uncompressed size limit/i,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('downloadCrx enforces HTTPS-only redirects and byte cap', async () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop'
  const downgradeFetch: typeof fetch = () =>
    Promise.resolve(
      new Response(null, {
        status: 302,
        headers: { location: 'http://insecure.example.test/ext.crx' },
      }),
    )
  await assert.rejects(
    downloadCrx(id, '130.0.0.0', { fetchImpl: downgradeFetch }),
    /HTTPS URLs are allowed/i,
  )

  const hugeFetch: typeof fetch = () =>
    Promise.resolve(
      new Response(Buffer.alloc(2048, 0x58), {
        status: 200,
      }),
    )
  await assert.rejects(
    downloadCrx(id, '130.0.0.0', { fetchImpl: hugeFetch, maxBytes: 1024 }),
    /maximum allowed size/i,
  )

  const nonGoogleRedirectFetch: typeof fetch = () =>
    Promise.resolve(
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.test/ext.crx' },
      }),
    )
  await assert.rejects(
    downloadCrx(id, '130.0.0.0', { fetchImpl: nonGoogleRedirectFetch }),
    /google\.com|googleusercontent\.com/i,
  )

  let hops = 0
  const googleRedirectFetch: typeof fetch = (input) => {
    hops += 1
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (hops === 1) {
      assert.equal(new URL(url).hostname, 'clients2.google.com')
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: 'https://clients2.googleusercontent.com/crx/blobs/test.crx' },
        }),
      )
    }
    assert.equal(new URL(url).hostname, 'clients2.googleusercontent.com')
    return Promise.resolve(new Response(Buffer.from('ok'), { status: 200 }))
  }
  const downloaded = await downloadCrx(id, '130.0.0.0', { fetchImpl: googleRedirectFetch })
  assert.equal(downloaded.toString('utf8'), 'ok')
})

test('extractZipSafely handles empty deflated files and rejects LFH vs CD mismatches', () => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-crx-zip-'))
  try {
    const emptyDeflatedZip = buildZip([
      { name: 'empty.txt', data: Buffer.alloc(0), method: 8 },
      { name: 'nonempty.txt', data: Buffer.from('hello'), method: 8 },
    ])
    const outDir = join(root, 'out')
    extractZipSafely(emptyDeflatedZip, outDir)
    assert.equal(readFileSync(join(outDir, 'empty.txt')).length, 0)
    assert.equal(readFileSync(join(outDir, 'nonempty.txt'), 'utf8'), 'hello')

    // Tamper LFH filename while keeping CD filename intact
    const mismatchedZip = Buffer.from(
      buildZip([{ name: 'good.txt', data: Buffer.from('abc'), method: 0 }]),
    )
    mismatchedZip.write('evil', 30, 'utf8')
    assert.throws(() => {
      extractZipSafely(mismatchedZip, join(root, 'mismatch-out'))
    }, /local file header filename mismatch/i)

    // Set data-descriptor bit (0x0008) in both LFH and CD flags
    const dataDescZip = Buffer.from(
      buildZip([{ name: 'flag.txt', data: Buffer.from('abc'), method: 0 }]),
    )
    dataDescZip.writeUInt16LE(0x0008, 6)
    assert.throws(() => {
      extractZipSafely(dataDescZip, join(root, 'dd-out'))
    }, /data descriptors are not supported/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('installVerifiedCrx rejects mismatched manifest.key, verifies optional publisher key, and atomically swaps reinstalls', () => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-crx-key-'))
  try {
    const storeDir = join(root, 'Extensions')
    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({
      type: 'spki',
      format: 'der',
    })

    // Mismatched manifest.key rejected (prevents extension ID impersonation)
    const spoofedKeyZip = buildZip([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            manifest_version: 3,
            name: 'Impersonator',
            version: '1.0.0',
            key: otherKey.toString('base64'),
          }),
        ),
      },
    ])
    const spoofedCrx = createSignedCrx3(spoofedKeyZip)
    assert.throws(
      () => installVerifiedCrx(storeDir, spoofedCrx.extensionId, spoofedCrx.crxBytes),
      /manifest\.key does not match/i,
    )

    // Matching publisher proof passes; missing publisher proof fails
    const validZip = buildZip([
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Pub', version: '1.0.0' })),
      },
      { name: 'v.txt', data: Buffer.from('v1') },
    ])
    const signedWithPub = createSignedCrx3(validZip, { withPublisherKey: true })
    assert.notEqual(signedWithPub.publisherKeyHash, undefined)
    const first = installVerifiedCrx(
      storeDir,
      signedWithPub.extensionId,
      signedWithPub.crxBytes,
      undefined,
      signedWithPub.publisherKeyHash,
    )
    assert.equal(readFileSync(join(first.path, 'v.txt'), 'utf8'), 'v1')

    const wrongPubHash = Buffer.alloc(32, 0xaa)
    assert.throws(
      () => verifyCrx3(signedWithPub.crxBytes, signedWithPub.extensionId, wrongPubHash),
      /publisher signature verification failed/i,
    )

    // Reinstalling same version atomically swaps directory contents
    const reinstalled = installVerifiedCrx(
      storeDir,
      signedWithPub.extensionId,
      signedWithPub.crxBytes,
    )
    assert.equal(reinstalled.path, first.path)
    assert.equal(readFileSync(join(reinstalled.path, 'v.txt'), 'utf8'), 'v1')

    // Internal symlink <storeDir>/<idA> -> <storeDir>/<idB> is rejected before resolution
    const otherZip = buildZip([
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Other', version: '1.0.0' })),
      },
    ])
    const otherCrx = createSignedCrx3(otherZip)
    symlinkSync(join(storeDir, signedWithPub.extensionId), join(storeDir, otherCrx.extensionId))
    assert.throws(
      () => installVerifiedCrx(storeDir, otherCrx.extensionId, otherCrx.crxBytes),
      /not a regular directory/i,
    )

    // Internal version symlink <extRoot>/1.0.0_0 -> <extRoot>/0.9.0_0 is unlinked without touching 0.9.0_0
    const prevDir = join(storeDir, signedWithPub.extensionId, '0.9.0_0')
    mkdirSync(prevDir, { recursive: true })
    writeFileSync(join(prevDir, 'keep.txt'), 'keep')
    rmSync(first.path, { recursive: true, force: true })
    symlinkSync(prevDir, first.path)
    const replaced = installVerifiedCrx(storeDir, signedWithPub.extensionId, signedWithPub.crxBytes)
    assert.equal(lstatSync(replaced.path).isSymbolicLink(), false)
    assert.equal(readFileSync(join(prevDir, 'keep.txt'), 'utf8'), 'keep')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

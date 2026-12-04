import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { blobAad, box, cleanName, formatSize, keyFrom, namesAad, openBlob, openNames, sealFiles, unbox } from './files'
import { fromB64, toB64 } from './seal'

const enc8 = new TextEncoder()
const REF = 'vectorRefVectorRef_-01'

// Shared with mac/Sources/Files.swift (`Pingme --selftest-crypto`). Fixed key and nonces, test only.
// Regenerate by hand: PINGME_EMIT_FILE_VECTORS=1 npx vitest run src/lib/files.test.ts
const vectorsPath = resolve(__dirname, '../../../shared/files-vectors.json')

type Vectors = {
  _comment: string
  ref: string
  key: string
  blob: { nonce: string; files: { name: string; data: string }[]; sealed: string }
  names: { nonce: string; json: string; sealed: string }
}

async function makeVectors(): Promise<Vectors> {
  const key = Uint8Array.from({ length: 32 }, (_, i) => i)
  const files = [
    { name: 'notes.txt', data: enc8.encode('hello pingme files\n') },
    { name: 'Příloha ✓.md', data: enc8.encode('# second\n') },
  ]
  const plain = new Uint8Array([...files[0].data, ...files[1].data])
  const blobNonce = Uint8Array.from({ length: 12 }, (_, i) => 0xa0 + i)
  const namesNonce = Uint8Array.from({ length: 12 }, (_, i) => 0xb0 + i)
  const json = JSON.stringify(files.map((f) => ({ name: f.name, size: f.data.length })))
  return {
    _comment:
      'Test-only vectors for pingme files v1 (web/src/lib/files.ts and mac/Sources/Files.swift). Fixed key and nonces: never use them for real files. Regenerate only by hand: PINGME_EMIT_FILE_VECTORS=1 npx vitest run src/lib/files.test.ts',
    ref: REF,
    key: toB64(key),
    blob: {
      nonce: toB64(blobNonce),
      files: files.map((f) => ({ name: f.name, data: toB64(f.data) })),
      sealed: toB64(await box(key, plain, blobAad(REF), blobNonce)),
    },
    names: { nonce: toB64(namesNonce), json, sealed: toB64(await box(key, enc8.encode(json), namesAad(REF), namesNonce)) },
  }
}

describe('files crypto', () => {
  test('round trip: seal, open names, open blob', async () => {
    const a = enc8.encode('first file')
    const b = new Uint8Array(70_000).map((_, i) => i % 251)
    const s = await sealFiles(REF, [
      { name: 'a.txt', bytes: a },
      { name: '../../evil/b.bin', bytes: b },
    ])
    expect(s.entries).toEqual([
      { name: 'a.txt', size: a.length },
      { name: 'b.bin', size: b.length },
    ])
    expect(s.blob.length).toBe(a.length + b.length + 28)
    const key = keyFrom(s.keyB64)
    const entries = await openNames(key, s.names, REF)
    expect(entries).toEqual(s.entries)
    const [x, y] = await openBlob(key, s.blob, REF, entries)
    expect(Array.from(x)).toEqual(Array.from(a))
    expect(Array.from(y)).toEqual(Array.from(b))
  })

  test('a fresh key and nonce every time', async () => {
    const f = [{ name: 'a', bytes: enc8.encode('same') }]
    const one = await sealFiles(REF, f)
    const two = await sealFiles(REF, f)
    expect(one.keyB64).not.toBe(two.keyB64)
    expect(toB64(one.blob.slice(0, 12))).not.toBe(toB64(two.blob.slice(0, 12)))
  })

  test('another ref, another key, a changed byte or wrong sizes do not open', async () => {
    const s = await sealFiles(REF, [{ name: 'a', bytes: enc8.encode('secret') }])
    await expect(openBlob(s.key, s.blob, 'otherRefOtherRefOther0', s.entries)).rejects.toThrow()
    await expect(openNames(crypto.getRandomValues(new Uint8Array(32)), s.names, REF)).rejects.toThrow()
    const bent = s.blob.slice()
    bent[20] ^= 1
    await expect(openBlob(s.key, bent, REF, s.entries)).rejects.toThrow()
    await expect(openBlob(s.key, s.blob, REF, [{ name: 'a', size: 5 }])).rejects.toThrow('sizes do not match')
    // A names box is not a blob box: the AAD differs.
    await expect(unbox(s.key, fromB64(s.names), blobAad(REF))).rejects.toThrow()
  })

  test('limits', async () => {
    await expect(sealFiles(REF, [])).rejects.toThrow()
    const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `${i}`, bytes: new Uint8Array(1) }))
    await expect(sealFiles(REF, eleven)).rejects.toThrow()
    await expect(sealFiles(REF, [{ name: 'big', bytes: new Uint8Array(10 * 1024 * 1024 + 1) }])).rejects.toThrow('too large')
  })

  test('clean names', () => {
    expect(cleanName('../../etc/passwd')).toBe('passwd')
    expect(cleanName('C:\\Users\\x\\report.pdf')).toBe('report.pdf')
    expect(cleanName('.env')).toBe('env')
    expect(cleanName('a\u0000b\u202e\nc.txt')).toBe('abc.txt')
    expect(cleanName('   ')).toBe('file')
    expect(cleanName('x'.repeat(200) + '.pdf')).toBe('x'.repeat(116) + '.pdf')
    expect(cleanName('Příloha ✓.md')).toBe('Příloha ✓.md')
  })

  test('sizes for people', () => {
    expect(formatSize(12)).toBe('12 B')
    expect(formatSize(820_000)).toBe('820 KB')
    expect(formatSize(3_400_000)).toBe('3.4 MB')
    expect(formatSize(10_485_760)).toBe('10 MB')
  })

  test('shared vectors: the Mac opens what the web seals and the other way round', async () => {
    const made = await makeVectors()
    if (process.env.PINGME_EMIT_FILE_VECTORS || !existsSync(vectorsPath)) {
      writeFileSync(vectorsPath, JSON.stringify(made, null, 2) + '\n')
    }
    const v = JSON.parse(readFileSync(vectorsPath, 'utf8')) as Vectors
    expect(v).toEqual(made)
    const key = keyFrom(v.key)
    const entries = await openNames(key, v.names.sealed, v.ref)
    const parts = await openBlob(key, fromB64(v.blob.sealed), v.ref, entries)
    expect(parts.map((p) => toB64(p))).toEqual(v.blob.files.map((f) => f.data))
    expect(entries.map((e) => e.name)).toEqual(v.blob.files.map((f) => f.name))
  })
})

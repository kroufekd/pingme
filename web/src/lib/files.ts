// Files sent with a ping, end-to-end encrypted. The server only stores one sealed blob per ping.
//
// Per ping a random 32-byte file key. box() = ChaCha20-Poly1305 with a random 12-byte nonce,
// output nonce | ciphertext | tag (CryptoKit's ChaChaPoly "combined" layout).
//   blob  = box(key, every file's bytes one after another, "pingme files v1|blob|<ref>")
//   names = base64 of box(key, UTF-8 JSON [{"name","size"}], "pingme files v1|names|<ref>")
// The key itself goes in HPKE envelopes (seal.ts, kind "files", plaintext: the key as base64).
// The Mac twin is mac/Sources/Files.swift; shared/files-vectors.json proves both sides agree.

import { Chacha20Poly1305 } from '@hpke/chacha20poly1305'
import { SealError, fromB64, toB64 } from './seal'

export const FILES_INFO = 'pingme files v1'
/** Per ping: at most 10 files and 10 MB together (the server takes 10 MB plus nonce and tag). */
export const MAX_FILES = 10
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_NAME = 120

export type FileEntry = { name: string; size: number }

const NONCE = 12
const TAG = 16
const enc8 = new TextEncoder()
const aead = new Chacha20Poly1305()

export const blobAad = (ref: string) => enc8.encode(`${FILES_INFO}|blob|${ref}`)
export const namesAad = (ref: string) => enc8.encode(`${FILES_INFO}|names|${ref}`)

/** Seals with a fresh random nonce (or the given one, only for the shared vectors). */
export async function box(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array, nonce?: Uint8Array): Promise<Uint8Array> {
  if (key.length !== 32) throw new SealError('file key must be 32 bytes')
  const n = nonce ?? crypto.getRandomValues(new Uint8Array(NONCE))
  if (n.length !== NONCE) throw new SealError('nonce must be 12 bytes')
  const ct = new Uint8Array(await aead.createEncryptionContext(key).seal(n.slice(), plaintext.slice(), aad.slice()))
  const out = new Uint8Array(NONCE + ct.length)
  out.set(n)
  out.set(ct, NONCE)
  return out
}

/** Opens box() output. Throws on a wrong key, wrong AAD or any change. */
export async function unbox(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  if (key.length !== 32 || sealed.length < NONCE + TAG) throw new SealError('cannot open')
  try {
    return new Uint8Array(
      await aead.createEncryptionContext(key).open(sealed.slice(0, NONCE), sealed.slice(NONCE), aad.slice()),
    )
  } catch {
    throw new SealError('cannot open')
  }
}

/**
 * A file name safe to show and to save: the last path part, no control characters, direction
 * marks or path separators, no leading dots, at most MAX_NAME characters. Never empty.
 */
export function cleanName(raw: string): string {
  const last = raw.split(/[/\\]/).pop() ?? ''
  let s = Array.from(last.normalize('NFC'))
    .filter((c) => {
      const code = c.codePointAt(0)!
      // Control characters, and the direction marks that can make "gpj.exe" read as "exe.jpg".
      const bidi = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0x200e || code === 0x200f
      return code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0) && !bidi && c !== ':'
    })
    .join('')
    .trim()
    .replace(/^\.+/, '')
  if (Array.from(s).length > MAX_NAME) {
    const dot = s.lastIndexOf('.')
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : ''
    s = Array.from(s.slice(0, s.length - ext.length)).slice(0, MAX_NAME - ext.length).join('') + ext
  }
  return s || 'file'
}

export type SealedFiles = { key: Uint8Array; keyB64: string; blob: Uint8Array; names: string; entries: FileEntry[] }

/** Seals the files of one ping under a new random key. */
export async function sealFiles(ref: string, files: { name: string; bytes: Uint8Array }[]): Promise<SealedFiles> {
  if (files.length < 1 || files.length > MAX_FILES) throw new SealError(`1 to ${MAX_FILES} files`)
  const total = files.reduce((n, f) => n + f.bytes.length, 0)
  if (total > MAX_FILE_BYTES) throw new SealError('files too large')
  const plain = new Uint8Array(total)
  let at = 0
  for (const f of files) {
    plain.set(f.bytes, at)
    at += f.bytes.length
  }
  const key = crypto.getRandomValues(new Uint8Array(32))
  const entries = files.map((f) => ({ name: cleanName(f.name), size: f.bytes.length }))
  const blob = await box(key, plain, blobAad(ref))
  const names = toB64(await box(key, enc8.encode(JSON.stringify(entries)), namesAad(ref)))
  return { key, keyB64: toB64(key), blob, names, entries }
}

/** The file key from its opened HPKE envelope (base64 of 32 bytes). */
export function keyFrom(b64: string): Uint8Array {
  const k = fromB64(b64.trim(), 'file key')
  if (k.length !== 32) throw new SealError('file key must be 32 bytes')
  return k
}

/** Opens and checks the list of names: 1 to 10 entries, clean names, whole sizes. */
export async function openNames(key: Uint8Array, names: string, ref: string): Promise<FileEntry[]> {
  const plain = await unbox(key, fromB64(names, 'names'), namesAad(ref))
  let list: unknown
  try {
    list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
  } catch {
    throw new SealError('names are not JSON')
  }
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_FILES) throw new SealError('bad names')
  return list.map((e) => {
    const o = e as { name?: unknown; size?: unknown }
    if (typeof o?.name !== 'string' || typeof o.size !== 'number' || !Number.isSafeInteger(o.size) || o.size < 0) {
      throw new SealError('bad names')
    }
    return { name: cleanName(o.name), size: o.size }
  })
}

/** Opens the blob and cuts it into the files of `entries`. The sizes must add up exactly. */
export async function openBlob(key: Uint8Array, blob: Uint8Array, ref: string, entries: FileEntry[]): Promise<Uint8Array[]> {
  const plain = await unbox(key, blob, blobAad(ref))
  const total = entries.reduce((n, e) => n + e.size, 0)
  if (total !== plain.length) throw new SealError('sizes do not match')
  const out: Uint8Array[] = []
  let at = 0
  for (const e of entries) {
    out.push(plain.slice(at, at + e.size))
    at += e.size
  }
  return out
}

/** "3.4 MB", "820 KB", "12 B". */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1000 * 1000) return `${Math.max(1, Math.round(bytes / 1000))} KB`
  const mb = bytes / (1000 * 1000)
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

// @vitest-environment edge-runtime
import { convexTest } from "convex-test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { api, internal } from "./_generated/api"
import type { Id } from "./_generated/dataModel"
import { HOUR, sha256Hex } from "./model"
import { FILE_DAY_BYTES, MAX_BLOB, pairCode, removeMember } from "./network"
import schema from "./schema"
import { PAIR_INFO, generateKeyPair, openWithInfo, pairTokenAad } from "../src/lib/seal"

// Files of a ping: one encrypted blob per ping (docs/device-api.md, "Files"). The server never
// decrypts, so random bytes stand in for the sealed blob, names and keys.

const modules = import.meta.glob("./**/*.*s")

beforeEach(() => {
  delete process.env.OWNER_EMAIL
  delete process.env.WEB_URL
})

afterEach(() => {
  vi.useRealTimers()
})

type T = ReturnType<typeof convexTest>
type As = ReturnType<T["withIdentity"]>
type Env = { deviceId: string; enc: string; ct: string }

const setup = () => convexTest(schema, modules)

function bytes(n: number) {
  const b = new Uint8Array(n)
  crypto.getRandomValues(b.subarray(0, Math.min(n, 65536)))
  return b
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const key = () => b64(bytes(32))
const newRef = () => b64url(bytes(16))
const seal = (ids: string[]): Env[] => ids.map((deviceId) => ({ deviceId, enc: key(), ct: b64(bytes(60)) }))
const names = () => b64(bytes(120))

async function member(t: T, name: string, email: string) {
  const userId = await t.run((ctx) => ctx.db.insert("users", { email, name, memberAt: Date.now() }))
  return { userId: userId as string, as: t.withIdentity({ subject: `${userId}|s-${name}` }) }
}

async function befriend(t: T, a: string, b: string) {
  const [x, y] = a < b ? [a, b] : [b, a]
  await t.run((ctx) => ctx.db.insert("contacts", { a: x as Id<"users">, b: y as Id<"users">, createdAt: Date.now() }))
}

function post(t: T, path: string, body: unknown) {
  return t.fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
}

async function pairMac(t: T, as: As, name: string) {
  const pairId = b64url(bytes(16))
  const secret = b64url(bytes(32))
  const secretHash = sha256Hex(secret)
  const { publicKey, privateKey } = await generateKeyPair()
  expect((await post(t, "/device/pair/start", { pairId, secretHash, publicKey, name })).status).toBe(200)
  expect(await as.mutation(api.devices.approvePairing, { pairId, secretHash, code: pairCode(pairId, publicKey) })).toEqual({ ok: true })
  const res = await post(t, "/device/pair/claim", { pairId, secret })
  const body = (await res.json()) as { sealedToken: { enc: string; ct: string }; deviceId: string; userId: string }
  const token = await openWithInfo(new TextEncoder().encode(PAIR_INFO), privateKey, body.sealedToken, pairTokenAad(pairId, body.userId))
  return { token, deviceId: body.deviceId }
}

async function registerWeb(as: As) {
  const r = await as.mutation(api.devices.registerWeb, { publicKey: key(), name: "Chrome" })
  if (!r.ok) throw new Error(r.error)
  return r.deviceId
}

function dev(t: T, token: string, method: "GET" | "POST", path: string, body?: unknown) {
  return t.fetch(path, {
    method,
    headers: { Authorization: `Device ${token}`, "Content-Type": "application/json" },
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
  })
}

async function devJson(t: T, token: string, method: "GET" | "POST", path: string, body?: unknown, status = 200) {
  const res = await dev(t, token, method, path, body)
  const json = (await res.json()) as any
  expect({ status: res.status, json }).toMatchObject({ status })
  return json
}

/** The Mac says it takes files. */
const syncFiles = (t: T, token: string) => devJson(t, token, "POST", "/device/sync", { caps: ["files"] })

function upload(t: T, token: string, ref: string, blob: Uint8Array) {
  return t.fetch(`/device/files?ref=${ref}`, {
    method: "POST",
    headers: { Authorization: `Device ${token}`, "Content-Type": "application/octet-stream" },
    body: blob as BlobPart,
  })
}

const blobs = (t: T) => t.run((ctx) => ctx.db.query("blobs").collect())
const stored = (t: T) => t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length)

/** Viki (Mac and browser) and Dominik (Mac) know each other; Cyril is a stranger with a Mac. */
async function network(t: T) {
  const D = await member(t, "Dominik", "dominik@example.com")
  const V = await member(t, "Viki", "viki@example.com")
  const C = await member(t, "Cyril", "cyril@example.com")
  await befriend(t, D.userId, V.userId)
  const dMac = await pairMac(t, D.as, "Dominikův Mac")
  const vMac = await pairMac(t, V.as, "Vikin Mac")
  const vWeb = await registerWeb(V.as)
  const cMac = await pairMac(t, C.as, "Cyrilův Mac")
  return { D, V, C, dMac, vMac, vWeb, cMac }
}

/** Viki's Mac uploads a blob and pings Dominik with it. */
async function sendWithFiles(t: T, n: Awaited<ReturnType<typeof network>>, blob = bytes(1000)) {
  const ref = newRef()
  expect((await upload(t, n.vMac.token, ref, blob)).status).toBe(200)
  const body = {
    ref,
    to: n.D.userId,
    envelopes: seal([n.dMac.deviceId]),
    titleEnvelopes: seal([n.vMac.deviceId, n.vWeb]),
    files: { names: names(), envelopes: seal([n.dMac.deviceId]), titleEnvelopes: seal([n.vMac.deviceId, n.vWeb]) },
  }
  const res = await devJson(t, n.vMac.token, "POST", "/device/send", body)
  expect(res).toEqual({ ok: true, ref })
  return { ref, blob, body }
}

describe("files", () => {
  test("happy path: upload, send, the target Mac sees and downloads it, done deletes it", async () => {
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    const { ref, blob, body } = await sendWithFiles(t, n)

    // The recipient's Mac gets size, names and only its own file key.
    const inbox = await devJson(t, n.dMac.token, "POST", "/device/sync", {})
    const item = inbox.messages.find((m: any) => m.ref === ref)
    expect(item.files).toEqual({
      size: 1000,
      names: body.files.names,
      envelope: { enc: body.files.envelopes[0].enc, ct: body.files.envelopes[0].ct },
    })

    // The sender's browser sees the files with its own key copy.
    const mine = await n.V.as.query(api.messages.mine, { deviceId: n.vWeb })
    if (mine.status !== "member") throw new Error(mine.status)
    const row = mine.rows.find((r) => r.ref === ref)!
    expect(row.files).toEqual({ size: 1000, names: body.files.names, key: { enc: body.files.titleEnvelopes[1].enc, ct: body.files.titleEnvelopes[1].ct } })

    const res = await dev(t, n.dMac.token, "GET", `/device/files?ref=${ref}`)
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(blob)

    expect(await stored(t)).toBe(1)
    expect(await devJson(t, n.dMac.token, "POST", "/device/files/done", { ref })).toEqual({ ok: true })
    expect(await blobs(t)).toEqual([])
    expect(await stored(t)).toBe(0)
    expect((await dev(t, n.dMac.token, "GET", `/device/files?ref=${ref}`)).status).toBe(404)
    await devJson(t, n.dMac.token, "POST", "/device/files/done", { ref }, 404)
  })

  test("a Mac that never said it takes files gets none: no-file-device", async () => {
    const t = setup()
    const n = await network(t)
    const ref = newRef()
    expect((await upload(t, n.vMac.token, ref, bytes(100))).status).toBe(200)
    const res = await devJson(
      t,
      n.vMac.token,
      "POST",
      "/device/send",
      {
        ref,
        to: n.D.userId,
        envelopes: seal([n.dMac.deviceId]),
        titleEnvelopes: [],
        files: { names: names(), envelopes: [], titleEnvelopes: [] },
      },
      409,
    )
    expect(res).toEqual({ ok: false, error: "no-file-device" })
    // The contact list tells senders which Macs take files.
    await syncFiles(t, n.dMac.token)
    const view = await n.V.as.query(api.contacts.list, {})
    if (view.status !== "member") throw new Error(view.status)
    expect(view.contacts.find((c) => c.userId === n.D.userId)!.devices).toEqual([
      expect.objectContaining({ deviceId: n.dMac.deviceId, kind: "mac", files: true }),
    ])
  })

  test("keys must go to exactly the Macs that take files; send without upload is no-file", async () => {
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    const ref = newRef()
    const base = { ref, to: n.D.userId, envelopes: seal([n.dMac.deviceId]), titleEnvelopes: [] }
    const files = { names: names(), envelopes: seal([n.dMac.deviceId]), titleEnvelopes: [] }
    expect(await devJson(t, n.vMac.token, "POST", "/device/send", { ...base, files }, 409)).toEqual({ ok: false, error: "no-file" })
    expect((await upload(t, n.vMac.token, ref, bytes(100))).status).toBe(200)
    const wrong = await devJson(t, n.vMac.token, "POST", "/device/send", { ...base, files: { ...files, envelopes: [] } }, 409)
    expect(wrong).toMatchObject({ ok: false, error: "stale-devices" })
    expect(wrong.devices).toEqual([expect.objectContaining({ deviceId: n.dMac.deviceId, files: true })])
    await devJson(t, n.vMac.token, "POST", "/device/send", { ...base, files: { ...files, names: "short" } }, 400)
    expect(await devJson(t, n.vMac.token, "POST", "/device/send", { ...base, files })).toEqual({ ok: true, ref })
  })

  test("only the target Macs download: not the sender, a stranger, a revoked or a later Mac", async () => {
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    const { ref } = await sendWithFiles(t, n)
    expect((await dev(t, n.vMac.token, "GET", `/device/files?ref=${ref}`)).status).toBe(404)
    expect((await dev(t, n.cMac.token, "GET", `/device/files?ref=${ref}`)).status).toBe(404)
    await devJson(t, n.cMac.token, "POST", "/device/files/done", { ref }, 404)
    // A Mac Dominik pairs after the ping was sent has no key and no access.
    const later = await pairMac(t, n.D.as, "Nový Mac")
    expect((await dev(t, later.token, "GET", `/device/files?ref=${ref}`)).status).toBe(404)
    expect((await dev(t, "x".repeat(43), "GET", `/device/files?ref=${ref}`)).status).toBe(401)
    // Revoked: the token is dead.
    await n.D.as.mutation(api.devices.revoke, { deviceId: n.dMac.deviceId })
    expect((await dev(t, n.dMac.token, "GET", `/device/files?ref=${ref}`)).status).toBe(401)
    expect(await stored(t)).toBe(1)
  })

  test("a ref is one person's: someone else's upload cannot be claimed, a sent one cannot be replaced", async () => {
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    const ref = newRef()
    expect((await upload(t, n.cMac.token, ref, bytes(100))).status).toBe(200)
    // Viki cannot upload under Cyril's ref, nor send with his blob.
    expect((await upload(t, n.vMac.token, ref, bytes(100))).status).toBe(409)
    const res = await devJson(
      t,
      n.vMac.token,
      "POST",
      "/device/send",
      { ref, to: n.D.userId, envelopes: seal([n.dMac.deviceId]), titleEnvelopes: [], files: { names: names(), envelopes: seal([n.dMac.deviceId]), titleEnvelopes: [] } },
      409,
    )
    expect(res).toEqual({ ok: false, error: "no-file" })

    const sent = await sendWithFiles(t, n)
    expect((await upload(t, n.vMac.token, sent.ref, bytes(100))).status).toBe(409)
    // A refused upload leaves nothing stored: Cyril's and the sent one only.
    expect(await stored(t)).toBe(2)
    // Same ref again from the same sender is a retry: ok, nothing new.
    expect(await devJson(t, n.vMac.token, "POST", "/device/send", sent.body)).toEqual({ ok: true, ref: sent.ref })
    expect((await blobs(t)).filter((b) => b.ref === sent.ref)).toHaveLength(1)
  })

  test("an unsent upload is replaced by the next one under the same ref", async () => {
    const t = setup()
    const n = await network(t)
    const ref = newRef()
    expect((await upload(t, n.vMac.token, ref, bytes(100))).status).toBe(200)
    expect((await upload(t, n.vMac.token, ref, bytes(200))).status).toBe(200)
    expect((await blobs(t)).map((b) => b.size)).toEqual([200])
    expect(await stored(t)).toBe(1)
  })

  test("size and daily quota", async () => {
    const t = setup()
    const n = await network(t)
    expect((await upload(t, n.vMac.token, newRef(), bytes(MAX_BLOB + 1))).status).toBe(413)
    expect((await upload(t, n.vMac.token, newRef(), bytes(10))).status).toBe(400)
    expect((await upload(t, n.vMac.token, "bad", bytes(100))).status).toBe(400)
    expect(await stored(t)).toBe(0)
    // Almost the whole day used up: the next file does not fit.
    await t.run((ctx) =>
      ctx.db.insert("rateLimits", {
        key: `filebytes:${n.V.userId}`,
        count: FILE_DAY_BYTES - 500,
        windowStart: Date.now(),
        expiresAt: Date.now() + 24 * HOUR,
      }),
    )
    expect((await upload(t, n.vMac.token, newRef(), bytes(1000))).status).toBe(429)
    expect((await upload(t, n.vMac.token, newRef(), bytes(400))).status).toBe(200)
    expect((await upload(t, n.vMac.token, newRef(), bytes(200))).status).toBe(429)
    // Only empty files: nonce and tag alone still go.
    expect((await upload(t, n.vMac.token, newRef(), bytes(27))).status).toBe(400)
    expect((await upload(t, n.vMac.token, newRef(), bytes(28))).status).toBe(200)
    expect(await stored(t)).toBe(2)
  })

  test("a person taken out of the network leaves no files behind: theirs, unsent, and those sent to them", async () => {
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    await sendWithFiles(t, n)
    expect((await upload(t, n.vMac.token, newRef(), bytes(500))).status).toBe(200)
    expect((await upload(t, n.cMac.token, newRef(), bytes(500))).status).toBe(200)
    expect(await blobs(t)).toHaveLength(3)

    await t.run((ctx) => removeMember(ctx, n.V.userId as Id<"users">, Date.now()))
    expect((await blobs(t)).map((b) => b.ownerId)).toEqual([n.C.userId])
    expect(await stored(t)).toBe(1)

    // And files sent to someone who leaves.
    const t2 = setup()
    const m = await network(t2)
    await syncFiles(t2, m.dMac.token)
    await sendWithFiles(t2, m)
    await t2.run((ctx) => removeMember(ctx, m.D.userId as Id<"users">, Date.now()))
    expect(await blobs(t2)).toEqual([])
  })

  test("the web uploads with its sign-in, cross-origin; strangers and signed-out get 401", async () => {
    const t = setup()
    const n = await network(t)
    const pre = await t.fetch("/files", { method: "OPTIONS" })
    expect(pre.status).toBe(204)
    expect(pre.headers.get("Access-Control-Allow-Origin")).toBe("*")
    expect(pre.headers.get("Access-Control-Allow-Headers")).toContain("Authorization")

    const ref = newRef()
    const res = await n.V.as.fetch(`/files?ref=${ref}`, { method: "POST", body: bytes(300) })
    expect(res.status).toBe(200)
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*")
    expect(await res.json()).toEqual({ ok: true, ref, size: 300 })
    const signedOut = await t.fetch(`/files?ref=${newRef()}`, { method: "POST", body: bytes(300) })
    expect(signedOut.status).toBe(401)
    expect(signedOut.headers.get("Access-Control-Allow-Origin")).toBe("*")
    const outsider = await t.run((ctx) => ctx.db.insert("users", { email: "x@example.com" }))
    const notMember = await t.withIdentity({ subject: `${outsider}|s` }).fetch(`/files?ref=${newRef()}`, { method: "POST", body: bytes(300) })
    expect(notMember.status).toBe(401)
    expect(await stored(t)).toBe(1)
  })

  test("cleanup: an unsent upload goes after an hour, a sent one with its ping", async () => {
    vi.useFakeTimers()
    const t = setup()
    const n = await network(t)
    await syncFiles(t, n.dMac.token)
    expect((await upload(t, n.vMac.token, newRef(), bytes(100))).status).toBe(200)
    await sendWithFiles(t, n)
    vi.advanceTimersByTime(HOUR + 1)
    expect(await t.mutation(internal.cleanup.network, {})).toMatchObject({ blobs: 1 })
    expect(await stored(t)).toBe(1)
    vi.advanceTimersByTime(7 * 24 * HOUR)
    expect(await t.mutation(internal.cleanup.network, {})).toMatchObject({ blobs: 1 })
    expect(await stored(t)).toBe(0)
    expect(await blobs(t)).toEqual([])
  })

  test("with two target Macs the blob stays until both are done (or revoked)", async () => {
    const t = setup()
    const n = await network(t)
    const second = await pairMac(t, n.D.as, "Druhý Mac")
    await syncFiles(t, n.dMac.token)
    await syncFiles(t, second.token)
    const ref = newRef()
    expect((await upload(t, n.vMac.token, ref, bytes(100))).status).toBe(200)
    const both = [n.dMac.deviceId, second.deviceId]
    await devJson(t, n.vMac.token, "POST", "/device/send", {
      ref,
      to: n.D.userId,
      envelopes: seal(both),
      titleEnvelopes: [],
      files: { names: names(), envelopes: seal(both), titleEnvelopes: [] },
    })
    expect(await devJson(t, n.dMac.token, "POST", "/device/files/done", { ref })).toEqual({ ok: true })
    expect(await stored(t)).toBe(1)
    expect((await dev(t, second.token, "GET", `/device/files?ref=${ref}`)).status).toBe(200)
    await n.D.as.mutation(api.devices.revoke, { deviceId: second.deviceId })
    // The only other target is gone: a third Mac cannot finish it, the cron does.
    expect((await blobs(t))[0].doneBy).toEqual([n.dMac.deviceId])
  })
})

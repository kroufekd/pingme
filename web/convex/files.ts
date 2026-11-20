import { v } from "convex/values"
import { internalMutation, internalQuery } from "./_generated/server"
import type { MutationCtx, QueryCtx } from "./_generated/server"
import type { Doc, Id } from "./_generated/dataModel"
import { DAY } from "./model"
import {
  BLOB_PENDING_TTL,
  FILE_DAY_BYTES,
  MAX_BLOB,
  RE_REF,
  bytesLeft,
  deviceForToken,
  memberOf,
  networkMember,
  takeBytes,
} from "./network"

// Files of a ping: one encrypted blob per ping, uploaded under the ping's ref before the ping is
// sent. The server never sees names, contents or the key: only the size of the ciphertext.
// Called from the HTTP routes in deviceApi.ts. Formats: docs/device-api.md, "Files".

const quotaKey = (userId: Id<"users">) => `filebytes:${userId}`

const uploader = v.union(v.null(), v.object({ userId: v.id("users"), left: v.number() }))

/** The member behind a device token, and how many file bytes they may still upload today. */
export const deviceUploader = internalQuery({
  args: { tokenHash: v.string() },
  returns: uploader,
  handler: async (ctx, { tokenHash }) => {
    const auth = await deviceForToken(ctx, tokenHash)
    if (!auth) return null
    return { userId: auth.device.userId, left: await bytesLeft(ctx, quotaKey(auth.device.userId), FILE_DAY_BYTES, Date.now()) }
  },
})

/** The signed-in member (web, Convex Auth token on the request), same answer. */
export const webUploader = internalQuery({
  args: {},
  returns: uploader,
  handler: async (ctx) => {
    const m = await networkMember(ctx)
    if (!m) return null
    return { userId: m.userId, left: await bytesLeft(ctx, quotaKey(m.userId), FILE_DAY_BYTES, Date.now()) }
  },
})

export type UploadError = "unauthorized" | "bad-ref" | "ref-taken" | "too-large" | "rate-limited"

/**
 * Records a stored upload as the sender's files for `ref`. On any error the caller deletes the
 * stored blob. A second upload under the same unsent ref replaces the first.
 */
export const uploaded = internalMutation({
  args: { userId: v.id("users"), ref: v.string(), storageId: v.id("_storage") },
  returns: v.union(
    v.object({ ok: v.literal(true), size: v.number() }),
    v.object({
      ok: v.literal(false),
      error: v.union(
        v.literal("unauthorized"),
        v.literal("bad-ref"),
        v.literal("ref-taken"),
        v.literal("too-large"),
        v.literal("rate-limited"),
      ),
    }),
  ),
  handler: async (ctx, { userId, ref, storageId }) => {
    const now = Date.now()
    if (!(await memberOf(ctx, userId))) return { ok: false as const, error: "unauthorized" as const }
    if (!RE_REF.test(ref)) return { ok: false as const, error: "bad-ref" as const }
    // The real size, not what the request said.
    const meta = await ctx.db.system.get(storageId)
    if (!meta) return { ok: false as const, error: "too-large" as const }
    const size = meta.size
    if (size < 29 || size > MAX_BLOB) return { ok: false as const, error: "too-large" as const }
    // Sent already (a ping with this ref exists) or someone else's upload: the ref is not free.
    const status = await ctx.db
      .query("taskStatus")
      .withIndex("by_taskRef", (q) => q.eq("taskRef", ref))
      .first()
    const queued = await ctx.db
      .query("messages")
      .withIndex("by_ref", (q) => q.eq("ref", ref))
      .first()
    const others = await ctx.db
      .query("blobs")
      .withIndex("by_ref", (q) => q.eq("ref", ref))
      .take(5)
    if (status || queued || others.some((b) => b.ownerId !== userId || b.targets !== undefined)) {
      return { ok: false as const, error: "ref-taken" as const }
    }
    if (!(await takeBytes(ctx, quotaKey(userId), size, FILE_DAY_BYTES, DAY, now))) {
      return { ok: false as const, error: "rate-limited" as const }
    }
    for (const old of others) await dropBlob(ctx, old)
    await ctx.db.insert("blobs", { ownerId: userId, ref, storageId, size, createdAt: now, expiresAt: now + BLOB_PENDING_TTL })
    return { ok: true as const, size }
  },
})

/** A sent blob this Mac may download: it is one of the targets and has not handled it yet. */
async function blobForDevice(ctx: QueryCtx, device: Doc<"devices">, ref: string) {
  if (!RE_REF.test(ref)) return null
  const rows = await ctx.db
    .query("blobs")
    .withIndex("by_ref", (q) => q.eq("ref", ref))
    .take(5)
  return (
    rows.find(
      (b) =>
        b.toUserId === device.userId &&
        b.expiresAt > Date.now() &&
        (b.targets ?? []).includes(device._id) &&
        !(b.doneBy ?? []).includes(device._id),
    ) ?? null
  )
}

/** GET /device/files: the stored blob for this Mac, or why not (401 drops the token on the Mac, so only for a bad token). */
export const download = internalQuery({
  args: { tokenHash: v.string(), ref: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), storageId: v.id("_storage"), size: v.number() }),
    v.object({ ok: v.literal(false), error: v.union(v.literal("unauthorized"), v.literal("not-found")) }),
  ),
  handler: async (ctx, { tokenHash, ref }) => {
    const auth = await deviceForToken(ctx, tokenHash)
    if (!auth) return { ok: false as const, error: "unauthorized" as const }
    const b = await blobForDevice(ctx, auth.device, ref)
    return b ? { ok: true as const, storageId: b.storageId, size: b.size } : { ok: false as const, error: "not-found" as const }
  },
})

/**
 * POST /device/files/done: this Mac saved or discarded the files. The blob goes once every target
 * Mac that is still active did. Null: unauthorized. False: nothing to mark (already handled, gone).
 */
export const done = internalMutation({
  args: { tokenHash: v.string(), ref: v.string() },
  returns: v.union(v.null(), v.boolean()),
  handler: async (ctx, { tokenHash, ref }) => {
    const auth = await deviceForToken(ctx, tokenHash)
    if (!auth) return null
    const b = await blobForDevice(ctx, auth.device, ref)
    if (!b) return false
    const doneBy = [...(b.doneBy ?? []), auth.device._id]
    let open = false
    for (const id of b.targets ?? []) {
      if (doneBy.includes(id)) continue
      const d = await ctx.db.get(id)
      if (d && d.revokedAt === undefined) {
        open = true
        break
      }
    }
    if (open) await ctx.db.patch(b._id, { doneBy })
    else await dropBlob(ctx, b)
    return true
  },
})

/** Deletes the stored ciphertext and its row. */
export async function dropBlob(ctx: MutationCtx, b: Doc<"blobs">) {
  try {
    await ctx.storage.delete(b.storageId)
  } catch {
    // Already gone from storage: the row still goes.
  }
  await ctx.db.delete(b._id)
}

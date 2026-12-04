// Uploads the sealed blob of a ping's files (lib/files.ts) before the ping is sent. The server only
// ever gets ciphertext: names, contents and the key stay on the devices.

export type UploadResult = { ok: true } | { ok: false; error: string }

/** What the person reads when an upload fails. Server codes from docs/device-api.md ("Files"). */
export const UPLOAD_NOTES: Record<string, string> = {
  'too-large': 'Files can be 10 MB together.',
  'rate-limited': "That's 50 MB of files today. Try again tomorrow.",
  unauthorized: 'Sign in again, then try once more.',
  network: "The files didn't upload. Try again.",
}

/** POST <site>/files?ref=, with progress from 0 to 1. Resolves, never throws. */
export function uploadBlob(p: {
  site: string
  token: string
  ref: string
  blob: Uint8Array
  onProgress?: (done: number) => void
}): Promise<UploadResult> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${p.site}/files?ref=${encodeURIComponent(p.ref)}`)
    xhr.setRequestHeader('Authorization', `Bearer ${p.token}`)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) p.onProgress?.(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => {
      let body: { ok?: unknown; error?: unknown } | null = null
      try {
        body = JSON.parse(xhr.responseText) as { ok?: unknown; error?: unknown }
      } catch {
        body = null
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.ok === true) {
        p.onProgress?.(1)
        return resolve({ ok: true })
      }
      resolve({ ok: false, error: typeof body?.error === 'string' ? body.error : xhr.status === 413 ? 'too-large' : 'network' })
    }
    xhr.onerror = () => resolve({ ok: false, error: 'network' })
    xhr.ontimeout = () => resolve({ ok: false, error: 'network' })
    xhr.timeout = 180_000
    xhr.send(new Blob([p.blob as BlobPart], { type: 'application/octet-stream' }))
  })
}

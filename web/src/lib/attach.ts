import { MAX_FILES, MAX_FILE_BYTES } from './files'

/** Why some files were left out: too many, or too large together. */
export type StageError = 'count' | 'size' | null

/**
 * Adds files to the ones already attached, within the limits of one ping (10 files, 10 MB together).
 * The same file twice is kept once. What does not fit is left out and said.
 */
export function stage(current: File[], incoming: File[]): { files: File[]; error: StageError } {
  const key = (f: File) => `${f.name}|${f.size}|${f.lastModified}`
  const seen = new Set(current.map(key))
  const files = [...current]
  let total = files.reduce((n, f) => n + f.size, 0)
  let error: StageError = null
  for (const f of incoming) {
    if (seen.has(key(f))) continue
    if (files.length >= MAX_FILES) {
      error = 'count'
      break
    }
    if (total + f.size > MAX_FILE_BYTES) {
      error = 'size'
      continue
    }
    seen.add(key(f))
    files.push(f)
    total += f.size
  }
  return { files, error }
}

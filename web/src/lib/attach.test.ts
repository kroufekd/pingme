import { describe, expect, test } from 'vitest'
import { stage } from './attach'

const file = (name: string, size: number, at = 1) => new File([new Uint8Array(size)], name, { lastModified: at })

describe('attaching files', () => {
  test('adds new files and keeps the same file once', () => {
    const a = file('a.txt', 3)
    const r = stage([a], [file('a.txt', 3), file('b.txt', 4)])
    expect(r.files.map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    expect(r.error).toBeNull()
  })

  test('a different file with the same name is another file', () => {
    expect(stage([file('a.txt', 3, 1)], [file('a.txt', 3, 2)]).files).toHaveLength(2)
  })

  test('at most 10 files', () => {
    const r = stage([], Array.from({ length: 12 }, (_, i) => file(`${i}.txt`, 1)))
    expect(r.files).toHaveLength(10)
    expect(r.error).toBe('count')
  })

  test('at most 10 MB together; a smaller one that still fits is kept', () => {
    const r = stage([file('big', 9 * 1024 * 1024)], [file('too-big', 2 * 1024 * 1024), file('small', 1024)])
    expect(r.files.map((f) => f.name)).toEqual(['big', 'small'])
    expect(r.error).toBe('size')
  })
})

import { describe, expect, it } from 'vitest'
import { History, type Store } from '../src/history'

function memory(): Store {
  const m = new Map<string, unknown>()
  return { get: <T>(k: string) => m.get(k) as T | undefined, update: async (k, v) => void m.set(k, v) }
}

describe('History', () => {
  it('keeps files newest first, once each, with where they got to', async () => {
    const h = new History(memory())
    await h.opened('/a.mp4', 1)
    await h.opened('/b.mp4', 2)
    await h.played('/a.mp4', 12, 30)
    await h.opened('/a.mp4', 3)
    expect(h.list()).toEqual([
      { file: '/a.mp4', at: 3, t: 12, duration: 30 },
      { file: '/b.mp4', at: 2, t: 0, duration: 0 },
    ])
  })
  it('ignores positions of files it never opened, and removes and clears', async () => {
    const h = new History(memory())
    await h.played('/x.mp4', 5, 10)
    expect(h.list()).toEqual([])
    await h.opened('/a.mp4', 1)
    await h.opened('/b.mp4', 2)
    await h.remove('/a.mp4')
    expect(h.list().map((e) => e.file)).toEqual(['/b.mp4'])
    await h.clear()
    expect(h.list()).toEqual([])
  })
  it('keeps at most 100 files', async () => {
    const h = new History(memory())
    for (let i = 0; i < 105; i++) await h.opened(`/f${i}.mp4`, i)
    expect(h.list()).toHaveLength(100)
    expect(h.list()[0].file).toBe('/f104.mp4')
  })
})

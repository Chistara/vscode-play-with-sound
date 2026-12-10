import { describe, expect, it } from 'vitest'
import { Positions, type Store } from '../src/positions'

function memory(): Store {
  const data = new Map<string, unknown>()
  return {
    get: <T>(k: string) => data.get(k) as T | undefined,
    update: async (k: string, v: unknown) => {
      data.set(k, v)
    },
  }
}

describe('Positions', () => {
  it('resumes where a file was left', async () => {
    const p = new Positions(memory())
    await p.set('a', 42.37, 120)
    expect(p.get('a', 120)).toBe(42.4)
  })
  it('does not resume near the start or the end', async () => {
    const p = new Positions(memory())
    await p.set('a', 3, 120)
    expect(p.get('a', 120)).toBeUndefined()
    await p.set('b', 118, 120)
    expect(p.get('b', 120)).toBeUndefined()
  })
  it('forgets a position once the file is watched to the end', async () => {
    const p = new Positions(memory())
    await p.set('a', 60, 120)
    await p.set('a', 119, 120)
    expect(p.get('a', 120)).toBeUndefined()
  })
  it('keeps the 200 most recent files', async () => {
    const p = new Positions(memory())
    for (let i = 0; i < 205; i++) await p.set(`f${i}`, 30, 100, i)
    expect(p.get('f0', 100)).toBeUndefined()
    expect(p.get('f4', 100)).toBeUndefined()
    expect(p.get('f5', 100)).toBe(30)
    expect(p.get('f204', 100)).toBe(30)
  })
})

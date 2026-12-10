import { describe, expect, it } from 'vitest'
import { floatedWhenClosed } from '../src/floating'

describe('floatedWhenClosed', () => {
  it('is true while the film floats, and just after the page says it stopped', () => {
    expect(floatedWhenClosed({ on: true, at: 0 }, 60_000)).toBe(true)
    expect(floatedWhenClosed({ on: false, at: 10_000 }, 10_400)).toBe(true)
  })
  it('is false when the film never floated or stopped floating a while ago', () => {
    expect(floatedWhenClosed(undefined, 0)).toBe(false)
    expect(floatedWhenClosed({ on: false, at: 10_000 }, 20_000)).toBe(false)
  })
})

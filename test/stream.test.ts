import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { contentType, FileStreamServer, parseRange } from '../src/stream'

describe('parseRange', () => {
  it('reads open, closed and suffix ranges', () => {
    expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(parseRange('bytes=90-200', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
  })
  it('rejects ranges it cannot serve', () => {
    expect(parseRange(undefined, 100)).toBeUndefined()
    expect(parseRange('bytes=-', 100)).toBeUndefined()
    expect(parseRange('bytes=100-', 100)).toBeUndefined()
    expect(parseRange('bytes=5-1', 100)).toBeUndefined()
    expect(parseRange('items=0-1', 100)).toBeUndefined()
  })
})

describe('contentType', () => {
  it('names the media types the player needs', () => {
    expect(contentType('a.webm')).toBe('video/webm')
    expect(contentType('a.MP3')).toBe('audio/mpeg')
    expect(contentType('a.bin')).toBe('application/octet-stream')
  })
})

describe('FileStreamServer', () => {
  const server = new FileStreamServer()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pws-stream-'))
  const file = path.join(dir, 'clip.webm')
  fs.writeFileSync(file, Buffer.from('0123456789'))
  afterAll(() => {
    server.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('serves a registered file whole and by range', async () => {
    const url = await server.register(file)
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
    const whole = await fetch(url)
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-type')).toBe('video/webm')
    expect(await whole.text()).toBe('0123456789')
    const part = await fetch(url, { headers: { Range: 'bytes=2-4' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10')
    expect(await part.text()).toBe('234')
  })

  it('refuses unknown tokens and unsatisfiable ranges', async () => {
    const url = await server.register(file)
    const origin = new URL(url).origin
    expect((await fetch(`${origin}/not-a-token/clip.webm`)).status).toBe(404)
    expect((await fetch(`${origin}/../../etc/passwd`)).status).toBe(404)
    expect((await fetch(url, { headers: { Range: 'bytes=50-60' } })).status).toBe(416)
  })
})

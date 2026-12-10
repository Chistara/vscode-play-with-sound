import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Copy } from '../src/core'
import { contentType, pageHtml, parseRange, PlayerServer, type Session } from '../src/server'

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
    expect(contentType('a.mp4')).toBe('video/mp4')
    expect(contentType('a.mov')).toBe('video/quicktime')
    expect(contentType('a.bin')).toBe('application/octet-stream')
  })
})

describe('pageHtml', () => {
  it('escapes the file name and allows only its own origin', () => {
    const html = pageHtml('<b>"x".mp4')
    expect(html).toContain('&lt;b&gt;&quot;x&quot;.mp4')
    expect(html).not.toContain('<b>"x"')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('src="player.js"')
  })
})

describe('PlayerServer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pws-server-'))
  const assets = path.join(dir, 'assets')
  fs.mkdirSync(assets)
  fs.writeFileSync(path.join(assets, 'player.js'), '// js')
  fs.writeFileSync(path.join(assets, 'player.css'), '/* css */')
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'no')
  const file = path.join(dir, 'clip.mp4')
  fs.writeFileSync(file, Buffer.from('0123456789'))
  const server = new PlayerServer(assets)
  // A copy being written: two pieces, then finished.
  const part = path.join(dir, 'copy.part')
  const final = path.join(dir, 'copy.webm')
  fs.writeFileSync(part, 'AAAA')
  let finish: (p: string) => void = () => {}
  let finished = false
  const copy: Copy = {
    path: final,
    part,
    finished: () => finished,
    progress: () => (finished ? 1 : 0.5),
    done: new Promise<string>((r) => (finish = r)),
  }
  const calls: string[] = []
  let peakCalls = 0
  const session: Session = {
    file,
    info: async () => ({ text: '1080×1920 · h264 + aac', videoCodec: 'h264', audioCodec: 'aac' }),
    copy: async () => copy,
    browser: async (t) => void calls.push(`browser ${t}`),
    peaks: async () => (peakCalls++, [0.5, 1]),
    resumeAt: () => 12.5,
    position: (t, d) => void calls.push(`position ${t} ${d}`),
    saveFrame: async (t) => (calls.push(`frame ${t}`), '/x/clip.frame.png'),
    seen: (what) => void seen.push(what),
    pip: (on, t, playing, host) => void calls.push(`pip ${on} ${t} ${playing} ${host}`),
  }
  const seen: string[] = []
  afterAll(() => {
    server.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('serves the page, its script and style', async () => {
    const base = await server.open(session)
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/$/)
    const page = await fetch(base)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(await page.text()).toContain('clip.mp4 · Play with Sound')
    expect(await (await fetch(base + 'player.js')).text()).toBe('// js')
    expect((await fetch(base + 'player.css')).headers.get('content-type')).toContain('text/css')
  })

  it('serves the original file whole and by range', async () => {
    const base = await server.open(session)
    const whole = await fetch(base + 'media')
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-type')).toBe('video/mp4')
    expect(await whole.text()).toBe('0123456789')
    const part = await fetch(base + 'media', { headers: { Range: 'bytes=2-4' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10')
    expect(await part.text()).toBe('234')
    expect((await fetch(base + 'media', { headers: { Range: 'bytes=50-60' } })).status).toBe(416)
  })

  it('answers info and peaks, computing the peaks once', async () => {
    const base = await server.open(session)
    expect(await (await fetch(base + 'info')).json()).toEqual({
      name: 'clip.mp4',
      info: '1080×1920 · h264 + aac',
      videoCodec: 'h264',
      audioCodec: 'aac',
      resumeAt: 12.5,
    })
    expect(await (await fetch(base + 'peaks')).json()).toEqual({ peaks: [0.5, 1] })
    await fetch(base + 'peaks')
    expect(peakCalls).toBe(1)
  })

  it('saves a frame and keeps a position on POST only', async () => {
    const base = await server.open(session)
    expect(await (await fetch(base + 'frame?t=3.5', { method: 'POST' })).json()).toEqual({ saved: '/x/clip.frame.png' })
    expect((await fetch(base + 'position?t=7&d=30', { method: 'POST' })).status).toBe(204)
    expect((await fetch(base + 'frame?t=1')).status).toBe(404)
    expect((await fetch(base + 'frame?t=-1', { method: 'POST' })).status).toBe(404)
    expect(calls).toEqual(['frame 3.5', 'position 7 30'])
  })

  it('streams a copy while it is written, then serves the finished file with ranges', async () => {
    const base = await server.open(session)
    expect(await (await fetch(base + 'copy-status?wait=0')).json()).toEqual({ ready: false, progress: 0.5 })
    const growing = fetch(base + 'copy').then(async (r) => ({ ranges: r.headers.get('accept-ranges'), body: await r.text() }))
    await new Promise((r) => setTimeout(r, 300))
    fs.appendFileSync(part, 'BBBB')
    await new Promise((r) => setTimeout(r, 300))
    fs.renameSync(part, final)
    finished = true
    finish(final)
    expect(await growing).toEqual({ ranges: 'none', body: 'AAAABBBB' })
    expect(await (await fetch(base + 'copy-status')).json()).toEqual({ ready: true, progress: 1 })
    const ranged = await fetch(base + 'copy', { headers: { Range: 'bytes=4-7' } })
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('BBBB')
  })

  it('opens the original in the browser on POST', async () => {
    const base = await server.open(session)
    calls.length = 0
    expect((await fetch(base + 'browser?t=12.5', { method: 'POST' })).status).toBe(204)
    expect(calls).toEqual(['browser 12.5'])
  })

  it('tells the extension when the film floats and stops floating', async () => {
    const base = await server.open(session)
    calls.length = 0
    expect((await fetch(base + 'pip?on=1&t=4.5&playing=1&host=tab', { method: 'POST' })).status).toBe(204)
    expect((await fetch(base + 'pip?on=0&t=9&playing=1&host=panel', { method: 'POST' })).status).toBe(204)
    expect((await fetch(base + 'pip?on=0&t=9&playing=0&host=elsewhere', { method: 'POST' })).status).toBe(204)
    expect((await fetch(base + 'pip?on=1', { method: 'GET' })).status).not.toBe(204)
    expect(calls).toEqual(['pip true 4.5 true tab', 'pip false 9 true panel', 'pip false 9 false browser'])
  })

  it('says once when the browser loads the page and reads the file', async () => {
    seen.length = 0
    const base = await server.open(session)
    await fetch(base)
    await fetch(base)
    await (await fetch(base + 'media')).text()
    await (await fetch(base + 'media', { headers: { Range: 'bytes=0-1' } })).text()
    expect(seen).toEqual(['page', 'media'])
  })

  it('reaches nothing outside its routes', async () => {
    const base = await server.open(session)
    const origin = new URL(base).origin
    expect((await fetch(`${origin}/not-a-token/media`)).status).toBe(404)
    expect((await fetch(base + '../secret.txt')).status).toBe(404)
    expect((await fetch(base + 'secret.txt')).status).toBe(404)
    expect((await fetch(`${origin}/`)).status).toBe(404)
  })
})

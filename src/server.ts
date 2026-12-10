/**
 * A loopback HTTP server that gives the user's own browser a player for one file: the page, the
 * original file's bytes (with byte ranges, so it seeks), and the extras the player asks for.
 *
 * Browsers have the licensed decoders (H.264, AAC, HEVC) in hardware, which VS Code's built-in
 * player lacks, so the original plays unconverted at full quality. In a remote window VS Code
 * forwards the port (`vscode.env.asExternalUri`). Each file is served under a random token; nothing
 * else is reachable, and the server listens on 127.0.0.1 only.
 */
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as path from 'node:path'

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

export function contentType(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** Parses a single `bytes=a-b` range against a file size; undefined when absent or unusable. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (m[1] === '' && m[2] === '')) return undefined
  let start: number
  let end: number
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start > end || start >= size) return undefined
  return { start, end }
}

/** What the extension supplies for one file; the server only routes. */
export interface Session {
  file: string
  /** One line about the file (resolution, codecs, length…), or empty. */
  info(): Promise<string>
  /** Peaks 0..1 for the waveform, or none. */
  peaks(): Promise<number[]>
  /** Where to continue, in seconds; 0 for the start. */
  resumeAt(): number
  position(t: number, duration: number): void
  /** Saves the frame at `t` seconds and returns where it went. */
  saveFrame(t: number): Promise<string>
  /** Told once when the browser loads the page and once when it starts reading the file. */
  seen?(what: 'page' | 'media'): void
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

export function pageHtml(name: string): string {
  const csp = "default-src 'none'; media-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:"
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(name)} · Play with Sound</title>
<link rel="stylesheet" href="player.css">
</head>
<body data-name="${escapeHtml(name)}">
<div id="stage"><video id="player" src="media" controls autoplay preload="auto"></video><canvas id="zones" hidden></canvas></div>
<div id="tools" hidden>
  <button id="pip" type="button" title="Picture in picture: float the film over other windows (P)">⧉ Picture in picture</button>
  <button id="frame" type="button" title="Save this frame as a PNG next to the file (S)">▣ Save frame</button>
  <button id="safe" type="button" title="Phone safe areas for vertical films: off, Story, Reels/Shorts (G)" hidden>▯ Safe areas: off</button>
  <button id="keys" type="button" title="Keyboard shortcuts (?)">⌨ Keys</button>
</div>
<canvas id="wave" hidden title="Click or drag to seek"></canvas>
<div id="info" hidden></div>
<div id="status">${escapeHtml(name)}</div>
<div id="help" hidden></div>
<script src="player.js"></script>
</body>
</html>`
}

const MAX_SESSIONS = 200

export class PlayerServer {
  private server: http.Server | undefined
  private ready: Promise<number> | undefined
  private readonly sessions = new Map<string, Session>()
  private readonly peaks = new Map<string, Promise<number[]>>()
  private readonly seen = new Set<string>()

  /** @param assets the folder holding player.js and player.css */
  constructor(private readonly assets: string) {}

  /** Registers a file and returns the URL of its player page. */
  async open(session: Session): Promise<string> {
    const port = await this.start()
    const token = randomBytes(18).toString('base64url')
    this.sessions.set(token, session)
    if (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value as string
      this.sessions.delete(oldest)
      this.peaks.delete(oldest)
    }
    return `http://127.0.0.1:${port}/${token}/`
  }

  dispose(): void {
    this.server?.close()
    this.server = undefined
    this.ready = undefined
    this.sessions.clear()
    this.peaks.clear()
  }

  private start(): Promise<number> {
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch((e) => {
          if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) })
          else res.destroy()
        })
      })
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
      this.server = server
    })
    return this.ready
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const [, token = '', route = ''] = url.pathname.split('/')
    const session = this.sessions.get(token)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!session) return void res.writeHead(404).end()
    const get = req.method === 'GET' || req.method === 'HEAD'
    const post = req.method === 'POST'
    const once = (what: 'page' | 'media') => {
      const k = `${token}\0${what}`
      if (this.seen.has(k)) return
      this.seen.add(k)
      session.seen?.(what)
    }
    if (route === '' && get) {
      once('page')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return void res.end(req.method === 'HEAD' ? undefined : pageHtml(path.basename(session.file)))
    }
    if ((route === 'player.js' || route === 'player.css') && get) return sendFile(req, res, path.join(this.assets, route))
    if (route === 'media' && get) {
      once('media')
      return sendFile(req, res, session.file)
    }
    if (route === 'info' && get) {
      return json(res, 200, { name: path.basename(session.file), info: await session.info().catch(() => ''), resumeAt: session.resumeAt() })
    }
    if (route === 'peaks' && get) {
      let p = this.peaks.get(token)
      if (!p) this.peaks.set(token, (p = session.peaks().catch(() => [])))
      return json(res, 200, { peaks: await p })
    }
    const t = Number(url.searchParams.get('t'))
    if (route === 'frame' && post && Number.isFinite(t) && t >= 0) {
      return json(res, 200, { saved: await session.saveFrame(t) })
    }
    if (route === 'position' && post && Number.isFinite(t) && t >= 0) {
      session.position(t, Number(url.searchParams.get('d')) || 0)
      return void res.writeHead(204).end()
    }
    res.writeHead(404).end()
  }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string): void {
  let size: number
  try {
    size = fs.statSync(file).size
  } catch {
    return void res.writeHead(404).end()
  }
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Content-Type', contentType(file))
  const range = parseRange(req.headers.range, size)
  if (req.headers.range && !range) return void res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
  const start = range?.start ?? 0
  const end = range?.end ?? size - 1
  res.writeHead(range ? 206 : 200, {
    'Content-Length': String(end - start + 1),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  })
  if (req.method === 'HEAD') return void res.end()
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
}

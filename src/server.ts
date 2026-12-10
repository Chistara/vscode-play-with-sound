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
import type { Copy, CopyKind } from './core'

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
  /** One line about the file (resolution, codecs, length…), and its codecs, as ffprobe names them. */
  info(): Promise<{ text: string; videoCodec?: string; audioCodec?: string }>
  /** Peaks 0..1 for the waveform, or none. */
  peaks(): Promise<number[]>
  /** Where to continue, in seconds; 0 for the start. */
  resumeAt(): number
  position(t: number, duration: number): void
  /** Saves the frame at `t` seconds and returns where it went. */
  saveFrame(t: number): Promise<string>
  /** A copy for players that cannot decode the original (see CopyKind); started on first use. */
  copy(kind: CopyKind): Promise<Copy>
  /** Opens the original in the user's own browser, at `t` seconds. */
  browser(t: number): Promise<void>
  /** A line from the page about what its player did, for the log. */
  report?(line: string): void
  /** Told once when the browser loads the page and once when it starts reading the file. */
  seen?(what: 'page' | 'media'): void
  /**
   * Told when the film starts or stops floating in picture in picture: whether it still plays
   * (the user chose «back to tab») and which player it floated from (`tab`, `panel` or `browser`).
   */
  pip?(on: boolean, t: number, playing: boolean, host: string): void
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

/** Where the page gets its parts. Defaults: everything from the loopback server (the browser). */
export interface PageParts {
  /** Prefix for the server's routes (info, peaks, frame, …); empty when the page is served by it. */
  api?: string
  /** The original file's URL, and the copies' (a VS Code webview loads them as its own resources). */
  media?: string
  copyWebm?: string
  copyMp4?: string
  script?: string
  style?: string
  csp?: string
  /** True when the page is a VS Code editor tab or panel. */
  inside?: boolean
  /** The extension's version, logged by the page so a stale window shows in the log. */
  version?: string
  /** A line the page shows once it has loaded. */
  note?: string
  /** Which VS Code player shows the page: an editor `tab` or the side `panel`. */
  host?: 'tab' | 'panel'
}

export function pageHtml(name: string, parts: PageParts = {}): string {
  const csp = parts.csp ?? "default-src 'none'; media-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:"
  const data = [
    `data-name="${escapeHtml(name)}"`,
    parts.api ? `data-api="${escapeHtml(parts.api)}"` : '',
    parts.media ? `data-media="${escapeHtml(parts.media)}"` : '',
    parts.copyWebm ? `data-copy-webm="${escapeHtml(parts.copyWebm)}"` : '',
    parts.copyMp4 ? `data-copy-mp4="${escapeHtml(parts.copyMp4)}"` : '',
    parts.inside ? 'data-inside="1"' : '',
    parts.version ? `data-version="${escapeHtml(parts.version)}"` : '',
    parts.note ? `data-note="${escapeHtml(parts.note)}"` : '',
    parts.host ? `data-host="${parts.host}"` : '',
  ].filter(Boolean).join(' ')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(name)} · Play with Sound</title>
<link rel="stylesheet" href="${escapeHtml(parts.style ?? 'player.css')}">
</head>
<body ${data}>
${playerBody(name)}
<script src="${escapeHtml(parts.script ?? 'player.js')}"></script>
</body>
</html>`
}

/** The player's markup, shared by the page and the side panel. */
/** Line icons, 16 px, drawn in the text colour. */
const ICON = {
  play: '<svg viewBox="0 0 16 16"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><path d="M4 2.5h2.6v11H4zm5.4 0H12v11H9.4z" fill="currentColor"/></svg>',
  sound: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 6h2.5l3.5-3v10L5 10H2.5z" fill="currentColor"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9" stroke-linecap="round"/></svg>',
  muted: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 6h2.5l3.5-3v10L5 10H2.5z" fill="currentColor"/><path d="M11 6l3.5 4m0-4L11 10" stroke-linecap="round"/></svg>',
  pip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="3" width="13" height="10" rx="1.5"/><rect x="8" y="8" width="5" height="3.5" rx=".6" fill="currentColor" stroke="none"/></svg>',
  full: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>',
  more: '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>',
}

/**
 * The player: the film fills the space, one control bar below it (the waveform is the timeline),
 * the rarer tools in a menu, and short notes that fade over the film.
 */
export function playerBody(name: string): string {
  return `<main id="app">
<div id="stage">
  <video id="player" autoplay preload="auto" playsinline></video>
  <canvas id="zones" hidden></canvas>
  <button id="bigplay" type="button" aria-label="Play" hidden>${ICON.play}</button>
  <div id="toast" role="status" aria-live="polite"></div>
</div>
<div id="controls">
  <button id="play" class="icon" type="button" title="Play (Space)" data-play="${escapeHtml(ICON.play)}" data-pause="${escapeHtml(ICON.pause)}">${ICON.play}</button>
  <span id="time">0:00</span>
  <div id="seek" title="Click or drag to seek"><canvas id="wave"></canvas></div>
  <button id="speed" class="text" type="button" title="Speed: click for faster, [ and ] step">1×</button>
  <button id="mute" class="icon" type="button" title="Mute (M) · volume ↑ ↓" data-on="${escapeHtml(ICON.sound)}" data-off="${escapeHtml(ICON.muted)}">${ICON.sound}</button>
  <button id="pip" class="icon" type="button" title="Picture in picture: float the film over other windows (P)">${ICON.pip}</button>
  <button id="full" class="icon" type="button" title="Full screen (F)">${ICON.full}</button>
  <button id="more" class="icon" type="button" title="More" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>
</div>
<div id="menu" role="menu" hidden>
  <button type="button" role="menuitem" data-act="frame">Save this frame as PNG<kbd>S</kbd></button>
  <button type="button" role="menuitem" data-act="safe" hidden><span>Phone safe areas: <span id="safeState">off</span></span><kbd>G</kbd></button>
  <button type="button" role="menuitem" data-act="loop">Repeat a part: mark A, then B<kbd>A B</kbd></button>
  <button type="button" role="menuitem" data-act="web" hidden>Original in browser, full quality<kbd>W</kbd></button>
  <button type="button" role="menuitem" data-act="keys">Keyboard shortcuts<kbd>?</kbd></button>
  <div id="info" hidden></div>
</div>
<div id="help" hidden></div>
<noscript>${escapeHtml(name)}</noscript>
</main>`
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

  /** The server's loopback origin, starting it if needed. */
  async origin(): Promise<string> {
    return `http://127.0.0.1:${await this.start()}`
  }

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
    // A VS Code webview (another origin) calls the routes; the random token is the key.
    res.setHeader('Access-Control-Allow-Origin', '*')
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
      const i = await session.info().catch(() => ({ text: '', videoCodec: undefined, audioCodec: undefined }))
      return json(res, 200, {
        name: path.basename(session.file),
        info: i.text,
        videoCodec: i.videoCodec ?? null,
        audioCodec: i.audioCodec ?? null,
        resumeAt: session.resumeAt(),
      })
    }
    const kind: CopyKind = url.searchParams.get('kind') === 'mp4' ? 'mp4' : 'webm'
    if (route === 'copy' && get) {
      once('media')
      const c = await session.copy(kind)
      return c.finished() ? sendFile(req, res, c.path) : sendGrowing(req, res, c)
    }
    if (route === 'copy-status' && get) {
      const c = await session.copy(kind)
      if (!c.finished() && url.searchParams.get('wait') !== '0') {
        await Promise.race([c.done.catch(() => {}), new Promise((r) => setTimeout(r, 20_000))])
      }
      return json(res, 200, { ready: c.finished(), progress: c.progress() })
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
    if (route === 'report' && post) {
      session.report?.((url.searchParams.get('m') ?? '').slice(0, 400))
      return void res.writeHead(204).end()
    }
    if (route === 'pip' && post) {
      const host = url.searchParams.get('host') ?? ''
      session.pip?.(
        url.searchParams.get('on') === '1',
        Number.isFinite(t) && t >= 0 ? t : 0,
        url.searchParams.get('playing') === '1',
        ['tab', 'panel', 'browser'].includes(host) ? host : 'browser',
      )
      return void res.writeHead(204).end()
    }
    if (route === 'browser' && post && Number.isFinite(t) && t >= 0) {
      await session.browser(t)
      return void res.writeHead(204).end()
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

/**
 * Streams a copy while ffmpeg writes it: what is on disk now, then each new piece, until the copy
 * is finished. No length and no ranges (the size is not known yet); the page switches to the
 * finished file, which has both, once the copy is done.
 */
async function sendGrowing(req: http.IncomingMessage, res: http.ServerResponse, c: Copy): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'video/webm', 'Accept-Ranges': 'none' })
  if (req.method === 'HEAD') return void res.end()
  // ffmpeg creates the part a moment after it starts; wait for it (or for the finished copy).
  let fh: fs.promises.FileHandle | undefined
  for (let waited = 0; !fh; waited += 100) {
    fh = await fs.promises.open(c.finished() ? c.path : c.part, 'r').catch(() => undefined)
    if (fh) break
    if (waited > 30_000) return void res.end()
    await Promise.race([c.done.catch(() => {}), new Promise((r) => setTimeout(r, 100))])
  }
  let closed = false
  res.on('close', () => {
    closed = true
  })
  const buf = Buffer.alloc(1 << 20)
  let pos = 0
  try {
    while (!closed) {
      const finished = c.finished()
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
      if (bytesRead > 0) {
        pos += bytesRead
        // Wait for the client to take more, or to go away (the page switched to the finished copy).
        if (!res.write(buf.subarray(0, bytesRead))) {
          await new Promise<void>((r) => {
            const done = () => {
              res.off('drain', done)
              res.off('close', done)
              r()
            }
            res.once('drain', done)
            res.once('close', done)
          })
        }
        continue
      }
      if (finished) break
      await Promise.race([c.done.catch(() => {}), new Promise((r) => setTimeout(r, 150))])
    }
  } finally {
    await fh.close()
    if (!res.writableEnded) res.end()
  }
}

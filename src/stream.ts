/**
 * A loopback HTTP server that streams registered files with byte-range support.
 *
 * Some setups (Remote - SSH, containers, some WSL builds) cannot feed a media element through
 * the webview resource loader. The extension then serves the file from the extension host on
 * 127.0.0.1 and asks VS Code to forward the port (`vscode.env.asExternalUri`). Only files the
 * extension registered are served, each under a random token; nothing else is reachable.
 */
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as path from 'node:path'

const TYPES: Record<string, string> = {
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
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

export class FileStreamServer {
  private server: http.Server | undefined
  private ready: Promise<number> | undefined
  private readonly files = new Map<string, string>()

  /** The server's loopback origin, starting the server if needed. */
  async origin(): Promise<string> {
    return `http://127.0.0.1:${await this.start()}`
  }

  /** Registers a file and returns its loopback URL. */
  async register(file: string): Promise<string> {
    const port = await this.start()
    const token = randomBytes(18).toString('base64url')
    this.files.set(token, file)
    return `http://127.0.0.1:${port}/${token}/${encodeURIComponent(path.basename(file))}`
  }

  dispose(): void {
    this.server?.close()
    this.server = undefined
    this.ready = undefined
    this.files.clear()
  }

  private start(): Promise<number> {
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res))
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
      this.server = server
    })
    return this.ready
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const token = (req.url ?? '').split('/')[1] ?? ''
    const file = this.files.get(token)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404).end()
      return
    }
    let size: number
    try {
      size = fs.statSync(file).size
    } catch {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', contentType(file))
    const range = parseRange(req.headers.range, size)
    if (req.headers.range && !range) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
      return
    }
    const start = range?.start ?? 0
    const end = range?.end ?? size - 1
    res.writeHead(range ? 206 : 200, {
      'Content-Length': String(end - start + 1),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
  }
}

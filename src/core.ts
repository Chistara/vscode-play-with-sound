/**
 * The part of Play with Sound that runs without VS Code.
 *
 * VS Code's built-in media player is Chromium without the licensed codecs: it cannot decode
 * AAC audio or H.264 video, which is what almost every .mp4, .mov and .m4a holds. Such a file
 * opens silent or not at all. This module makes a copy the player can decode (VP9 video and
 * Opus audio in WebM) once per file version, and keeps a small cache of those copies.
 */
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const execFileAsync = promisify(execFile)

export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.cache', 'play-with-sound')

/** Extensions VS Code's player decodes itself (VP8/VP9/AV1 with Opus/Vorbis, MP3, WAV, FLAC). */
const NATIVE = new Set(['.webm', '.ogg', '.oga', '.opus', '.mp3', '.wav', '.flac'])

export function playsNatively(file: string): boolean {
  return NATIVE.has(path.extname(file).toLowerCase())
}

export interface MediaInfo {
  hasVideo: boolean
  hasAudio: boolean
  /** Seconds; 0 when unknown. */
  duration: number
}

export interface Options {
  ffmpegPath?: string
  ffprobePath?: string
  /** A systemd slice to run the conversion in (Linux only); empty for none. */
  slice?: string
  cacheDir?: string
  /** Called with a fraction 0..1 while ffmpeg works. */
  onProgress?: (fraction: number) => void
}

/** One key per file version: its absolute path, size and modification time. */
export function cacheKey(file: string, stat: { size: number; mtimeMs: number }): string {
  return createHash('sha1')
    .update(`${path.resolve(file)}\0${stat.size}\0${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 20)
}

export async function probe(file: string, ffprobePath = 'ffprobe'): Promise<MediaInfo> {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name:format=duration',
    '-of', 'json',
    file,
  ])
  const json = JSON.parse(stdout) as {
    streams?: { codec_type?: string; codec_name?: string }[]
    format?: { duration?: string }
  }
  const streams = json.streams ?? []
  return {
    // A cover picture inside an audio file is a "video" stream too; it is not a film.
    hasVideo: streams.some((s) => s.codec_type === 'video' && !/^(mjpeg|png|bmp|gif)$/.test(s.codec_name ?? '')),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    duration: Number(json.format?.duration) || 0,
  }
}

/** ffmpeg arguments for the playable copy. A file without a picture gets Opus audio alone. */
export function ffmpegArgs(input: string, output: string, info: MediaInfo): string[] {
  const args = ['-nostdin', '-hide_banner', '-v', 'error', '-y', '-i', input]
  if (info.hasVideo) {
    args.push('-map', '0:v:0', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-b:v', '4M')
  } else {
    args.push('-vn')
  }
  if (info.hasAudio) args.push('-map', '0:a?', '-c:a', 'libopus', '-b:a', '160k')
  else args.push('-an')
  args.push('-progress', 'pipe:1', '-f', 'webm', output)
  return args
}

/**
 * The command that runs ffmpeg at low priority: inside a systemd slice when one is named and
 * systemd runs the machine, otherwise under `nice` where it exists.
 */
export function wrapCommand(
  ffmpeg: string,
  args: string[],
  slice: string | undefined,
  platform: NodeJS.Platform = process.platform,
  hasSystemd = fs.existsSync('/run/systemd/system'),
): [string, string[]] {
  if (platform === 'win32') return [ffmpeg, args]
  if (slice && platform === 'linux' && hasSystemd) {
    return ['systemd-run', ['--scope', '--quiet', `--slice=${slice}`, '--', 'nice', '-n', '10', ffmpeg, ...args]]
  }
  return ['nice', ['-n', '10', ffmpeg, ...args]]
}

/** Reads ffmpeg's `-progress` output and returns the latest position in seconds, if any. */
export function parseProgress(chunk: string): number | undefined {
  let last: number | undefined
  for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) last = Number(m[1]) / 1e6
  return last
}

const pending = new Map<string, Promise<string>>()

/** Returns the path of a playable copy of `file`, making it first if there is none. */
export async function playableCopy(file: string, opts: Options = {}): Promise<string> {
  const {
    ffmpegPath = 'ffmpeg',
    ffprobePath = 'ffprobe',
    slice = '',
    cacheDir = DEFAULT_CACHE_DIR,
    onProgress = () => {},
  } = opts
  const stat = await fs.promises.stat(file)
  await fs.promises.mkdir(cacheDir, { recursive: true })
  const out = path.join(cacheDir, `${cacheKey(file, stat)}.webm`)
  if (fs.existsSync(out)) {
    const now = new Date()
    await fs.promises.utimes(out, now, now)
    return out
  }
  const running = pending.get(out)
  if (running) return running

  const job = (async () => {
    const info = await probe(file, ffprobePath)
    if (!info.hasVideo && !info.hasAudio) throw new Error('the file has no video or audio stream')
    const tmp = `${out}.${process.pid}.part`
    const [cmd, argv] = wrapCommand(ffmpegPath, ffmpegArgs(file, tmp, info), slice)
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'] })
      let err = ''
      child.stderr.on('data', (d: Buffer) => { err += d.toString() })
      child.stdout.on('data', (d: Buffer) => {
        const t = parseProgress(d.toString())
        if (t !== undefined && info.duration > 0) onProgress(Math.min(1, t / info.duration))
      })
      child.on('error', (e: NodeJS.ErrnoException) => {
        reject(e.code === 'ENOENT' ? new Error(`${cmd} was not found: install ffmpeg or set playWithSound.ffmpegPath`) : e)
      })
      child.on('close', (code) => {
        if (code === 0 && fs.existsSync(tmp)) resolve()
        else reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().slice(-400)}`))
      })
    }).catch(async (e) => {
      await fs.promises.rm(tmp, { force: true })
      throw e
    })
    await fs.promises.rename(tmp, out)
    return out
  })().finally(() => pending.delete(out))

  pending.set(out, job)
  return job
}

/**
 * Removes copies older than `maxDays`, then the least recently used ones until the folder is
 * under `maxBytes`. Unfinished `.part` files older than a day go too. Returns what it removed.
 */
export function pruneCache(
  cacheDir = DEFAULT_CACHE_DIR,
  { maxDays = 7, maxBytes = 3 * 1024 ** 3, now = Date.now() } = {},
): string[] {
  if (!fs.existsSync(cacheDir)) return []
  const files = fs
    .readdirSync(cacheDir)
    .filter((n) => n.endsWith('.webm') || n.endsWith('.part'))
    .map((n) => {
      const p = path.join(cacheDir, n)
      const s = fs.statSync(p)
      return { p, size: s.size, t: s.mtimeMs, part: n.endsWith('.part') }
    })
    .sort((a, b) => a.t - b.t)
  const removed: string[] = []
  let total = files.reduce((n, f) => n + f.size, 0)
  for (const f of files) {
    const age = now - f.t
    if (age > maxDays * 86_400_000 || (f.part && age > 86_400_000) || (!f.part && total > maxBytes)) {
      fs.rmSync(f.p, { force: true })
      total -= f.size
      removed.push(f.p)
    }
  }
  return removed
}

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

/**
 * What the client's player can decode, as the page measures it with canPlayType. VS Code builds
 * differ: some have VP9 and Opus, and some (seen on VS Code 1.150 for macOS) only VP8 and Vorbis.
 */
export interface Caps {
  vp9: boolean
  vp8: boolean
  av1: boolean
  opus: boolean
  vorbis: boolean
  mp3: boolean
  flac: boolean
  wav: boolean
}

/** What every Chromium-based VS Code decodes; assumed when the page does not say. */
export const BASELINE_CAPS: Caps = { vp9: false, vp8: true, av1: false, opus: false, vorbis: true, mp3: true, flac: false, wav: true }

/** The format of a playable copy: VP9 + Opus where the client has them, else VP8 + Vorbis. */
export type Target = 'vp9' | 'vp8'

export function chooseTarget(caps: Caps): Target {
  return caps.vp9 && caps.opus ? 'vp9' : 'vp8'
}

const VIDEO_CAP: Record<string, keyof Caps> = { vp9: 'vp9', vp8: 'vp8', av1: 'av1' }
const AUDIO_CAP: Record<string, keyof Caps> = { opus: 'opus', vorbis: 'vorbis', mp3: 'mp3', flac: 'flac' }

/**
 * Whether the client can play the file as it is: a container it opens, and every stream in a
 * codec it decodes. Without codec details (no ffprobe) the container decides.
 */
export function playsDirectly(file: string, d: { videoCodec?: string; audioCodec?: string } | undefined, caps: Caps): boolean {
  if (!playsNatively(file)) return false
  if (!d) return true
  const okVideo = !d.videoCodec || Boolean(VIDEO_CAP[d.videoCodec] && caps[VIDEO_CAP[d.videoCodec]])
  const audio = d.audioCodec ?? ''
  const okAudio = !audio || (audio.startsWith('pcm_') ? caps.wav : Boolean(AUDIO_CAP[audio] && caps[AUDIO_CAP[audio]]))
  return okVideo && okAudio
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
  /** The copy's format; VP9 + Opus unless the client lacks them. */
  target?: Target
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

export interface MediaDetails {
  width?: number
  height?: number
  /** Frames per second, rounded to 3 decimals. */
  fps?: number
  videoCodec?: string
  audioCodec?: string
  /** Audio sample rate in Hz and channel count. */
  sampleRate?: number
  channels?: number
  duration: number
  bytes: number
  /** Overall bit rate in bits per second. */
  bitRate?: number
}

/** Parses ffprobe's `num/den` frame rate. */
export function parseRate(rate: string | undefined): number | undefined {
  const m = /^(\d+)(?:\/(\d+))?$/.exec(rate ?? '')
  if (!m) return undefined
  const value = Number(m[1]) / Number(m[2] ?? 1)
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : undefined
}

/** What the info strip under the player shows: the ORIGINAL file's streams, not the copy's. */
export async function describe(file: string, ffprobePath = 'ffprobe'): Promise<MediaDetails> {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,sample_rate,channels,disposition:format=duration,size,bit_rate',
    '-of', 'json',
    file,
  ])
  return detailsFromProbe(JSON.parse(stdout))
}

interface ProbeJson {
  streams?: {
    codec_type?: string
    codec_name?: string
    width?: number
    height?: number
    avg_frame_rate?: string
    r_frame_rate?: string
    sample_rate?: string
    channels?: number
    disposition?: { attached_pic?: number }
  }[]
  format?: { duration?: string; size?: string; bit_rate?: string }
}

export function detailsFromProbe(json: ProbeJson): MediaDetails {
  const streams = json.streams ?? []
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const a = streams.find((s) => s.codec_type === 'audio')
  const num = (x: string | undefined) => (x && Number.isFinite(Number(x)) ? Number(x) : undefined)
  return {
    width: v?.width,
    height: v?.height,
    fps: v ? parseRate(v.avg_frame_rate) ?? parseRate(v.r_frame_rate) : undefined,
    videoCodec: v?.codec_name,
    audioCodec: a?.codec_name,
    sampleRate: num(a?.sample_rate),
    channels: a?.channels,
    duration: num(json.format?.duration) ?? 0,
    bytes: num(json.format?.size) ?? 0,
    bitRate: num(json.format?.bit_rate),
  }
}

/** One line for the info strip, e.g. «1080×1920 · 30 fps · h264 + aac 48 kHz stereo · 0:29 · 9.5 MB · 2.6 Mb/s». */
export function formatDetails(d: MediaDetails): string {
  const parts: string[] = []
  if (d.width && d.height) parts.push(`${d.width}×${d.height}`)
  if (d.fps) parts.push(`${d.fps} fps`)
  const audio = d.audioCodec
    ? [d.audioCodec, d.sampleRate ? `${Math.round(d.sampleRate / 100) / 10} kHz` : '', d.channels === 1 ? 'mono' : d.channels === 2 ? 'stereo' : d.channels ? `${d.channels} ch` : '']
        .filter(Boolean)
        .join(' ')
    : ''
  const codecs = [d.videoCodec, audio].filter(Boolean).join(' + ')
  if (codecs) parts.push(codecs)
  if (!d.audioCodec && d.videoCodec) parts.push('no sound track')
  if (d.duration) {
    const s = Math.round(d.duration)
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = String(s % 60).padStart(2, '0')
    parts.push(h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`)
  }
  if (d.bytes) {
    const units = ['B', 'KB', 'MB', 'GB']
    let n = d.bytes
    let u = 0
    while (n >= 1024 && u < units.length - 1) {
      n /= 1024
      u++
    }
    parts.push(`${n < 10 && u ? n.toFixed(1) : Math.round(n)} ${units[u]}`)
  }
  if (d.bitRate) parts.push(`${(d.bitRate / 1e6).toFixed(1)} Mb/s`)
  return parts.join(' · ')
}

/** ffmpeg arguments for the playable copy. A file without a picture gets Opus audio alone. */
/** Encoder threads: libvpx's VP8 encoder without an explicit count burned ~15x the CPU (measured). */
export function encoderThreads(cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length): number {
  return Math.min(8, Math.max(1, cpus))
}

export function ffmpegArgs(input: string, output: string, info: MediaInfo, target: Target = 'vp9', threads = encoderThreads()): string[] {
  const args = ['-nostdin', '-hide_banner', '-v', 'error', '-y', '-i', input]
  if (!info.hasVideo) args.push('-vn')
  else if (target === 'vp9') {
    args.push('-map', '0:v:0', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-b:v', '4M', '-threads', String(threads))
  } else {
    args.push('-map', '0:v:0', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '16', '-b:v', '5M', '-qmin', '4', '-qmax', '42', '-threads', String(threads))
  }
  if (!info.hasAudio) args.push('-an')
  else if (target === 'vp9') args.push('-map', '0:a?', '-c:a', 'libopus', '-b:a', '160k')
  else args.push('-map', '0:a?', '-c:a', 'libvorbis', '-q:a', '5')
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
    target = 'vp9',
  } = opts
  const stat = await fs.promises.stat(file)
  await fs.promises.mkdir(cacheDir, { recursive: true })
  const out = path.join(cacheDir, `${cacheKey(file, stat)}.${target}.webm`)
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
    const [cmd, argv] = wrapCommand(ffmpegPath, ffmpegArgs(file, tmp, info, target), slice)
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

/** The file name for a frame of `file` at `t` seconds: «film.frame-00-12.345.png» next to the file. */
export function frameFileName(file: string, t: number): string {
  const ms = Math.max(0, Math.round(t * 1000))
  const m = Math.floor(ms / 60000)
  const s = ((ms % 60000) / 1000).toFixed(3).padStart(6, '0')
  return path.join(path.dirname(file), `${path.parse(file).name}.frame-${String(m).padStart(2, '0')}-${s}.png`)
}

/**
 * Writes the frame at `t` seconds of the ORIGINAL file as a PNG, at its full resolution, and
 * returns the path. Input seeking with re-encoding is frame-accurate in ffmpeg.
 */
export async function saveFrame(file: string, t: number, out = frameFileName(file, t), ffmpegPath = 'ffmpeg'): Promise<string> {
  await execFileAsync(ffmpegPath, ['-nostdin', '-v', 'error', '-y', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-update', '1', out])
  if (!fs.existsSync(out)) throw new Error('ffmpeg wrote no frame (past the end of the film?)')
  return out
}

/**
 * Reduces mono 16-bit little-endian samples to `buckets` peak values in 0..1. Streams: call
 * `push` with chunks as they arrive, then `finish`.
 */
export class PeakMeter {
  private readonly peaks: number[]
  private sample = 0
  private carry: Buffer | undefined

  constructor(private readonly buckets: number, private readonly totalSamples: number) {
    this.peaks = new Array<number>(buckets).fill(0)
  }

  push(chunk: Buffer): void {
    let buf = this.carry ? Buffer.concat([this.carry, chunk]) : chunk
    const even = buf.length - (buf.length % 2)
    this.carry = even < buf.length ? buf.subarray(even) : undefined
    buf = buf.subarray(0, even)
    for (let i = 0; i < buf.length; i += 2) {
      const v = Math.abs(buf.readInt16LE(i)) / 32768
      const b = Math.min(this.buckets - 1, Math.floor((this.sample * this.buckets) / Math.max(1, this.totalSamples)))
      if (v > this.peaks[b]) this.peaks[b] = v
      this.sample++
    }
  }

  finish(): number[] {
    return this.peaks.map((p) => Math.round(Math.min(1, p) * 1000) / 1000)
  }
}

/**
 * The sound's outline for the waveform under the player: `buckets` peaks in 0..1 across the
 * whole file. Decodes at a low sample rate (enough for peaks), lower still for long files.
 */
export async function waveform(file: string, duration: number, buckets = 1200, ffmpegPath = 'ffmpeg'): Promise<number[]> {
  const rate = duration > 1800 ? 1000 : duration > 300 ? 2000 : 8000
  const meter = new PeakMeter(buckets, Math.max(1, Math.round(duration * rate)))
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-nostdin', '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let err = ''
    child.stdout.on('data', (d: Buffer) => meter.push(d))
    child.stderr.on('data', (d: Buffer) => { err += d.toString() })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().slice(-300)}`))))
  })
  return meter.finish()
}

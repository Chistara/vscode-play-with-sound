/**
 * The part of Play with Sound that runs without VS Code: what a media file is, its waveform, and
 * a frame of it as a PNG, read from the original with ffprobe and ffmpeg; and, for a VS Code
 * build that cannot decode the original, a VP8 + Vorbis copy that can be played while it is written.
 */
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const execFileAsync = promisify(execFile)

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

/** Encoder threads: libvpx's VP8 encoder without an explicit count burned ~15x the CPU (measured). */
export function encoderThreads(cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length): number {
  return Math.min(8, Math.max(1, cpus))
}

/**
 * The two kinds of copy for VS Code's own player, whose builds differ:
 * - `mp4`: H.264 video (the original stream, untouched, when it is H.264; else encoded) with MP3
 *   sound. For builds that decode H.264 but not AAC (seen on VS Code 1.150 for macOS); a remux
 *   with an audio encode takes about a second and keeps the picture's full quality.
 * - `webm`: VP8 + Vorbis, the open pair, for builds without H.264.
 */
export type CopyKind = 'mp4' | 'webm'

export function copyArgs(
  input: string,
  output: string,
  d: { videoCodec?: string; audioCodec?: string },
  kind: CopyKind = 'webm',
  threads = encoderThreads(),
  libvorbis = true,
): string[] {
  const args = ['-nostdin', '-hide_banner', '-v', 'error', '-y', '-i', input]
  if (!d.videoCodec) args.push('-vn')
  else if (kind === 'mp4') {
    args.push('-map', '0:v:0')
    if (d.videoCodec === 'h264') args.push('-c:v', 'copy')
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', String(threads))
  } else {
    args.push('-map', '0:v:0', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '16', '-b:v', '8M', '-crf', '10', '-qmin', '4', '-qmax', '40', '-threads', String(threads))
  }
  if (!d.audioCodec) args.push('-an')
  else if (kind === 'mp4') args.push('-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '320k')
  else if (libvorbis) args.push('-map', '0:a:0', '-c:a', 'libvorbis', '-q:a', '6')
  // ffmpeg's own Vorbis encoder: marked experimental, and it takes stereo only.
  else args.push('-map', '0:a:0', '-c:a', 'vorbis', '-strict', 'experimental', '-ac', '2', '-q:a', '6')
  args.push('-progress', 'pipe:1')
  if (kind === 'mp4') args.push('-movflags', '+faststart', '-f', 'mp4', output)
  else args.push('-f', 'webm', output)
  return args
}

/** Whether this ffmpeg was built with libvorbis: Homebrew's no longer is. If it cannot be asked, assume so. */
export async function hasLibvorbis(ffmpegPath = 'ffmpeg'): Promise<boolean> {
  try {
    return /\blibvorbis\b/.test((await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'])).stdout)
  } catch {
    return true
  }
}

/** Runs ffmpeg at low priority: in a systemd slice when one is named (Linux), else under `nice`. */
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

/** The latest position, in seconds, in a chunk of ffmpeg's `-progress` output. */
export function parseProgress(chunk: string): number | undefined {
  let last: number | undefined
  for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) last = Number(m[1]) / 1e6
  return last
}

/** One conversion: readable from `part` while it runs, then complete at `path`. */
export interface Copy {
  /** The finished copy; exists once `done` resolves. */
  path: string
  /** The file being written; readable while the copy runs. */
  part: string
  finished(): boolean
  /** 0..1 */
  progress(): number
  done: Promise<string>
}

export const COPY_DIR = path.join(os.homedir(), '.cache', 'play-with-sound')

const copies = new Map<string, Copy>()

/** A name for this version of `file`: its path, size and modification time. */
function fileKey(file: string): string {
  const stat = fs.statSync(file)
  return createHash('sha1').update(`${path.resolve(file)}\0${stat.size}\0${stat.mtimeMs}`).digest('hex').slice(0, 20)
}

/** Where the VS Code copy of `file` lives (whether or not it exists yet). */
export function copyPath(file: string, dir = COPY_DIR, kind: CopyKind = 'webm'): string {
  const key = fileKey(file)
  return path.join(dir, kind === 'mp4' ? `${key}.h264.mp4` : `${key}.vp8.webm`)
}

/**
 * The waveform of `file`, kept on disk with the copies so a film opened again shows it at once.
 * Computed with `waveform` the first time.
 */
export async function cachedWaveform(
  file: string,
  duration: number,
  opts: { buckets?: number; ffmpegPath?: string; dir?: string } = {},
): Promise<number[]> {
  const { buckets = 1200, ffmpegPath = 'ffmpeg', dir = COPY_DIR } = opts
  const out = path.join(dir, `${fileKey(file)}.peaks.${buckets}.json`)
  try {
    const peaks = JSON.parse(await fs.promises.readFile(out, 'utf8'))
    if (Array.isArray(peaks) && peaks.length === buckets) {
      const now = new Date()
      await fs.promises.utimes(out, now, now).catch(() => {})
      return peaks
    }
  } catch {
    // Not made yet.
  }
  const peaks = await waveform(file, duration, buckets, ffmpegPath)
  await fs.promises.mkdir(dir, { recursive: true })
  const tmp = `${out}.${process.pid}.part`
  await fs.promises.writeFile(tmp, JSON.stringify(peaks.map((p) => Math.round(p * 1000) / 1000)))
  await fs.promises.rename(tmp, out)
  return peaks
}

/**
 * Whether VS Code's player will need the H.264 + MP3 copy of a film: VS Code ships no AAC (nor
 * HEVC or AV1), so nearly every .mp4 and .mov does. Starting the copy when the file opens, not
 * when the page asks, saves that second. Sound-only files and pictures it plays are left alone.
 */
export function needsMp4Copy(d: { videoCodec?: string | null; audioCodec?: string | null }): boolean {
  const v = d.videoCodec
  const a = d.audioCodec
  if (!v) return false
  const playableAudio = !a || a === 'mp3' || a === 'vorbis' || a === 'flac' || a.startsWith('pcm_')
  return v !== 'h264' && v !== 'vp8' ? true : !playableAudio
}

const thumbs = new Map<string, Promise<string>>()

/**
 * A small frame of `file` (192 px wide, JPEG) for lists, made once per file version and kept with
 * the copies. Taken 2 s in, past most fades from black; a shorter film gives its first frame.
 * Rejects for a file without a picture.
 */
export function thumbnail(file: string, opts: { ffmpegPath?: string; dir?: string } = {}): Promise<string> {
  const { ffmpegPath = 'ffmpeg', dir = COPY_DIR } = opts
  let out: string
  try {
    out = path.join(dir, `${fileKey(file)}.thumb.jpg`)
  } catch (e) {
    return Promise.reject(e)
  }
  const known = thumbs.get(out)
  if (known) return known
  const made = (async () => {
    if (fs.existsSync(out)) {
      const now = new Date()
      fs.utimesSync(out, now, now)
      return out
    }
    await fs.promises.mkdir(dir, { recursive: true })
    const tmp = `${out}.${process.pid}.part.jpg`
    for (const at of ['2', '0']) {
      await execFileAsync(ffmpegPath, ['-nostdin', '-v', 'error', '-y', '-ss', at, '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=192:-2', '-q:v', '4', tmp]).catch(() => {})
      if (fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
        await fs.promises.rename(tmp, out)
        return out
      }
    }
    await fs.promises.rm(tmp, { force: true })
    throw new Error('no picture to take a frame from')
  })()
  thumbs.set(out, made)
  made.catch(() => thumbs.delete(out))
  return made
}

/**
 * Starts (or joins) the VS Code copy of `file`. Copies are keyed on path, size and modification
 * time, so an edited file gets a fresh one; a finished copy is reused at once.
 */
export function startCopy(
  file: string,
  d: { videoCodec?: string; audioCodec?: string; duration: number },
  opts: { ffmpegPath?: string; slice?: string; dir?: string; kind?: CopyKind } = {},
): Copy {
  const { ffmpegPath = 'ffmpeg', slice = '', dir = COPY_DIR, kind = 'webm' } = opts
  const final = copyPath(file, dir, kind)
  const known = copies.get(final)
  if (known) return known
  if (fs.existsSync(final)) {
    const now = new Date()
    fs.utimesSync(final, now, now)
    const ready: Copy = { path: final, part: final, finished: () => true, progress: () => 1, done: Promise.resolve(final) }
    copies.set(final, ready)
    return ready
  }
  fs.mkdirSync(dir, { recursive: true })
  const part = `${final}.${process.pid}.part`
  let finished = false
  let progress = 0
  const convert = (libvorbis: boolean) => new Promise<string>((resolve, reject) => {
    const [cmd, argv] = wrapCommand(ffmpegPath, copyArgs(file, part, d, kind, undefined, libvorbis), slice)
    const child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-2000)
    })
    child.stdout.on('data', (b: Buffer) => {
      const t = parseProgress(b.toString())
      if (t !== undefined && d.duration > 0) progress = Math.min(1, t / d.duration)
    })
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new Error(`${cmd} was not found: install ffmpeg or set playWithSound.ffmpegPath`) : e),
    )
    child.on('close', (code) => {
      if (code === 0 && fs.existsSync(part)) {
        fs.renameSync(part, final)
        finished = true
        progress = 1
        resolve(final)
      } else {
        fs.rmSync(part, { force: true })
        reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().slice(-400)}`))
      }
    })
  })
  const done = kind === 'webm' && d.audioCodec ? hasLibvorbis(ffmpegPath).then(convert) : convert(true)
  done.catch(() => copies.delete(final))
  const copy: Copy = { path: final, part, finished: () => finished, progress: () => progress, done }
  copies.set(final, copy)
  return copy
}

/**
 * Removes copies unused for `maxDays`, then the least recently used past `maxBytes`, and
 * unfinished parts older than a day. Returns what it removed.
 */
export function pruneCopies(dir = COPY_DIR, { maxDays = 7, maxBytes = 3 * 1024 ** 3, now = Date.now() } = {}): string[] {
  if (!fs.existsSync(dir)) return []
  const files = fs
    .readdirSync(dir)
    .map((n) => {
      const p = path.join(dir, n)
      const s = fs.statSync(p)
      return { p, size: s.size, t: s.mtimeMs, part: n.endsWith('.part') }
    })
    .sort((a, b) => a.t - b.t)
  let total = files.reduce((n, f) => n + f.size, 0)
  const removed: string[] = []
  for (const f of files) {
    const age = now - f.t
    if ((f.part && age > 86_400_000) || (!f.part && (age > maxDays * 86_400_000 || total > maxBytes))) {
      fs.rmSync(f.p, { force: true })
      total -= f.size
      removed.push(f.p)
    }
  }
  return removed
}

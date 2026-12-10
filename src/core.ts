/**
 * The part of Play with Sound that runs without VS Code: what a media file is, its waveform, and
 * a frame of it as a PNG. All read from the original file with ffprobe and ffmpeg; nothing is
 * converted, because the user's own browser plays the original.
 */
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as fs from 'node:fs'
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

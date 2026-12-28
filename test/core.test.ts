import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PeakMeter, copyArgs, detailsFromProbe, encoderThreads, formatDetails, frameFileName, parseProgress, parseRate, pruneCopies, saveFrame, startCopy, thumbnail, waveform, wrapCommand, cachedWaveform, needsMp4Copy } from '../src/core'

const dirs: string[] = []
function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pws-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

describe('PeakMeter', () => {
  const pcm = (values: number[]) => {
    const b = Buffer.alloc(values.length * 2)
    values.forEach((v, i) => b.writeInt16LE(v, i * 2))
    return b
  }
  it('keeps the loudest sample of each bucket', () => {
    const m = new PeakMeter(2, 4)
    m.push(pcm([1000, -16384, 0, 8192]))
    expect(m.finish()).toEqual([0.5, 0.25])
  })
  it('joins a sample split across chunks', () => {
    const m = new PeakMeter(1, 2)
    const b = pcm([0, -32768])
    m.push(b.subarray(0, 3))
    m.push(b.subarray(3))
    expect(m.finish()).toEqual([1])
  })
})

describe('frameFileName', () => {
  it('names the frame by its time, next to the file', () => {
    const dir = path.join(path.sep, 'films')
    expect(frameFileName(path.join(dir, 'custody.mp4'), 12.3456)).toBe(path.join(dir, 'custody.frame-00-12.346.png'))
    expect(frameFileName(path.join(dir, 'a.b.mov'), 754.5)).toBe(path.join(dir, 'a.b.frame-12-34.500.png'))
  })
})

describe.skipIf(!hasFfmpeg())('saveFrame (needs ffmpeg)', () => {
  it('writes the frame at full resolution', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=10:duration=2', '-c:v', 'libx264', src])
    const out = await saveFrame(src, 1.2)
    expect(out).toBe(path.join(dir, 'film.frame-00-01.200.png'))
    const size = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim()
    expect(size).toBe('320,568')
  })
})

describe.skipIf(!hasFfmpeg())('waveform (needs ffmpeg)', () => {
  it('shows silence then a tone', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'tone.m4a')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000',
      '-filter_complex', '[0]atrim=duration=1[s];[s][1]concat=n=2:v=0:a=1', '-c:a', 'aac', src])
    const peaks = await waveform(src, 2, 20)
    expect(peaks).toHaveLength(20)
    expect(Math.max(...peaks.slice(0, 8))).toBeLessThan(0.02)
    expect(Math.min(...peaks.slice(12, 19))).toBeGreaterThan(0.05)
  })
})

describe('media details', () => {
  it('reads frame rates', () => {
    expect(parseRate('30000/1001')).toBe(29.97)
    expect(parseRate('25/1')).toBe(25)
    expect(parseRate('0/0')).toBeUndefined()
    expect(parseRate(undefined)).toBeUndefined()
  })
  it('describes a vertical film with sound, ignoring a cover picture', () => {
    const d = detailsFromProbe({
      streams: [
        { codec_type: 'video', codec_name: 'mjpeg', width: 300, height: 300, disposition: { attached_pic: 1 } },
        { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
      ],
      format: { duration: '29.43', size: '9942153', bit_rate: '2702000' },
    })
    expect(formatDetails(d)).toBe('1080×1920 · 30 fps · h264 + aac 48 kHz stereo · 0:29 · 9.5 MB · 2.7 Mb/s')
  })
  it('names a film without a sound track', () => {
    const d = detailsFromProbe({ streams: [{ codec_type: 'video', codec_name: 'vp9', width: 640, height: 360 }], format: { duration: '3725' } })
    expect(formatDetails(d)).toBe('640×360 · vp9 · no sound track · 1:02:05')
  })
  it('describes an audio file', () => {
    const d = detailsFromProbe({ streams: [{ codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 1 }], format: { duration: '61', size: '980000' } })
    expect(formatDetails(d)).toBe('mp3 44.1 kHz mono · 1:01 · 957 KB')
  })
})

describe('the copy for VS Code\'s player', () => {
  it('encodes VP8 + Vorbis with an explicit thread count', () => {
    const args = copyArgs('in.mp4', 'out.webm', { videoCodec: 'h264', audioCodec: 'aac' }, 'webm', 8)
    expect(args[args.indexOf('-c:v') + 1]).toBe('libvpx')
    expect(args[args.indexOf('-c:a') + 1]).toBe('libvorbis')
    expect(args[args.indexOf('-threads') + 1]).toBe('8')
    expect(copyArgs('in.m4a', 'o.webm', { audioCodec: 'aac' })).toContain('-vn')
    expect(copyArgs('in.mp4', 'o.webm', { videoCodec: 'h264' })).toContain('-an')
  })

  it("uses ffmpeg's own Vorbis encoder when libvorbis is missing", () => {
    const args = copyArgs('in.mp4', 'o.webm', { videoCodec: 'h264', audioCodec: 'aac' }, 'webm', 8, false)
    expect(args).not.toContain('libvorbis')
    expect(args.join(' ')).toContain('-c:a vorbis -strict experimental -ac 2')
  })

  it('keeps an H.264 picture untouched in the mp4 copy and gives it MP3 sound', () => {
    const args = copyArgs('in.mp4', 'out.mp4', { videoCodec: 'h264', audioCodec: 'aac' }, 'mp4')
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy')
    expect(args[args.indexOf('-c:a') + 1]).toBe('libmp3lame')
    expect(args).toContain('+faststart')
    const vp9 = copyArgs('in.webm', 'out.mp4', { videoCodec: 'vp9', audioCodec: 'opus' }, 'mp4')
    expect(vp9[vp9.indexOf('-c:v') + 1]).toBe('libx264')
  })
  it('caps encoder threads at 8 and never goes below 1', () => {
    expect(encoderThreads(32)).toBe(8)
    expect(encoderThreads(4)).toBe(4)
    expect(encoderThreads(0)).toBe(1)
  })
  it('runs ffmpeg at low priority, in a slice where asked', () => {
    expect(wrapCommand('ffmpeg', ['-i', 'a'], '', 'linux', true)).toEqual(['nice', ['-n', '10', 'ffmpeg', '-i', 'a']])
    expect(wrapCommand('ffmpeg', ['-i', 'a'], 'batch.slice', 'linux', true)[0]).toBe('systemd-run')
    expect(wrapCommand('ffmpeg', ['-i', 'a'], 'batch.slice', 'win32', false)).toEqual(['ffmpeg', ['-i', 'a']])
  })
  it('reads ffmpeg progress', () => {
    expect(parseProgress('frame=1\nout_time_us=1500000\nout_time_us=2500000\n')).toBe(2.5)
    expect(parseProgress('frame=1\n')).toBeUndefined()
  })
  it('tidies old copies and stale parts', () => {
    const dir = tempDir()
    const now = Date.now()
    const touch = (n: string, daysOld: number) => {
      const p = path.join(dir, n)
      fs.writeFileSync(p, 'x')
      const t = new Date(now - daysOld * 86_400_000)
      fs.utimesSync(p, t, t)
      return p
    }
    const old = touch('a.vp8.webm', 8)
    const fresh = touch('b.vp8.webm', 1)
    const stale = touch('c.vp8.webm.1.part', 2)
    const running = touch('d.vp8.webm.2.part', 0)
    expect(pruneCopies(dir, { now }).sort()).toEqual([old, stale].sort())
    expect(fs.existsSync(fresh) && fs.existsSync(running)).toBe(true)
  })
})

describe.skipIf(!hasFfmpeg())('startCopy (needs ffmpeg with libvpx)', () => {
  it('makes a VP8/Vorbis copy once, then reuses it', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src,
    ])
    const cacheDir = path.join(dir, 'copies')
    const copy = startCopy(src, { videoCodec: 'h264', audioCodec: 'aac', duration: 1 }, { dir: cacheDir })
    expect(copy.finished()).toBe(false)
    const out = await copy.done
    expect(copy.finished()).toBe(true)
    const codecs = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', out]).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(codecs.sort()).toEqual(['vorbis', 'vp8'])
    expect(fs.readdirSync(cacheDir).filter((n) => n.endsWith('.part'))).toEqual([])
    expect(startCopy(src, { videoCodec: 'h264', audioCodec: 'aac', duration: 1 }, { dir: cacheDir }).path).toBe(out)
  })

  it('ffmpeg accepts the fallback Vorbis encoder, also for mono sound', () => {
    const dir = tempDir()
    const src = path.join(dir, 'tone.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', src])
    const out = path.join(dir, 'tone.webm')
    execFileSync('ffmpeg', copyArgs(src, out, { audioCodec: 'pcm_s16le' }, 'webm', 1, false), { stdio: 'pipe' })
    const codec = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', out])
    expect(codec.toString().trim()).toBe('vorbis')
  })

  it('makes an H.264 + MP3 copy by remuxing the picture', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src,
    ])
    const out = await startCopy(src, { videoCodec: 'h264', audioCodec: 'aac', duration: 1 }, { dir: path.join(dir, 'c'), kind: 'mp4' }).done
    expect(out.endsWith('.h264.mp4')).toBe(true)
    const codecs = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', out]).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(codecs.sort()).toEqual(['h264', 'mp3'])
  })
})

describe('thumbnail', () => {
  it('takes a small frame once per file version, and refuses a file without a picture', async () => {
    const dir = tempDir()
    const film = path.join(dir, 'short.mp4')
    // One second long: the 2 s point is past the end, so the first frame is taken.
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=10:duration=1', '-c:v', 'libx264', film])
    const cache = path.join(dir, 'c')
    const out = await thumbnail(film, { dir: cache })
    expect(out.endsWith('.thumb.jpg')).toBe(true)
    const [w] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width', '-of', 'csv=p=0', out]).toString().trim().split(',')
    expect(Number(w)).toBe(192)
    expect(await thumbnail(film, { dir: cache })).toBe(out)
    expect(fs.readdirSync(cache)).toEqual([path.basename(out)])

    const sound = path.join(dir, 'tone.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', sound])
    await expect(thumbnail(sound, { dir: cache })).rejects.toThrow(/no picture/)
  })
})

describe('needsMp4Copy', () => {
  it('copies films whose sound or picture VS Code cannot decode, and nothing else', () => {
    expect(needsMp4Copy({ videoCodec: 'h264', audioCodec: 'aac' })).toBe(true)
    expect(needsMp4Copy({ videoCodec: 'vp9', audioCodec: 'opus' })).toBe(true)
    expect(needsMp4Copy({ videoCodec: 'hevc', audioCodec: null })).toBe(true)
    expect(needsMp4Copy({ videoCodec: 'h264', audioCodec: 'mp3' })).toBe(false)
    expect(needsMp4Copy({ videoCodec: 'h264', audioCodec: null })).toBe(false)
    expect(needsMp4Copy({ videoCodec: 'vp8', audioCodec: 'vorbis' })).toBe(false)
    expect(needsMp4Copy({ videoCodec: null, audioCodec: 'aac' })).toBe(false)
  })
})

describe('cachedWaveform', () => {
  it('reads the sound once, then answers from disk', async () => {
    const dir = tempDir()
    const sound = path.join(dir, 'tone.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', sound])
    const cache = path.join(dir, 'c')
    const first = await cachedWaveform(sound, 1, { buckets: 50, dir: cache })
    expect(first).toHaveLength(50)
    expect(Math.max(...first)).toBeGreaterThan(0.1)
    // A broken ffmpeg proves the second answer comes from disk.
    const again = await cachedWaveform(sound, 1, { buckets: 50, dir: cache, ffmpegPath: '/nonexistent/ffmpeg' })
    expect(again).toEqual(first.map((p) => Math.round(p * 1000) / 1000))
  })
})

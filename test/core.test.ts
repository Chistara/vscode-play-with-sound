import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BASELINE_CAPS, PeakMeter, encoderThreads, cacheKey, chooseTarget, playsDirectly, detailsFromProbe, ffmpegArgs, formatDetails, frameFileName, parseRate, saveFrame, waveform, parseProgress, playableCopy, playsNatively, probe, pruneCache, wrapCommand } from '../src/core'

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
    const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { stdio: 'pipe' }).toString()
    return encoders.includes('libvpx-vp9') && encoders.includes('libopus')
  } catch {
    return false
  }
}

describe('cacheKey', () => {
  it('changes when the file changes and is stable otherwise', () => {
    const a = cacheKey('/x/a.mp4', { size: 10, mtimeMs: 1 })
    expect(a).toBe(cacheKey('/x/a.mp4', { size: 10, mtimeMs: 1 }))
    expect(a).not.toBe(cacheKey('/x/a.mp4', { size: 11, mtimeMs: 1 }))
    expect(a).not.toBe(cacheKey('/x/a.mp4', { size: 10, mtimeMs: 2 }))
    expect(a).not.toBe(cacheKey('/x/b.mp4', { size: 10, mtimeMs: 1 }))
  })
})

describe('playsNatively', () => {
  it('plays WebM, Ogg, MP3, WAV and FLAC directly', () => {
    for (const f of ['a.webm', 'b.MP3', 'c.wav', 'd.ogg', 'e.opus', 'f.flac']) expect(playsNatively(f)).toBe(true)
  })
  it('converts AAC and H.264 containers', () => {
    for (const f of ['a.mp4', 'b.mov', 'c.m4a', 'd.mkv', 'e.avi', 'f.aac']) expect(playsNatively(f)).toBe(false)
  })
})

const MAC_1_150 = BASELINE_CAPS // seen on VS Code 1.150 for macOS: no VP9, no Opus
const FULL = { ...BASELINE_CAPS, vp9: true, opus: true, flac: true }

describe('what the client decodes', () => {
  it('copies to VP9 + Opus only where both decode, else VP8 + Vorbis', () => {
    expect(chooseTarget(FULL)).toBe('vp9')
    expect(chooseTarget(MAC_1_150)).toBe('vp8')
    expect(chooseTarget({ ...FULL, opus: false })).toBe('vp8')
  })
  it('plays a file directly only when the client decodes every stream', () => {
    const vp9opus = { videoCodec: 'vp9', audioCodec: 'opus' }
    expect(playsDirectly('a.webm', vp9opus, FULL)).toBe(true)
    expect(playsDirectly('a.webm', vp9opus, MAC_1_150)).toBe(false)
    expect(playsDirectly('a.webm', { videoCodec: 'vp8', audioCodec: 'vorbis' }, MAC_1_150)).toBe(true)
    expect(playsDirectly('a.mp3', { audioCodec: 'mp3' }, MAC_1_150)).toBe(true)
    expect(playsDirectly('a.wav', { audioCodec: 'pcm_s16le' }, MAC_1_150)).toBe(true)
    expect(playsDirectly('a.flac', { audioCodec: 'flac' }, MAC_1_150)).toBe(false)
    expect(playsDirectly('a.mp4', { videoCodec: 'vp9' }, FULL)).toBe(false)
    expect(playsDirectly('a.webm', undefined, MAC_1_150)).toBe(true)
  })
})

describe('ffmpegArgs', () => {
  it('encodes VP8 + Vorbis for the vp8 target', () => {
    const args = ffmpegArgs('in.mp4', 'out.webm', { hasVideo: true, hasAudio: true, duration: 1 }, 'vp8')
    expect(args[args.indexOf('-c:v') + 1]).toBe('libvpx')
    expect(args[args.indexOf('-c:a') + 1]).toBe('libvorbis')
    expect(args[args.indexOf('-threads') + 1]).toBe(String(encoderThreads()))
  })
  it('caps encoder threads at 8 and never goes below 1', () => {
    expect(encoderThreads(32)).toBe(8)
    expect(encoderThreads(4)).toBe(4)
    expect(encoderThreads(0)).toBe(1)
  })

  it('makes VP9 and Opus in WebM for a film', () => {
    const args = ffmpegArgs('in.mp4', 'out.webm', { hasVideo: true, hasAudio: true, duration: 1 })
    expect(args).toEqual(expect.arrayContaining(['libvpx-vp9', 'libopus', 'webm']))
  })
  it('drops the picture for an audio file', () => {
    const args = ffmpegArgs('in.m4a', 'out.webm', { hasVideo: false, hasAudio: true, duration: 1 })
    expect(args).toContain('-vn')
    expect(args).not.toContain('libvpx-vp9')
  })
  it('keeps a silent film silent', () => {
    expect(ffmpegArgs('in.mp4', 'o.webm', { hasVideo: true, hasAudio: false, duration: 1 })).toContain('-an')
  })
})

describe('wrapCommand', () => {
  it('uses the systemd slice only on Linux with systemd and a slice named', () => {
    expect(wrapCommand('ffmpeg', ['-i', 'x'], 'batch.slice', 'linux', true)[0]).toBe('systemd-run')
    expect(wrapCommand('ffmpeg', ['-i', 'x'], 'batch.slice', 'linux', false)[0]).toBe('nice')
    expect(wrapCommand('ffmpeg', ['-i', 'x'], '', 'linux', true)[0]).toBe('nice')
    expect(wrapCommand('ffmpeg', ['-i', 'x'], 'batch.slice', 'darwin', false)[0]).toBe('nice')
  })
  it('runs ffmpeg directly on Windows', () => {
    expect(wrapCommand('ffmpeg.exe', ['-i', 'x'], 'batch.slice', 'win32', false)).toEqual(['ffmpeg.exe', ['-i', 'x']])
  })
})

describe('parseProgress', () => {
  it('returns the latest position in seconds', () => {
    expect(parseProgress('out_time_us=500000\nprogress=continue\nout_time_us=1500000\n')).toBe(1.5)
    expect(parseProgress('progress=continue\n')).toBeUndefined()
  })
})

describe('pruneCache', () => {
  it('removes old copies and stale partial files, keeps fresh ones', () => {
    const dir = tempDir()
    const now = Date.now()
    const touch = (n: string, ageDays: number, bytes = 1) => {
      const p = path.join(dir, n)
      fs.writeFileSync(p, Buffer.alloc(bytes))
      const t = (now - ageDays * 86_400_000) / 1000
      fs.utimesSync(p, t, t)
      return p
    }
    const old = touch('old.webm', 8)
    const part = touch('x.webm.1.part', 2)
    const fresh = touch('new.webm', 1)
    const removed = pruneCache(dir, { now })
    expect(removed.sort()).toEqual([old, part].sort())
    expect(fs.existsSync(fresh)).toBe(true)
  })
  it('removes the least recently used copies past the size limit', () => {
    const dir = tempDir()
    const now = Date.now()
    const mk = (n: string, ageDays: number) => {
      const p = path.join(dir, n)
      fs.writeFileSync(p, Buffer.alloc(100))
      const t = (now - ageDays * 86_400_000) / 1000
      fs.utimesSync(p, t, t)
      return p
    }
    const a = mk('a.webm', 3)
    mk('b.webm', 2)
    mk('c.webm', 1)
    expect(pruneCache(dir, { now, maxBytes: 250 })).toEqual([a])
  })
  it('ignores a missing folder', () => {
    expect(pruneCache(path.join(os.tmpdir(), 'pws-does-not-exist'))).toEqual([])
  })
})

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

describe.skipIf(!hasFfmpeg())('playableCopy (needs ffmpeg with libvpx and libopus)', () => {
  it('turns an H.264/AAC film into a VP9/Opus copy once, then reuses it', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src,
    ])
    const cacheDir = path.join(dir, 'cache')
    const progress: number[] = []
    const out = await playableCopy(src, { cacheDir, onProgress: (f) => progress.push(f) })
    const codecs = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', out]).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(codecs.sort()).toEqual(['opus', 'vp9'])
    expect((await probe(out)).hasAudio).toBe(true)
    expect(await playableCopy(src, { cacheDir })).toBe(out)
    expect(fs.readdirSync(cacheDir).filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it('makes a VP8/Vorbis copy for a client without VP9 and Opus, kept apart from the VP9 one', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src,
    ])
    const cacheDir = path.join(dir, 'cache')
    const out = await playableCopy(src, { cacheDir, target: 'vp8' })
    const codecs = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', out]).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(codecs.sort()).toEqual(['vorbis', 'vp8'])
    expect(await playableCopy(src, { cacheDir, target: 'vp9' })).not.toBe(out)
  })

  it('reports a missing ffmpeg clearly', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'film.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.2', '-c:a', 'aac', src])
    await expect(
      playableCopy(src, { cacheDir: path.join(dir, 'c'), ffmpegPath: '/nonexistent/ffmpeg', slice: '' }),
    ).rejects.toThrow()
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

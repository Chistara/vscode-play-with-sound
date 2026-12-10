// @ts-check
// The player page, opened in the user's own browser by the Play with Sound extension. The browser
// decodes the original file itself (H.264, AAC, HEVC in hardware), so nothing is converted. The
// extension's loopback server answers the routes this page uses: media, info, peaks, frame, position.
;(function () {
  const video = /** @type {HTMLVideoElement} */ (document.getElementById('player'))
  const status = /** @type {HTMLElement} */ (document.getElementById('status'))
  const name = document.body.dataset.name || ''
  const say = (/** @type {string} */ text) => {
    status.textContent = text
  }
  // Served by the loopback server (a browser), or inside a VS Code webview that loads the media as
  // its own resources and reaches the server's routes at an absolute address.
  const API = document.body.dataset.api || ''
  const MEDIA = document.body.dataset.media || 'media'
  /** @type {Record<string, string | undefined>} */
  const COPY = { mp4: document.body.dataset.copyMp4, webm: document.body.dataset.copyWebm }
  const webview = Boolean(COPY.mp4 || COPY.webm)
  const api = (/** @type {string} */ route, /** @type {RequestInit} */ init = {}) => fetch(API + route, init)
  const post = (/** @type {string} */ route) => api(route, { method: 'POST' })
  /** Tells the extension's log what the player did (the user's VS Code is not visible to it). */
  const tell = (/** @type {string} */ m) => {
    post(`report?m=${encodeURIComponent(m)}`).catch(() => {})
  }
  tell(`loaded in ${document.body.dataset.inside === '1' ? 'VS Code' : 'a browser'} · version ${document.body.dataset.version || '?'} · ${navigator.userAgent.replace(/^.*?\) /, '')}`)
  for (const ev of ['loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled', 'ended']) {
    video.addEventListener(ev, () => tell(`${ev} at ${video.currentTime.toFixed(1)} s · src ${video.currentSrc.split('/').pop()} · ready ${video.readyState} · net ${video.networkState}`))
  }

  let resumeAt = 0
  let note = ''
  const clock = (/** @type {number} */ t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`

  video.addEventListener('error', () => {
    const code = video.error ? video.error.code : 0
    if (trying) return
    tell(`error ${code} (${video.error ? video.error.message : ''}) on ${video.currentSrc.split('/').pop()}`)
    // The original did not decode after all: fall back to the copy.
    if (!usingCopy && (code === 3 || code === 4)) return void useCopy()
    say(inside
      ? `${name}: VS Code could not play this (code ${code}). Press ↗ (W) to watch the original in your browser.`
      : code === 4
      ? `${name}: this browser cannot decode this file (code 4). Try Safari or Chrome; .avi and some .mkv files play in neither.`
      : `${name}: the file could not be loaded (code ${code}). Is VS Code still open?`)
  })
  video.addEventListener('playing', () => {
    const what = usingCopy ? 'playing a copy VS Code can decode (↗ for the original)' : 'playing the original'
    say(`${name} · ${what}${note}${loopNote()}`)
    note = ''
  })
  video.addEventListener('pause', () => {
    if (!video.ended) say(`${name} · paused at ${clock(video.currentTime)}${loopNote()}`)
  })

  // Inside VS Code (the page in an editor tab) or in the user's own browser.
  const inside = document.body.dataset.inside === '1' || new URLSearchParams(location.search).get('in') === 'vscode'

  // Can this player decode the original? Browsers can (H.264, AAC, HEVC); some VS Code builds
  // decode only VP8 and Vorbis. Codec names are ffprobe's.
  const can = (/** @type {string} */ t) => video.canPlayType(t) !== ''
  /** @type {Record<string, string>} */
  const VIDEO = {
    h264: 'video/mp4; codecs="avc1.640028"',
    hevc: 'video/mp4; codecs="hvc1.1.6.L93.B0"',
    vp9: 'video/webm; codecs="vp9"',
    vp8: 'video/webm; codecs="vp8"',
    av1: 'video/mp4; codecs="av01.0.05M.08"',
  }
  /** @type {Record<string, string>} */
  const AUDIO = {
    aac: 'audio/mp4; codecs="mp4a.40.2"',
    mp3: 'audio/mpeg',
    opus: 'audio/webm; codecs="opus"',
    vorbis: 'audio/webm; codecs="vorbis"',
    flac: 'audio/flac',
  }
  function playsOriginal(/** @type {{ videoCodec: string | null, audioCodec: string | null }} */ d) {
    const v = d.videoCodec
    const a = d.audioCodec
    const okVideo = !v || Boolean(VIDEO[v] && can(VIDEO[v]))
    const okAudio = !a || (a.startsWith('pcm_') ? can('audio/wav') : Boolean(AUDIO[a] && can(AUDIO[a])))
    return okVideo && okAudio
  }

  // The copy: VP8 + Vorbis, played while it is written, then swapped for the finished file (which
  // can be sought anywhere) at the same moment.
  let usingCopy = false
  let pendingResume = 0
  let trying = false

  /** Plays `src` if this player can; false on an error or after 15 s without metadata. */
  function tryPlay(/** @type {string} */ src, /** @type {string} */ label) {
    return new Promise((resolve) => {
      const done = (/** @type {boolean} */ ok, /** @type {string} */ why) => {
        video.removeEventListener('loadedmetadata', onOk)
        video.removeEventListener('error', onErr)
        clearTimeout(timer)
        tell(`${label}: ${ok ? 'opened' : `failed (${why})`}`)
        resolve(ok)
      }
      const onOk = () => done(true, '')
      const onErr = () => done(false, video.error ? `${video.error.code} ${video.error.message}` : 'error')
      const timer = setTimeout(() => done(false, 'no metadata in 15 s'), 15_000)
      video.addEventListener('loadedmetadata', onOk)
      video.addEventListener('error', onErr)
      video.src = src
      video.play().catch(() => {})
    })
  }

  /** The same, from an in-memory copy: avoids the webview's resource route entirely. */
  async function tryBlob(/** @type {string} */ src, /** @type {string} */ label) {
    try {
      const r = await fetch(src)
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const blob = await r.blob()
      tell(`${label}: fetched ${blob.size} bytes, type ${blob.type || 'none'}`)
      return await tryPlay(URL.createObjectURL(blob), label)
    } catch (e) {
      tell(`${label}: could not fetch (${e})`)
      return false
    }
  }

  /** Waits for a copy of `kind` to be made, showing progress; throws if it cannot be made. */
  async function makeCopy(/** @type {string} */ kind) {
    let wait = 0
    for (;;) {
      const r = await api(`copy-status?kind=${kind}&wait=${wait}`)
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`)
      if (d.ready) return
      say(`${name} · making a copy VS Code can play… ${Math.round(d.progress * 100)}%`)
      wait = 1
    }
  }

  /**
   * Inside VS Code: the copies in the order this player most likely plays them (H.264 + MP3 where
   * it decodes H.264, else VP8 + Vorbis), each as a webview resource, then from memory.
   */
  async function playInWebview(/** @type {boolean} */ original, /** @type {boolean} */ hasVideo) {
    trying = true
    usingCopy = true
    try {
      if (original && (await tryPlay(MEDIA, 'original'))) {
        usingCopy = false
        return
      }
      const mp4First = hasVideo && can(VIDEO.h264) && (can('video/mp4; codecs="avc1.640028, mp4a.6B"') || can('audio/mpeg'))
      for (const kind of mp4First ? ['mp4', 'webm'] : ['webm', 'mp4']) {
        const src = COPY[kind]
        if (!src) continue
        try {
          await makeCopy(kind)
        } catch (e) {
          tell(`${kind} copy could not be made: ${e}`)
          continue
        }
        if (await tryPlay(src, `${kind} copy`)) return
        if (await tryBlob(src, `${kind} copy in memory`)) return
      }
      say(`${name}: VS Code could not play this file in any form. Press ↗ (W) to watch the original in your browser.`)
    } finally {
      trying = false
    }
  }
  async function useCopy() {
    if (usingCopy) return
    usingCopy = true
    try {
      const first = await (await api('copy-status?wait=0')).json()
      video.src = 'copy'
      video.play().catch((e) => tell(`play() refused: ${e}`))
      tell(`copy ${first.ready ? 'finished' : 'being written'}`)
      if (first.ready) return
      pendingResume = resumeAt
      resumeAt = 0
      for (;;) {
        say(`${name} · converting for this player, ${Math.round(first.progress * 100)}% · playing as it converts`)
        const d = await (await api('copy-status')).json()
        first.progress = d.progress
        if (d.ready) break
      }
      const t = video.currentTime
      const playing = !video.paused
      tell(`copy finished; switching at ${t.toFixed(1)} s`)
      video.src = 'copy?final'
      video.addEventListener('loadedmetadata', () => {
        video.currentTime = pendingResume > t && t < 1 ? pendingResume : t
        if (playing) video.play().catch(() => {})
        say(`${name} · converted · seek anywhere`)
      }, { once: true })
    } catch (e) {
      say(`${name}: could not make a copy this player can decode (${e}). Use ↗ Original in browser.`)
    }
  }

  // What the file is, where it was left, and which source to play.
  api('info')
    .then((r) => r.json())
    .then((/** @type {{ info: string, resumeAt: number, videoCodec: string | null, audioCodec: string | null }} */ d) => {
      const info = /** @type {HTMLElement} */ (document.getElementById('info'))
      info.textContent = d.info
      info.hidden = !d.info
      resumeAt = d.resumeAt || 0
      const original = playsOriginal(d)
      tell(`codecs ${d.videoCodec}/${d.audioCodec} · plays the original: ${original} · vp8 ${can(VIDEO.vp8)} vp9 ${can(VIDEO.vp9)} vorbis ${can(AUDIO.vorbis)} opus ${can(AUDIO.opus)} h264 ${can(VIDEO.h264)} aac ${can(AUDIO.aac)} mp3 ${can(AUDIO.mp3)} mp4+mp3 ${can('video/mp4; codecs="avc1.640028, mp4a.6B"')} webm ${can('video/webm')}`)
      if (webview) void playInWebview(original, Boolean(d.videoCodec))
      else if (original) video.src = MEDIA
      else void useCopy()
    })
    .catch(() => {
      video.src = MEDIA
    })
  function resume() {
    if (resumeAt > 0 && resumeAt < video.duration) {
      video.currentTime = resumeAt
      note = ` · resumed at ${clock(resumeAt)} (Home: from the start)`
      say(`${name}${note}`)
    }
    resumeAt = 0
  }
  video.addEventListener('loadedmetadata', resume)
  // Browsers start a fresh tab muted or paused; say how to start it rather than sit silently.
  video.addEventListener('canplay', () => {
    const handed = document.body.dataset.note
    if (handed) say(handed)
    else if (video.paused && !video.ended) {
      say(`${name}${note} · press Space or ▶ to play`)
    }
  }, { once: true })

  // Report the position every few seconds, on pause, at the end and when the tab closes.
  let lastSent = 0
  const report = (beacon = false) => {
    if (!video.duration || Math.abs(video.currentTime - lastSent) < 1) return
    lastSent = video.currentTime
    const route = `position?t=${video.currentTime.toFixed(1)}&d=${video.duration.toFixed(1)}`
    if (beacon && navigator.sendBeacon) navigator.sendBeacon(route)
    else post(route).catch(() => {})
  }
  video.addEventListener('timeupdate', () => {
    if (Math.abs(video.currentTime - lastSent) >= 5) report()
  })
  video.addEventListener('pause', () => report())
  video.addEventListener('ended', () => report())
  window.addEventListener('pagehide', () => report(true))

  // Picture in picture: the film floats over every window, the browser's own.
  const tools = /** @type {HTMLElement} */ (document.getElementById('tools'))
  const pipButton = /** @type {HTMLButtonElement} */ (document.getElementById('pip'))
  async function pictureInPicture() {
    try {
      if (document.pictureInPictureElement) return await document.exitPictureInPicture()
      await video.requestPictureInPicture()
    } catch (e) {
      say(`${name}: picture in picture is not available here (${e})`)
    }
  }
  pipButton.addEventListener('click', () => void pictureInPicture())
  // The extension hands a film that floats from an editor tab to the side panel when the tab closes.
  const pipState = (/** @type {boolean} */ on) => post(`pip?on=${on ? 1 : 0}&t=${video.currentTime.toFixed(2)}`).catch(() => {})
  video.addEventListener('enterpictureinpicture', () => {
    tell('picture in picture: on')
    pipState(true)
  })
  video.addEventListener('leavepictureinpicture', () => {
    tell('picture in picture: off')
    pipState(false)
  })

  // Inside VS Code: one button sends the original to the user's own browser, at this moment.
  const webButton = /** @type {HTMLButtonElement} */ (document.getElementById('web'))
  webButton.hidden = !inside
  const toBrowser = () => {
    video.pause()
    post(`browser?t=${(video.currentTime || 0).toFixed(1)}`).catch(() => {})
    say(`${name} · opened the original in your browser`)
  }
  webButton.addEventListener('click', toBrowser)

  // Save the exact frame at full resolution, taken from the original file next to it.
  const frameButton = /** @type {HTMLButtonElement} */ (document.getElementById('frame'))
  async function saveFrame() {
    if (!video.videoWidth) return
    video.pause()
    say(`${name}: saving the frame at ${clock(video.currentTime)}…`)
    try {
      const r = await post(`frame?t=${video.currentTime.toFixed(3)}`)
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`)
      say(`${name}: saved ${d.saved.split(/[\\/]/).pop()} next to the file`)
    } catch (e) {
      say(`${name}: could not save the frame (${e})`)
    }
  }
  frameButton.addEventListener('click', () => void saveFrame())
  video.addEventListener('loadedmetadata', () => {
    tools.hidden = false
    // An audio file has no picture to float or save.
    if (!video.videoWidth) pipButton.hidden = frameButton.hidden = true
  })

  // Phone safe areas over a vertical (9:16) film: what the app's own interface covers, and where
  // text stays readable. On a 1080 × 1920 frame. Story is measured from iPhone 16 Pro screenshots of
  // Instagram Stories; Reels/Shorts is an estimate (no platform publishes one for organic posts).
  const ZONES = [
    {
      id: 'Story',
      estimated: false,
      text: { x0: 64, y0: 200, x1: 1016, y1: 1840 },
      covers: [
        { label: 'progress bar, name, close', x0: 0, y0: 0, x1: 1080, y1: 200 },
        { label: 'mute', x0: 960, y0: 1800, x1: 1080, y1: 1920 },
      ],
    },
    {
      id: 'Reels / Shorts',
      estimated: true,
      text: { x0: 64, y0: 200, x1: 930, y1: 1440 },
      covers: [
        { label: 'top bar', x0: 0, y0: 0, x1: 1080, y1: 200 },
        { label: 'caption and buttons', x0: 0, y0: 1440, x1: 1080, y1: 1920 },
        { label: 'button rail', x0: 930, y0: 200, x1: 1080, y1: 1440 },
      ],
    },
  ]
  const zonesCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('zones'))
  const safeButton = /** @type {HTMLButtonElement} */ (document.getElementById('safe'))
  let zoneIndex = -1
  const isVertical = () => video.videoWidth > 0 && Math.abs(video.videoWidth / video.videoHeight - 9 / 16) < 0.02

  function drawZones() {
    const zone = ZONES[zoneIndex]
    zonesCanvas.hidden = !zone
    const label = `Safe areas: ${zone ? zone.id + (zone.estimated ? ' (estimated)' : '') : 'off'}`
    const span = safeButton.querySelector('.l')
    if (span) span.textContent = ` ${label}`
    safeButton.title = `Phone safe areas for vertical films (G) · now: ${label}`
    if (!zone) return
    const ratio = window.devicePixelRatio || 1
    const w = video.clientWidth
    const h = video.clientHeight
    zonesCanvas.style.width = `${w}px`
    zonesCanvas.style.height = `${h}px`
    zonesCanvas.width = Math.round(w * ratio)
    zonesCanvas.height = Math.round(h * ratio)
    const g = /** @type {CanvasRenderingContext2D} */ (zonesCanvas.getContext('2d'))
    g.scale((w * ratio) / 1080, (h * ratio) / 1920)
    g.font = '600 30px system-ui, sans-serif'
    g.textBaseline = 'top'
    for (const c of zone.covers) {
      g.fillStyle = 'rgba(220, 40, 60, 0.30)'
      g.fillRect(c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0)
      g.fillStyle = 'rgba(255, 255, 255, 0.9)'
      // Each cover's label in its top-left corner; the top band's label goes to the top so the
      // text-area label can sit at its foot.
      g.fillText(c.label, c.x0 + 16, c.y0 + 14, c.x1 - c.x0 - 32)
    }
    const t = zone.text
    g.setLineDash([18, 12])
    g.lineWidth = 4
    g.strokeStyle = 'rgba(80, 230, 140, 0.95)'
    g.strokeRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0)
    g.setLineDash([])
    // The label sits just above the box, over the covered band, never over the film's own content.
    g.fillStyle = 'rgba(80, 230, 140, 0.95)'
    g.textBaseline = 'bottom'
    g.fillText(`text area · ${zone.id}${zone.estimated ? ' · estimated' : ''}`, t.x0 + 4, t.y0 - 10, t.x1 - t.x0 - 8)
  }
  const cycleZones = () => {
    if (!isVertical()) return
    zoneIndex = zoneIndex + 1 >= ZONES.length ? -1 : zoneIndex + 1
    drawZones()
  }
  safeButton.addEventListener('click', cycleZones)
  video.addEventListener('loadedmetadata', () => {
    safeButton.hidden = !isVertical()
  })
  new ResizeObserver(() => zoneIndex >= 0 && drawZones()).observe(video)

  // The waveform under the player: the sound's outline, the played part filled, click or drag to seek.
  const wave = /** @type {HTMLCanvasElement} */ (document.getElementById('wave'))
  /** @type {number[]} */
  let peaks = []
  function drawWave() {
    if (!peaks.length) return
    const ratio = window.devicePixelRatio || 1
    const w = Math.max(200, Math.min(video.clientWidth || 640, document.body.clientWidth - 16))
    const h = 48
    wave.style.width = `${w}px`
    wave.style.height = `${h}px`
    wave.width = Math.round(w * ratio)
    wave.height = Math.round(h * ratio)
    const g = /** @type {CanvasRenderingContext2D} */ (wave.getContext('2d'))
    g.scale(ratio, ratio)
    const style = getComputedStyle(document.body)
    const played = style.getPropertyValue('--vscode-progressBar-background').trim() || '#3794ff'
    const rest = style.getPropertyValue('--vscode-descriptionForeground').trim() || '#888'
    const progress = video.duration ? video.currentTime / video.duration : 0
    const bar = w / peaks.length
    if (loopA !== null && video.duration) {
      const x0 = (loopA / video.duration) * w
      const x1 = ((loopB ?? loopA) / video.duration) * w
      g.fillStyle = played
      g.globalAlpha = 0.18
      g.fillRect(x0, 0, Math.max(2, x1 - x0), h)
      g.globalAlpha = 0.9
      g.fillRect(x0 - 0.5, 0, 1, h)
      if (loopB !== null) g.fillRect(x1 - 0.5, 0, 1, h)
    }
    for (let i = 0; i < peaks.length; i++) {
      const x = i * bar
      const amp = Math.max(1, peaks[i] * (h - 4))
      g.fillStyle = i / peaks.length <= progress ? played : rest
      g.globalAlpha = i / peaks.length <= progress ? 1 : 0.55
      g.fillRect(x, (h - amp) / 2, Math.max(1, bar - 0.3), amp)
    }
    g.globalAlpha = 1
    g.fillStyle = played
    g.fillRect(progress * w - 1, 0, 2, h)
  }
  const seekFromWave = (/** @type {PointerEvent} */ e) => {
    if (!video.duration) return
    const r = wave.getBoundingClientRect()
    video.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * video.duration
  }
  wave.addEventListener('pointerdown', (e) => {
    wave.setPointerCapture(e.pointerId)
    seekFromWave(e)
  })
  wave.addEventListener('pointermove', (e) => {
    if (wave.hasPointerCapture(e.pointerId)) seekFromWave(e)
  })
  let waveFrame = 0
  const redrawWave = () => {
    if (waveFrame) return
    waveFrame = requestAnimationFrame(() => {
      waveFrame = 0
      drawWave()
    })
  }
  video.addEventListener('timeupdate', redrawWave)
  video.addEventListener('seeked', redrawWave)
  new ResizeObserver(redrawWave).observe(document.body)

  // A–B loop: A marks the start, B the end, and that part repeats until Esc. For reviewing one line of a film.
  /** @type {number | null} */
  let loopA = null
  /** @type {number | null} */
  let loopB = null
  const clockTenths = (/** @type {number} */ t) => {
    const m = Math.floor(t / 60)
    return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`
  }
  const looping = () => loopA !== null && loopB !== null
  function loopNote() {
    return looping() ? ` · repeating ${clockTenths(/** @type {number} */ (loopA))}–${clockTenths(/** @type {number} */ (loopB))} · Esc stops` : ''
  }
  function markLoop(/** @type {'a' | 'b'} */ which) {
    if (which === 'a') loopA = video.currentTime
    else loopB = video.currentTime
    if (loopA !== null && loopB !== null && loopB < loopA) [loopA, loopB] = [loopB, loopA]
    if (loopA !== null && loopB !== null && loopB - loopA < 0.2) loopB = null
    if (looping()) {
      say(`${name}${loopNote()}`)
      video.currentTime = /** @type {number} */ (loopA)
      video.play().catch(() => {})
    } else {
      const missing = loopA === null ? 'A for the start' : 'B for the end'
      say(`${name} · loop point at ${clockTenths(/** @type {number} */ (loopA ?? loopB))} · press ${missing}`)
    }
    redrawWave()
  }
  function clearLoop() {
    if (loopA === null && loopB === null) return
    loopA = loopB = null
    say(`${name} · A–B loop off`)
    redrawWave()
  }
  // timeupdate fires only about four times a second, so the loop end is watched every frame while playing.
  let watching = false
  function keepInLoop() {
    if (video.paused || !looping()) {
      watching = false
      return
    }
    if (video.currentTime >= /** @type {number} */ (loopB)) video.currentTime = /** @type {number} */ (loopA)
    requestAnimationFrame(keepInLoop)
  }
  video.addEventListener('play', () => {
    if (watching || !looping()) return
    watching = true
    requestAnimationFrame(keepInLoop)
  })
  video.addEventListener('ended', () => {
    if (!looping()) return
    video.currentTime = /** @type {number} */ (loopA)
    video.play().catch(() => {})
  })

  // Keyboard: the shortcuts of the common web players, plus frame stepping for review work.
  const FRAME = 1 / 30
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3]
  const seek = (/** @type {number} */ t) => {
    video.currentTime = Math.min(Math.max(0, t), video.duration || t)
  }
  const setSpeed = (/** @type {number} */ step) => {
    const i = SPEEDS.indexOf(video.playbackRate)
    video.playbackRate = SPEEDS[Math.min(Math.max(0, (i < 0 ? 3 : i) + step), SPEEDS.length - 1)]
    say(`${name} · speed ${video.playbackRate}×`)
  }
  const KEYS = [
    ['Space / K', 'play, pause'],
    ['← / →', 'back / forward 5 s'],
    ['J / L', 'back / forward 10 s'],
    [', / .', 'one frame back / forward'],
    ['0 – 9', 'jump to 0 – 90 %'],
    ['↑ / ↓', 'volume'],
    ['M', 'mute'],
    ['[ / ] / \\', 'slower / faster / normal speed'],
    ['A / B', 'mark the start / end of a part to repeat'],
    ['Esc', 'stop repeating'],
    ['R', 'loop the whole file'],
    ['P', 'picture in picture'],
    ['S', 'save this frame as a PNG'],
    ['G', 'phone safe areas (vertical films)'],
    ['F', 'full screen'],
    ['W', 'the original in your browser (inside VS Code)'],
    ['?', 'these keys'],
  ]
  const help = /** @type {HTMLElement} */ (document.getElementById('help'))
  help.append(...KEYS.map(([k, what]) => {
    const row = document.createElement('div')
    const kbd = document.createElement('kbd')
    kbd.textContent = k
    row.append(kbd, ` ${what}`)
    return row
  }))
  const toggleHelp = () => {
    help.hidden = !help.hidden
  }
  const keysButton = /** @type {HTMLButtonElement} */ (document.getElementById('keys'))
  keysButton.addEventListener('click', toggleHelp)
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const actions = /** @type {Record<string, () => void>} */ ({
      ' ': () => (video.paused ? video.play().catch(() => {}) : video.pause()),
      k: () => (video.paused ? video.play().catch(() => {}) : video.pause()),
      ArrowLeft: () => seek(video.currentTime - 5),
      ArrowRight: () => seek(video.currentTime + 5),
      j: () => seek(video.currentTime - 10),
      l: () => seek(video.currentTime + 10),
      ',': () => { video.pause(); seek(video.currentTime - FRAME) },
      '.': () => { video.pause(); seek(video.currentTime + FRAME) },
      Home: () => seek(0),
      End: () => seek(video.duration),
      ArrowUp: () => { video.volume = Math.min(1, video.volume + 0.1) },
      ArrowDown: () => { video.volume = Math.max(0, video.volume - 0.1) },
      m: () => { video.muted = !video.muted },
      '[': () => setSpeed(-1),
      ']': () => setSpeed(1),
      '\\': () => { video.playbackRate = 1; setSpeed(0) },
      a: () => markLoop('a'),
      b: () => markLoop('b'),
      Escape: () => (help.hidden ? clearLoop() : toggleHelp()),
      r: () => { video.loop = !video.loop; say(`${name} · loop ${video.loop ? 'on' : 'off'}`) },
      p: () => void pictureInPicture(),
      s: () => void saveFrame(),
      g: cycleZones,
      w: () => inside && toBrowser(),
      '?': toggleHelp,
      f: () => (document.fullscreenElement ? document.exitFullscreen() : video.requestFullscreen()).catch(() => {}),
    })
    const digit = /^[0-9]$/.test(e.key) ? Number(e.key) : -1
    const act = actions[e.key] ?? (digit >= 0 ? () => seek((video.duration || 0) * digit / 10) : undefined)
    if (!act) return
    e.preventDefault()
    act()
  })

  // The waveform is read from the original file on the machine that holds it; long files take a moment.
  api('peaks')
    .then((r) => r.json())
    .then((/** @type {{ peaks: number[] }} */ d) => {
      if (!Array.isArray(d.peaks) || !d.peaks.length) return
      peaks = d.peaks
      wave.hidden = false
      drawWave()
    })
    .catch(() => {})
})()

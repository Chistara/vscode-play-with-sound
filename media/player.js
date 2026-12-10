// @ts-check
// The player page of the Play with Sound extension: in a VS Code editor tab or side panel, or in the
// user's own browser. The extension's loopback server answers the routes this page uses: info,
// peaks, copy, frame, position, pip, browser, report.
;(function () {
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
  const app = $('app')
  const video = /** @type {HTMLVideoElement} */ ($('player'))
  const name = document.body.dataset.name || ''
  if (!document.title) document.title = name

  // Notes fade over the film after a few seconds; errors stay until the next note.
  const toast = $('toast')
  let toastTimer = 0
  function say(/** @type {string} */ text, ms = 2600) {
    clearTimeout(toastTimer)
    toast.textContent = text
    toast.classList.remove('error')
    toast.classList.add('show')
    if (ms > 0) toastTimer = window.setTimeout(() => toast.classList.remove('show'), ms)
  }
  function sayError(/** @type {string} */ text) {
    say(text, 0)
    toast.classList.add('error')
  }

  // Served by the loopback server (a browser), or inside a VS Code webview that loads the media as
  // its own resources and reaches the server's routes at an absolute address.
  const API = document.body.dataset.api || ''
  const MEDIA = document.body.dataset.media || 'media'
  /** @type {Record<string, string | undefined>} */
  const COPY = { mp4: document.body.dataset.copyMp4, webm: document.body.dataset.copyWebm }
  const webview = Boolean(COPY.mp4 || COPY.webm)
  const inside = document.body.dataset.inside === '1' || new URLSearchParams(location.search).get('in') === 'vscode'
  const api = (/** @type {string} */ route, /** @type {RequestInit} */ init = {}) => fetch(API + route, init)
  const post = (/** @type {string} */ route) => api(route, { method: 'POST' })
  /** Tells the extension's log what the player did (the user's VS Code is not visible to it). */
  const tell = (/** @type {string} */ m) => {
    post(`report?m=${encodeURIComponent(m)}`).catch(() => {})
  }
  tell(`loaded in ${inside ? 'VS Code' : 'a browser'} · version ${document.body.dataset.version || '?'} · ${navigator.userAgent.replace(/^.*?\) /, '')}`)
  for (const ev of ['loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled', 'ended']) {
    video.addEventListener(ev, () => tell(`${ev} at ${video.currentTime.toFixed(1)} s · src ${video.currentSrc.split('/').pop()} · ready ${video.readyState} · net ${video.networkState}`))
  }

  let resumeAt = 0
  const clock = (/** @type {number} */ t) => {
    t = Math.max(0, Math.floor(t || 0))
    const h = Math.floor(t / 3600)
    const m = Math.floor((t % 3600) / 60)
    const s = String(t % 60).padStart(2, '0')
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
  }

  video.addEventListener('error', () => {
    const code = video.error ? video.error.code : 0
    if (trying) return
    tell(`error ${code} (${video.error ? video.error.message : ''}) on ${video.currentSrc.split('/').pop()}`)
    // The original did not decode after all: fall back to the copy.
    if (!usingCopy && (code === 3 || code === 4)) return void useCopy()
    sayError(inside
      ? `VS Code could not play this (code ${code}). Press W to watch the original in your browser.`
      : code === 4
      ? 'This browser cannot decode this file. Try Safari or Chrome; .avi and some .mkv files play in neither.'
      : `The file could not be loaded (code ${code}). Is VS Code still open?`)
  })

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
      say(`Making a copy VS Code can play… ${Math.round(d.progress * 100)}%`, 0)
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
      sayError('VS Code could not play this file in any form. Press W to watch the original in your browser.')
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
        say(`Converting for this player, ${Math.round(first.progress * 100)}% · playing as it converts`, 0)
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
        say('Converted · seek anywhere')
      }, { once: true })
    } catch (e) {
      sayError(`Could not make a copy this player can decode (${e}).`)
    }
  }


  // What the file is, where it was left, and which source to play.
  const info = $('info')
  api('info')
    .then((r) => r.json())
    .then((/** @type {{ info: string, resumeAt: number, videoCodec: string | null, audioCodec: string | null }} */ d) => {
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
  video.addEventListener('loadedmetadata', () => {
    if (resumeAt > 0 && resumeAt < video.duration - 1) {
      video.currentTime = resumeAt
      say(`Resumed at ${clock(resumeAt)} · Home starts over`)
    }
    resumeAt = 0
    // A sound file has no picture to float, save or measure.
    const audio = !video.videoWidth
    app.classList.toggle('audio', audio)
    pipButton.hidden = audio || !document.pictureInPictureEnabled
    fullButton.hidden = audio
    menuItem('frame').hidden = audio
    menuItem('safe').hidden = !isVertical()
    menuItem('web').hidden = !inside
    drawControls()
  })
  // VS Code and browsers refuse to start sound on their own: offer the one click it needs.
  const bigPlay = $('bigplay')
  video.addEventListener('canplay', () => {
    const handed = document.body.dataset.note
    if (handed) say(handed, 8000)
    bigPlay.hidden = !video.paused || app.classList.contains('audio')
  }, { once: true })
  video.addEventListener('play', () => {
    bigPlay.hidden = true
  })

  // Report the position every few seconds, on pause, at the end and when the tab closes.
  let lastSent = 0
  const report = (beacon = false) => {
    if (!video.duration || Math.abs(video.currentTime - lastSent) < 1) return
    lastSent = video.currentTime
    const route = `position?t=${video.currentTime.toFixed(1)}&d=${video.duration.toFixed(1)}`
    if (beacon && navigator.sendBeacon) navigator.sendBeacon(API + route)
    else post(route).catch(() => {})
  }
  video.addEventListener('timeupdate', () => {
    if (Math.abs(video.currentTime - lastSent) >= 5) report()
  })
  video.addEventListener('pause', () => report())
  video.addEventListener('ended', () => report())
  window.addEventListener('pagehide', () => report(true))

  // The control bar.
  const playButton = /** @type {HTMLButtonElement} */ ($('play'))
  const muteButton = /** @type {HTMLButtonElement} */ ($('mute'))
  const speedButton = /** @type {HTMLButtonElement} */ ($('speed'))
  const pipButton = /** @type {HTMLButtonElement} */ ($('pip'))
  const fullButton = /** @type {HTMLButtonElement} */ ($('full'))
  const time = $('time')
  const togglePlay = () => (video.paused || video.ended ? video.play().catch(() => {}) : video.pause())
  playButton.addEventListener('click', togglePlay)
  bigPlay.addEventListener('click', togglePlay)
  video.addEventListener('click', togglePlay)
  video.addEventListener('dblclick', () => toggleFull())
  function drawControls() {
    const playing = !video.paused && !video.ended
    playButton.innerHTML = (playing ? playButton.dataset.pause : playButton.dataset.play) || ''
    playButton.title = playing ? 'Pause (Space)' : 'Play (Space)'
    const quiet = video.muted || video.volume === 0
    muteButton.innerHTML = (quiet ? muteButton.dataset.off : muteButton.dataset.on) || ''
    muteButton.title = `${quiet ? 'Unmute' : 'Mute'} (M) · volume ${Math.round(video.volume * 100)} % (↑ ↓)`
    speedButton.textContent = `${video.playbackRate}×`
    time.textContent = video.duration ? `${clock(video.currentTime)} / ${clock(video.duration)}` : clock(video.currentTime)
  }
  for (const ev of ['play', 'pause', 'ended', 'volumechange', 'ratechange', 'durationchange']) video.addEventListener(ev, drawControls)
  video.addEventListener('timeupdate', () => {
    time.textContent = video.duration ? `${clock(video.currentTime)} / ${clock(video.duration)}` : clock(video.currentTime)
  })
  muteButton.addEventListener('click', () => {
    video.muted = !video.muted
  })
  muteButton.addEventListener('wheel', (e) => {
    e.preventDefault()
    video.muted = false
    video.volume = Math.min(1, Math.max(0, video.volume - Math.sign(e.deltaY) * 0.05))
  }, { passive: false })

  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3]
  const setSpeed = (/** @type {number} */ step) => {
    const i = SPEEDS.indexOf(video.playbackRate)
    video.playbackRate = SPEEDS[Math.min(Math.max(0, (i < 0 ? 3 : i) + step), SPEEDS.length - 1)]
    say(`Speed ${video.playbackRate}×`, 1200)
  }
  // A click steps through the useful speeds, faster first; a right-click goes slower.
  const CLICK_SPEEDS = [1, 1.25, 1.5, 2, 0.5, 0.75]
  speedButton.addEventListener('click', () => {
    const i = CLICK_SPEEDS.indexOf(video.playbackRate)
    video.playbackRate = CLICK_SPEEDS[(i + 1) % CLICK_SPEEDS.length]
  })
  speedButton.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    setSpeed(-1)
  })

  // Picture in picture: the film floats over every window.
  async function pictureInPicture() {
    try {
      if (document.pictureInPictureElement) return await document.exitPictureInPicture()
      await video.requestPictureInPicture()
    } catch (e) {
      say(`Picture in picture is not available here (${e instanceof Error ? e.message : e})`)
    }
  }
  pipButton.addEventListener('click', () => void pictureInPicture())
  // The extension hands a film that floats from an editor tab to the side panel when the tab closes.
  const host = document.body.dataset.host || 'browser'
  const pipState = (/** @type {boolean} */ on) =>
    post(`pip?on=${on ? 1 : 0}&t=${video.currentTime.toFixed(2)}&playing=${video.paused ? 0 : 1}&host=${host}`).catch(() => {})
  video.addEventListener('enterpictureinpicture', () => {
    tell('picture in picture: on')
    pipState(true)
  })
  video.addEventListener('leavepictureinpicture', () => {
    tell(`picture in picture: off, ${video.paused ? 'paused' : 'still playing'}`)
    // Still playing means «back to tab»: the extension brings this player to the front. The film
    // can come back undrawn after floating, so it is laid out again.
    pipState(false)
    video.style.display = 'none'
    void video.offsetHeight
    video.style.display = ''
  })

  // Full screen: the page, so the bar stays; it fades when the pointer rests.
  function toggleFull() {
    const go = document.fullscreenElement ? document.exitFullscreen() : app.requestFullscreen()
    go.catch(() => say('Full screen is not allowed here; try picture in picture (P)'))
  }
  fullButton.addEventListener('click', toggleFull)
  let idleTimer = 0
  document.addEventListener('pointermove', () => {
    app.classList.remove('idle')
    clearTimeout(idleTimer)
    if (document.fullscreenElement) idleTimer = window.setTimeout(() => app.classList.add('idle'), 2200)
  })

  // The menu of rarer tools.
  const moreButton = /** @type {HTMLButtonElement} */ ($('more'))
  const menu = $('menu')
  const menuItem = (/** @type {string} */ act) => /** @type {HTMLButtonElement} */ (menu.querySelector(`[data-act="${act}"]`))
  const setMenu = (/** @type {boolean} */ open) => {
    menu.hidden = !open
    moreButton.setAttribute('aria-expanded', String(open))
    if (open) help.hidden = true
  }
  moreButton.addEventListener('click', (e) => {
    e.stopPropagation()
    setMenu(menu.hidden)
  })
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(/** @type {Node} */ (e.target))) setMenu(false)
  })
  menu.addEventListener('click', (e) => {
    const item = /** @type {HTMLElement} */ (e.target).closest('[data-act]')
    if (!item) return
    const act = /** @type {HTMLElement} */ (item).dataset.act
    if (act !== 'safe') setMenu(false)
    if (act === 'frame') void saveFrame()
    if (act === 'safe') cycleZones()
    if (act === 'loop') markLoop(loopA === null || looping() ? 'a' : 'b')
    if (act === 'web') toBrowser()
    if (act === 'keys') toggleHelp()
  })

  // Inside VS Code: the original in the user's own browser, at this moment.
  const toBrowser = () => {
    if (!inside) return
    video.pause()
    post(`browser?t=${(video.currentTime || 0).toFixed(1)}`).catch(() => {})
    say('Opened the original in your browser')
  }

  // Save the exact frame at full resolution, taken from the original file next to it.
  async function saveFrame() {
    if (!video.videoWidth) return
    video.pause()
    say(`Saving the frame at ${clock(video.currentTime)}…`, 0)
    try {
      const r = await post(`frame?t=${video.currentTime.toFixed(3)}`)
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`)
      say(`Saved ${d.saved.split(/[\\/]/).pop()} next to the file`, 4000)
    } catch (e) {
      sayError(`Could not save the frame (${e})`)
    }
  }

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
  const zonesCanvas = /** @type {HTMLCanvasElement} */ ($('zones'))
  let zoneIndex = -1
  const isVertical = () => video.videoWidth > 0 && Math.abs(video.videoWidth / video.videoHeight - 9 / 16) < 0.02

  function drawZones() {
    const zone = ZONES[zoneIndex]
    zonesCanvas.hidden = !zone
    $('safeState').textContent = zone ? zone.id + (zone.estimated ? ' (estimated)' : '') : 'off'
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
      g.fillText(c.label, c.x0 + 16, c.y0 + 14, c.x1 - c.x0 - 32)
    }
    const t = zone.text
    g.setLineDash([18, 12])
    g.lineWidth = 4
    g.strokeStyle = 'rgba(80, 230, 140, 0.95)'
    g.strokeRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0)
    g.setLineDash([])
    g.fillStyle = 'rgba(80, 230, 140, 0.95)'
    g.textBaseline = 'bottom'
    g.fillText(`text area · ${zone.id}${zone.estimated ? ' · estimated' : ''}`, t.x0 + 4, t.y0 - 10, t.x1 - t.x0 - 8)
  }
  const cycleZones = () => {
    if (!isVertical()) return
    zoneIndex = zoneIndex + 1 >= ZONES.length ? -1 : zoneIndex + 1
    drawZones()
    say(`Safe areas: ${$('safeState').textContent}`, 1500)
  }
  new ResizeObserver(() => zoneIndex >= 0 && drawZones()).observe(video)

  // The timeline is the waveform: the sound's outline, the played part in the accent colour.
  // Without sound (or before the waveform arrives) it is a plain track.
  const seekBox = $('seek')
  const wave = /** @type {HTMLCanvasElement} */ ($('wave'))
  /** @type {number[]} */
  let peaks = []
  let hoverX = -1
  function drawWave() {
    const ratio = window.devicePixelRatio || 1
    const w = seekBox.clientWidth
    const h = seekBox.clientHeight
    if (!w || !h) return
    wave.width = Math.round(w * ratio)
    wave.height = Math.round(h * ratio)
    const g = /** @type {CanvasRenderingContext2D} */ (wave.getContext('2d'))
    g.scale(ratio, ratio)
    const style = getComputedStyle(document.documentElement)
    const played = style.getPropertyValue('--accent').trim() || '#4aa3ff'
    const rest = style.getPropertyValue('--muted').trim() || '#888'
    const d = video.duration || 0
    const progress = d ? video.currentTime / d : 0
    if (loopA !== null && d) {
      const x0 = (loopA / d) * w
      const x1 = ((loopB ?? loopA) / d) * w
      g.fillStyle = played
      g.globalAlpha = 0.16
      g.fillRect(x0, 0, Math.max(2, x1 - x0), h)
      g.globalAlpha = 0.9
      g.fillRect(x0 - 0.5, 0, 1, h)
      if (loopB !== null) g.fillRect(x1 - 0.5, 0, 1, h)
    }
    if (peaks.length) {
      // One bar per 3 px, each the loudest of the peaks it covers.
      const bars = Math.max(20, Math.floor(w / 3))
      for (let i = 0; i < bars; i++) {
        const from = Math.floor((i / bars) * peaks.length)
        const to = Math.max(from + 1, Math.floor(((i + 1) / bars) * peaks.length))
        let p = 0
        for (let k = from; k < to; k++) p = Math.max(p, peaks[k])
        const amp = Math.max(2, p * (h - 6))
        const done = (i + 0.5) / bars <= progress
        g.fillStyle = done ? played : rest
        g.globalAlpha = done ? 1 : 0.45
        g.fillRect(i * 3, (h - amp) / 2, 2, amp)
      }
    } else {
      g.fillStyle = rest
      g.globalAlpha = 0.35
      g.fillRect(0, h / 2 - 2, w, 4)
      g.globalAlpha = 1
      g.fillStyle = played
      g.fillRect(0, h / 2 - 2, progress * w, 4)
    }
    g.globalAlpha = 1
    if (hoverX >= 0) {
      g.fillStyle = rest
      g.globalAlpha = 0.6
      g.fillRect(hoverX - 0.5, 0, 1, h)
      g.globalAlpha = 1
    }
    g.fillStyle = played
    g.fillRect(Math.round(progress * w) - 1, 2, 2, h - 4)
  }
  const fraction = (/** @type {PointerEvent} */ e) => {
    const r = seekBox.getBoundingClientRect()
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
  }
  seekBox.addEventListener('pointerdown', (e) => {
    seekBox.setPointerCapture(e.pointerId)
    if (video.duration) video.currentTime = fraction(e) * video.duration
  })
  seekBox.addEventListener('pointermove', (e) => {
    hoverX = fraction(e) * seekBox.clientWidth
    seekBox.title = video.duration ? clock(fraction(e) * video.duration) : ''
    if (seekBox.hasPointerCapture(e.pointerId) && video.duration) video.currentTime = fraction(e) * video.duration
    redrawWave()
  })
  seekBox.addEventListener('pointerleave', () => {
    hoverX = -1
    redrawWave()
  })
  let waveFrame = 0
  const redrawWave = () => {
    if (waveFrame) return
    waveFrame = requestAnimationFrame(() => {
      waveFrame = 0
      drawWave()
    })
  }
  // Smooth while playing: redraw every frame, not only on the four timeupdates a second.
  const tick = () => {
    drawWave()
    if (!video.paused) requestAnimationFrame(tick)
  }
  video.addEventListener('play', () => requestAnimationFrame(tick))
  for (const ev of ['timeupdate', 'seeked', 'durationchange', 'loadedmetadata']) video.addEventListener(ev, redrawWave)
  new ResizeObserver(redrawWave).observe(seekBox)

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
  function markLoop(/** @type {'a' | 'b'} */ which) {
    if (which === 'a' && looping()) loopB = null
    if (which === 'a') loopA = video.currentTime
    else loopB = video.currentTime
    if (loopA !== null && loopB !== null && loopB < loopA) [loopA, loopB] = [loopB, loopA]
    if (loopA !== null && loopB !== null && loopB - loopA < 0.2) loopB = null
    if (looping()) {
      say(`Repeating ${clockTenths(/** @type {number} */ (loopA))}–${clockTenths(/** @type {number} */ (loopB))} · Esc stops`, 4000)
      video.currentTime = /** @type {number} */ (loopA)
      video.play().catch(() => {})
    } else {
      say(`Start marked at ${clockTenths(/** @type {number} */ (loopA ?? loopB))} · now press B at the end`, 4000)
    }
    redrawWave()
  }
  function clearLoop() {
    if (loopA === null && loopB === null) return false
    loopA = loopB = null
    say('Repeat off', 1500)
    redrawWave()
    return true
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
  const seek = (/** @type {number} */ t) => {
    video.currentTime = Math.min(Math.max(0, t), video.duration || t)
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
  const help = $('help')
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
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const volume = (/** @type {number} */ step) => {
      video.muted = false
      video.volume = Math.min(1, Math.max(0, video.volume + step))
      say(`Volume ${Math.round(video.volume * 100)} %`, 900)
    }
    const actions = /** @type {Record<string, () => void>} */ ({
      ' ': togglePlay,
      k: togglePlay,
      ArrowLeft: () => seek(video.currentTime - 5),
      ArrowRight: () => seek(video.currentTime + 5),
      j: () => seek(video.currentTime - 10),
      l: () => seek(video.currentTime + 10),
      ',': () => { video.pause(); seek(video.currentTime - FRAME) },
      '.': () => { video.pause(); seek(video.currentTime + FRAME) },
      Home: () => seek(0),
      End: () => seek(video.duration),
      ArrowUp: () => volume(0.1),
      ArrowDown: () => volume(-0.1),
      m: () => { video.muted = !video.muted },
      '[': () => setSpeed(-1),
      ']': () => setSpeed(1),
      '\\': () => { video.playbackRate = 1; setSpeed(0) },
      a: () => markLoop('a'),
      b: () => markLoop('b'),
      Escape: () => {
        if (!menu.hidden) return setMenu(false)
        if (!help.hidden) return toggleHelp()
        clearLoop()
      },
      r: () => { video.loop = !video.loop; say(`Loop ${video.loop ? 'on' : 'off'}`, 1500) },
      p: () => void pictureInPicture(),
      s: () => void saveFrame(),
      g: cycleZones,
      w: toBrowser,
      '?': toggleHelp,
      f: toggleFull,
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
      drawWave()
    })
    .catch(() => {})
  drawControls()
})()

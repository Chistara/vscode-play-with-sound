// @ts-check
// The player page. It tries each source the extension offers in order, and reports to the
// "Play with Sound" output channel what the client can decode when every source fails.
;(function () {
  // @ts-ignore acquireVsCodeApi is provided by the VS Code webview host
  const vscode = acquireVsCodeApi()
  const video = /** @type {HTMLVideoElement} */ (document.getElementById('player'))
  const status = /** @type {HTMLElement} */ (document.getElementById('status'))
  const name = document.body.dataset.name || ''
  const BLOB_LIMIT = 300 * 1024 * 1024

  /** @type {string[]} */
  let sources = []
  let resumeAt = 0
  let index = -1
  let triedBlob = false

  const log = (/** @type {string} */ text) => vscode.postMessage({ type: 'log', text })
  const say = (/** @type {string} */ text) => {
    status.textContent = text
    log(text)
  }

  const KINDS = {
    'webm vp9+opus': 'video/webm; codecs="vp9,opus"',
    'webm vp8+vorbis': 'video/webm; codecs="vp8,vorbis"',
    'mp4 h264+aac': 'video/mp4; codecs="avc1.42E01E,mp4a.40.2"',
    mp3: 'audio/mpeg',
    'ogg opus': 'audio/ogg; codecs="opus"',
  }

  async function diagnose() {
    const can = Object.entries(KINDS)
      .map(([k, t]) => `${k}=${video.canPlayType(t) || 'no'}`)
      .join(', ')
    const fetched = await Promise.all(
      sources.map(async (src, i) => {
        try {
          const r = await fetch(src, { headers: { Range: 'bytes=0-15' } })
          return `#${i} ${r.status} ${r.headers.get('content-type') || ''} ${r.headers.get('content-range') || 'no-range'}`
        } catch (e) {
          return `#${i} fetch failed: ${e}`
        }
      }),
    )
    log(`diagnose: ${can} | ${fetched.join(' | ')} | ${navigator.userAgent}`)
  }

  // Tell the extension what this client decodes: VS Code builds differ (some lack VP9 and Opus).
  const can = (/** @type {string} */ t) => video.canPlayType(t) !== ''
  vscode.postMessage({
    type: 'caps',
    caps: {
      vp9: can('video/webm; codecs="vp9"'),
      vp8: can('video/webm; codecs="vp8"'),
      av1: can('video/webm; codecs="av01.0.05M.08"'),
      opus: can('audio/webm; codecs="opus"'),
      vorbis: can('audio/webm; codecs="vorbis"'),
      mp3: can('audio/mpeg'),
      flac: can('audio/flac'),
      wav: can('audio/wav'),
    },
  })

  function next() {
    index += 1
    if (index < sources.length) {
      video.src = sources[index]
      video.hidden = false
      status.textContent = `${name} · press play`
      video.play().catch(() => {})
      return
    }
    void lastResort()
  }

  /** Reads the whole file into memory, which avoids any streaming problem; small files only. */
  async function lastResort() {
    if (triedBlob) return
    triedBlob = true
    await diagnose()
    for (const src of sources) {
      try {
        status.textContent = `${name}: loading the whole file, then playing…`
        const head = await fetch(src, { method: 'HEAD' }).catch(() => undefined)
        const size = Number(head?.headers.get('content-length') || 0)
        if (size > BLOB_LIMIT) continue
        const r = await fetch(src)
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        video.src = URL.createObjectURL(await r.blob())
        video.play().catch(() => {})
        return
      } catch (e) {
        log(`blob from #${sources.indexOf(src)} failed: ${e}`)
      }
    }
    say(`${name}: could not be played here. Details: Output → Play with Sound.`)
    vscode.postMessage({ type: 'undecodable' })
  }

  video.addEventListener('error', () => {
    const code = video.error ? video.error.code : 0
    log(`player error code ${code} on ${triedBlob ? 'in-memory copy' : `source #${index}`}`)
    if (triedBlob) {
      say(`${name}: this client cannot decode the file (code ${code}). Details: Output → Play with Sound.`)
      vscode.postMessage({ type: 'undecodable' })
      return
    }
    next()
  })
  let note = ''
  video.addEventListener('playing', () => {
    say(`${name} · playing with sound${note}${loopNote()}`)
    note = ''
  })

  // Resume where the file was left; report the position every few seconds and on pause.
  const clock = (/** @type {number} */ t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  video.addEventListener('loadedmetadata', () => {
    if (resumeAt > 0 && resumeAt < video.duration) {
      video.currentTime = resumeAt
      note = ` · resumed at ${clock(resumeAt)} (Home: from the start)`
      status.textContent = `${name}${note}`
      resumeAt = 0
    }
  })
  let lastSent = 0
  const report = () => {
    if (!video.duration || Math.abs(video.currentTime - lastSent) < 1) return
    lastSent = video.currentTime
    vscode.postMessage({ type: 'position', t: video.currentTime, duration: video.duration })
  }
  video.addEventListener('timeupdate', () => {
    if (Math.abs(video.currentTime - lastSent) >= 5) report()
  })
  video.addEventListener('pause', report)
  video.addEventListener('ended', report)
  window.addEventListener('pagehide', report)

  // Window in window: the browser's picture-in-picture where the client allows it, otherwise the
  // extension moves the player into a floating VS Code window that stays on top.
  const tools = /** @type {HTMLElement} */ (document.getElementById('tools'))
  const pipButton = /** @type {HTMLButtonElement} */ (document.getElementById('pip'))
  const popButton = /** @type {HTMLButtonElement} */ (document.getElementById('pop'))
  const popOut = () => vscode.postMessage({ type: 'popOut' })
  async function pictureInPicture() {
    try {
      if (document.pictureInPictureElement) return await document.exitPictureInPicture()
      if (!document.pictureInPictureEnabled || !video.requestPictureInPicture) throw new Error('not available')
      await video.requestPictureInPicture()
    } catch (e) {
      log(`picture-in-picture refused (${e}); using a floating window`)
      popOut()
    }
  }
  const frameButton = /** @type {HTMLButtonElement} */ (document.getElementById('frame'))
  const saveFrame = () => {
    if (!video.videoWidth) return
    video.pause()
    vscode.postMessage({ type: 'saveFrame', t: video.currentTime })
  }
  // The original file in the user's own browser: full quality, hardware decoding, no conversion.
  const watchInBrowser = () => vscode.postMessage({ type: 'browser', t: video.currentTime || 0 })
  const webButton = /** @type {HTMLButtonElement} */ (document.getElementById('web'))
  webButton.addEventListener('click', () => {
    video.pause()
    watchInBrowser()
  })
  frameButton.addEventListener('click', saveFrame)
  pipButton.addEventListener('click', () => void pictureInPicture())
  popButton.addEventListener('click', popOut)
  video.addEventListener('loadedmetadata', () => {
    tools.hidden = false
    // An audio file has no picture to float.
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
    safeButton.textContent = `▯ Safe areas: ${zone ? zone.id + (zone.estimated ? ' (estimated)' : '') : 'off'}`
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
      status.textContent = `${name}${loopNote()}`
      video.currentTime = /** @type {number} */ (loopA)
      video.play().catch(() => {})
    } else {
      const missing = loopA === null ? 'A for the start' : 'B for the end'
      status.textContent = `${name} · loop point at ${clockTenths(/** @type {number} */ (loopA ?? loopB))} · press ${missing}`
    }
    redrawWave()
  }
  function clearLoop() {
    if (loopA === null && loopB === null) return
    loopA = loopB = null
    status.textContent = `${name} · A–B loop off`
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
    status.textContent = `${name} · speed ${video.playbackRate}×`
  }
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (video.hidden && e.key !== 'w') return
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
      Escape: clearLoop,
      r: () => { video.loop = !video.loop; status.textContent = `${name} · loop ${video.loop ? 'on' : 'off'}` },
      p: () => void pictureInPicture(),
      o: popOut,
      w: () => { video.pause(); watchInBrowser() },
      s: saveFrame,
      g: cycleZones,
      f: () => (document.fullscreenElement ? document.exitFullscreen() : video.requestFullscreen()).catch(() => {}),
    })
    const digit = /^[0-9]$/.test(e.key) ? Number(e.key) : -1
    const act = actions[e.key] ?? (digit >= 0 ? () => seek((video.duration || 0) * digit / 10) : undefined)
    if (!act) return
    e.preventDefault()
    act()
  })

  window.addEventListener('message', (event) => {
    const m = event.data
    if (m.type === 'waveform' && Array.isArray(m.peaks) && m.peaks.length) {
      peaks = m.peaks
      wave.hidden = false
      drawWave()
    }
    if (m.type === 'info') {
      const info = /** @type {HTMLElement} */ (document.getElementById('info'))
      info.textContent = m.text
      info.hidden = !m.text
    }
    if (m.type === 'progress') status.textContent = `${name}: making a copy with sound… ${m.pct}%`
    if (m.type === 'ready') {
      sources = m.sources
      index = -1
      triedBlob = false
      resumeAt = typeof m.resumeAt === 'number' ? m.resumeAt : 0
      next()
    }
    if (m.type === 'error') say(`${name}: could not make a copy with sound: ${m.text}`)
  })
})()

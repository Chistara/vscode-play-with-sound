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
  }

  video.addEventListener('error', () => {
    const code = video.error ? video.error.code : 0
    log(`player error code ${code} on ${triedBlob ? 'in-memory copy' : `source #${index}`}`)
    if (triedBlob) {
      say(`${name}: this client cannot decode the file (code ${code}). Details: Output → Play with Sound.`)
      return
    }
    next()
  })
  video.addEventListener('playing', () => say(`${name} · playing with sound`))

  window.addEventListener('message', (event) => {
    const m = event.data
    if (m.type === 'progress') status.textContent = `${name}: making a copy with sound… ${m.pct}%`
    if (m.type === 'ready') {
      sources = m.sources
      next()
    }
    if (m.type === 'error') say(`${name}: could not make a copy with sound: ${m.text}`)
  })
})()

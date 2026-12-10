import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { History } from './history'

export interface PanelDeps {
  history: History
  /** The player page for a file, reachable from the user's machine. */
  playerUrl(file: string): Promise<string>
  /** The player page for `file` as this webview's HTML. */
  webviewPlayer(webview: vscode.Webview, file: string, note?: string): Promise<string>
  /** The resource roots that page needs. */
  roots(file: string): vscode.Uri[]
  openInBrowser(file: string): Promise<boolean>
  openInEditor(file: string): Promise<void>
  /** A small frame of `file` on disk; rejects for a file without a picture. */
  thumbnail(file: string): Promise<string>
  /** The folder the frames live in, which the panel's page may load from. */
  thumbRoot: vscode.Uri
  log(line: string): void
}

/**
 * The Play with Sound side panel (its icon sits in the Activity Bar): a player for the chosen file,
 * the history of what was played and how far, and the options.
 */
export class PanelProvider implements vscode.WebviewViewProvider {
  static readonly id = 'playWithSound.panel'
  private view: vscode.WebviewView | undefined
  private current: string | undefined
  private pending: string | undefined
  /** The file whose player the view's page holds; the page says «ready» after every load. */
  private loaded: string | undefined
  private pendingNote: string | undefined
  /** Each file's frame as a webview address; '' when it has none. */
  private readonly thumbs = new Map<string, string>()
  private refreshTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly deps: PanelDeps) {}

  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view
    this.loaded = undefined
    view.webview.options = { enableScripts: true, localResourceRoots: [this.deps.thumbRoot] }
    view.webview.html = page(undefined, view.webview.cspSource)
    view.onDidDispose(() => {
      this.view = undefined
    })
    view.onDidChangeVisibility(() => {
      if (view.visible) this.refresh()
    })
    view.webview.onDidReceiveMessage(async (m: { type: string; file?: string }) => {
      const file = m.file
      if (m.type === 'ready') {
        this.refresh()
        // Load a player only into the empty page: answering every «ready» reloaded the player forever.
        // An empty panel picks up the most recent film, paused where it was left.
        const asked = this.pending ?? this.current
        const next = asked ?? this.deps.history.list()[0]?.file
        const note = this.pendingNote
        this.pending = this.pendingNote = undefined
        if (next && next !== this.loaded) void this.play(next, note, !asked)
      }
      if (m.type === 'play' && file) void this.play(file)
      if (m.type === 'browser' && file) void this.deps.openInBrowser(file)
      if (m.type === 'reveal' && file) void vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(file))
      if (m.type === 'remove' && file) {
        await this.deps.history.remove(file)
        this.refresh()
      }
    })
  }

  /** Plays `file` in the panel, showing the panel first; `note` is shown on the player once. */
  async play(file: string, note?: string, quiet = false): Promise<void> {
    // Picking up the last film by itself neither reorders Recent nor complains if the file is gone.
    if (quiet && !fs.existsSync(file)) return
    if (!quiet) await this.deps.history.opened(file)
    if (!this.view) {
      this.pending = file
      this.pendingNote = note
      await vscode.commands.executeCommand(`${PanelProvider.id}.focus`)
      return
    }
    this.view.show(true)
    this.current = file
    this.loaded = file
    try {
      const webview = this.view.webview
      webview.options = { enableScripts: true, localResourceRoots: [...this.deps.roots(file), this.deps.thumbRoot] }
      webview.html = page(await this.deps.webviewPlayer(webview, file, note), webview.cspSource)
      this.deps.log(`side panel: playing ${path.basename(file)}`)
    } catch (e) {
      this.deps.log(`side panel: cannot play ${file}: ${String(e)}`)
      if (!quiet) void vscode.window.showErrorMessage(`Play with Sound: cannot play ${path.basename(file)} (${e instanceof Error ? e.message : String(e)}).`)
    }
    this.refresh()
  }

  /** Opens the file playing here in an editor tab. */
  toEditor(): void {
    if (this.current) void this.deps.openInEditor(this.current)
  }

  /** Asks, then forgets every file played. */
  async clear(): Promise<void> {
    const ok = await vscode.window.showWarningMessage('Clear the Play with Sound history?', { modal: true }, 'Clear')
    if (ok !== 'Clear') return
    await this.deps.history.clear()
    this.refresh()
  }

  /** Sends the history to the panel, with each file's frame once it is made. */
  refresh(): void {
    const view = this.view
    if (!view) return
    const history = this.deps.history.list().map((e) => {
      let thumb = this.thumbs.get(e.file)
      if (thumb === undefined) {
        this.thumbs.set(e.file, '')
        this.deps.thumbnail(e.file).then(
          (p) => {
            this.thumbs.set(e.file, view.webview.asWebviewUri(vscode.Uri.file(p)).toString())
            this.refreshSoon()
          },
          () => {},
        )
        thumb = ''
      }
      return {
        ...e,
        name: path.basename(e.file),
        dir: vscode.workspace.asRelativePath(path.dirname(e.file)),
        thumb,
      }
    })
    void view.webview.postMessage({ type: 'state', history, current: this.current, now: Date.now() })
  }

  /** One refresh for a burst of frames arriving together. */
  private refreshSoon(): void {
    if (this.refreshTimer) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      this.refresh()
    }, 150)
  }
}

/**
 * The panel: the player for the current file (its own page, run in this webview), then the
 * history and the options. Without a file, a hint takes the player's place.
 */
function page(player: string | undefined, cspSource: string): string {
  const nonce = randomBytes(16).toString('hex')
  const extras = `<section id="panel">
<h2>Recent</h2>
<ul id="history"></ul>
<div id="none" hidden>Films and sounds you play show here.</div>
</section>
<style nonce="${nonce}">
  body { height: auto; min-height: 100%; overflow: auto; padding-bottom: 12px; margin: 0; background: var(--vscode-sideBar-background);
         font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
  #app { height: auto; }
  #stage { flex: none; height: min(52vh, 480px); background: #000; }
  #empty { padding: 28px 16px 8px; text-align: center; color: var(--vscode-descriptionForeground); line-height: 1.6; }
  #panel { width: 100%; }
  h2 { margin: 10px 12px 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
       color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-descriptionForeground)); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { position: relative; display: flex; gap: 10px; align-items: center; padding: 5px 12px; cursor: pointer; }
  li:hover { background: var(--vscode-list-hoverBackground); }
  li.current { background: var(--vscode-list-inactiveSelectionBackground); }
  .thumb { position: relative; flex: none; width: 64px; height: 40px; border-radius: 4px; overflow: hidden;
           background: var(--vscode-editorWidget-background, #2a2a2a) center / cover no-repeat; }
  .thumb.sound::after { content: '♪'; position: absolute; inset: 0; display: grid; place-items: center; font-size: 16px;
                        color: var(--vscode-descriptionForeground); }
  .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--vscode-progressBar-background); }
  .text { min-width: 0; flex: 1; }
  .name { display: flex; min-width: 0; white-space: nowrap; }
  .name .head { overflow: hidden; text-overflow: ellipsis; }
  .name .tail { flex: none; }
  .meta { font-size: 11px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acts { flex: none; display: none; gap: 2px; }
  li:hover .acts, li:focus-within .acts { display: flex; }
  .acts button { width: 24px; height: 22px; padding: 0; border: none; border-radius: 4px; background: transparent;
                 color: var(--vscode-icon-foreground, inherit); font: inherit; cursor: pointer; }
  .acts button:hover { background: var(--vscode-toolbar-hoverBackground); }
  #none { padding: 4px 12px; color: var(--vscode-descriptionForeground); }
</style>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi()
  const list = document.getElementById('history')
  const clock = (t) => { t = Math.round(t || 0); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s }
  const ago = (ms, now) => { const s = (now - ms) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : Math.floor(s / 86400) + ' d ago' }
  const send = (type, extra) => vscode.postMessage(Object.assign({ type }, extra))
  function button(label, title, fn) {
    const b = document.createElement('button'); b.textContent = label; b.title = title; b.setAttribute('aria-label', title)
    b.onclick = (e) => { e.stopPropagation(); fn() }
    return b
  }
  const SOUND = /\.(m4a|aac|mp3|wav|ogg|oga|opus|flac)$/i
  window.addEventListener('message', (e) => {
    const m = e.data
    if (m.type !== 'state') return
    list.replaceChildren(...m.history.map((h) => {
      const li = document.createElement('li')
      if (h.file === m.current) li.className = 'current'
      li.title = h.file
      const thumb = document.createElement('div'); thumb.className = 'thumb'
      if (h.thumb) thumb.style.backgroundImage = 'url("' + h.thumb + '")'
      else if (SOUND.test(h.file)) thumb.classList.add('sound')
      if (h.duration) { const bar = document.createElement('div'); bar.className = 'bar'; bar.style.width = (Math.min(1, h.t / h.duration) * 100).toFixed(1) + '%'; thumb.append(bar) }
      const text = document.createElement('div'); text.className = 'text'
      // Long names lose their middle, never their end: «…-C.mp4» and «…-C.webm» stay apart.
      const name = document.createElement('div'); name.className = 'name'
      const cut = Math.max(0, h.name.length - 12)
      const head = document.createElement('span'); head.className = 'head'; head.textContent = h.name.slice(0, cut)
      const tail = document.createElement('span'); tail.className = 'tail'; tail.textContent = h.name.slice(cut)
      name.append(head, tail)
      const meta = document.createElement('div'); meta.className = 'meta'
      meta.textContent = (h.duration ? clock(h.t) + ' / ' + clock(h.duration) + ' · ' : '') + ago(h.at, m.now) + ' · ' + h.dir
      text.append(name, meta)
      const acts = document.createElement('div'); acts.className = 'acts'
      acts.append(
        button('↗', 'The original in your browser', () => send('browser', { file: h.file })),
        button('⌖', 'Reveal in the Explorer', () => send('reveal', { file: h.file })),
        button('✕', 'Remove from Recent', () => send('remove', { file: h.file })),
      )
      li.append(thumb, text, acts)
      li.onclick = () => send('play', { file: h.file })
      return li
    }))
    document.getElementById('none').hidden = m.history.length > 0
  })
  send('ready')
</script>`
  if (player) {
    return player
      .replace(/script-src ([^;]+);/, `script-src $1 'nonce-${nonce}';`)
      .replace(/img-src ([^;"]+)/, `img-src $1 ${cspSource}`)
      .replace('</body>', `${extras}\n</body>`)
  }
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src ${cspSource}`
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head>
<body>
<div id="empty">Pick a film below, or right-click a media file<br>→ <b>Play in Side Panel</b>.</div>
${extras}
</body>
</html>`
}

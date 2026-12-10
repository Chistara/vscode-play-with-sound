import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'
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

  constructor(private readonly deps: PanelDeps) {}

  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view
    this.loaded = undefined
    view.webview.options = { enableScripts: true, localResourceRoots: [] }
    view.webview.html = page(undefined)
    view.onDidDispose(() => {
      this.view = undefined
    })
    view.onDidChangeVisibility(() => {
      if (view.visible) this.refresh()
    })
    view.webview.onDidReceiveMessage(async (m: { type: string; file?: string; value?: string }) => {
      const file = m.file
      if (m.type === 'ready') {
        this.refresh()
        // Load a player only into the empty page: answering every «ready» reloaded the player forever.
        const next = this.pending ?? this.current
        const note = this.pendingNote
        this.pending = this.pendingNote = undefined
        if (next && next !== this.loaded) void this.play(next, note)
      }
      if (m.type === 'play' && file) void this.play(file)
      if (m.type === 'browser' && file) void this.deps.openInBrowser(file)
      if (m.type === 'editor' && file) void this.deps.openInEditor(file)
      if (m.type === 'reveal' && file) void vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(file))
      if (m.type === 'remove' && file) {
        await this.deps.history.remove(file)
        this.refresh()
      }
      if (m.type === 'clear') {
        const ok = await vscode.window.showWarningMessage('Clear the Play with Sound history?', { modal: true }, 'Clear')
        if (ok === 'Clear') {
          await this.deps.history.clear()
          this.refresh()
        }
      }
      if (m.type === 'playIn' && (m.value === 'vscode' || m.value === 'panel' || m.value === 'browser')) {
        await vscode.workspace.getConfiguration('playWithSound').update('playIn', m.value, vscode.ConfigurationTarget.Global)
        this.refresh()
      }
    })
  }

  /** Plays `file` in the panel, showing the panel first; `note` is shown on the player once. */
  async play(file: string, note?: string): Promise<void> {
    await this.deps.history.opened(file)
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
      webview.options = { enableScripts: true, localResourceRoots: this.deps.roots(file) }
      webview.html = page(await this.deps.webviewPlayer(webview, file, note))
      this.deps.log(`side panel: playing ${path.basename(file)}`)
    } catch (e) {
      this.deps.log(`side panel: cannot play ${file}: ${String(e)}`)
      void vscode.window.showErrorMessage(`Play with Sound: cannot play ${path.basename(file)} (${e instanceof Error ? e.message : String(e)}).`)
    }
    this.refresh()
  }

  /** Sends the history and options to the panel. */
  refresh(): void {
    if (!this.view) return
    const playIn = vscode.workspace.getConfiguration('playWithSound').get<string>('playIn') || 'vscode'
    const history = this.deps.history.list().map((e) => ({
      ...e,
      name: path.basename(e.file),
      dir: vscode.workspace.asRelativePath(path.dirname(e.file)),
    }))
    void this.view.webview.postMessage({ type: 'state', history, current: this.current, playIn, now: Date.now() })
  }
}

/**
 * The panel: the player for the current file (its own page, run in this webview), then the
 * history and the options. Without a file, a hint takes the player's place.
 */
function page(player: string | undefined): string {
  const nonce = randomBytes(16).toString('hex')
  const extras = `<section id="panel">
<div id="bar"><span id="now"></span><button id="toEditor" title="Open in an editor tab"${player ? '' : ' disabled'}>⧉ Tab</button></div>
<h2><span>History</span><button id="clear" title="Clear the history">Clear</button></h2>
<ul id="history"></ul>
<div id="none" hidden>Nothing played yet.</div>
<h2><span>Open media files in</span></h2>
<label><input type="radio" name="playIn" value="vscode"> an editor tab</label>
<label><input type="radio" name="playIn" value="panel"> this side panel</label>
<label><input type="radio" name="playIn" value="browser"> my browser (original quality)</label>
<p class="hint">Click the player, then: Space play · ←/→ 5 s · , . one frame · A/B repeat · S save frame · W original in browser · ? all keys.
Drag this view to the right-hand side bar to keep it beside your editor.</p>
</section>
<style nonce="${nonce}">
  body { height: auto; min-height: 100%; overflow: auto; padding-bottom: 12px; margin: 0; background: var(--vscode-sideBar-background);
         font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
  #app { height: auto; }
  #stage { flex: none; height: min(52vh, 480px); background: #000; }
  #empty { padding: 32px 16px; text-align: center; color: var(--vscode-descriptionForeground); line-height: 1.5; }
  #panel { width: 100%; align-self: stretch; text-align: left; margin-top: 8px; }
  #bar { display: flex; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, transparent); }
  #now { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; align-self: center; opacity: 0.85; }
  button { font: inherit; border: none; border-radius: 2px; padding: 2px 8px; cursor: pointer;
           color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button[disabled] { opacity: 0.4; cursor: default; }
  h2 { display: flex; align-items: center; margin: 12px 8px 4px; font-size: 11px; font-weight: 700; text-transform: uppercase;
       letter-spacing: 0.04em; color: var(--vscode-sideBarSectionHeader-foreground, inherit); }
  h2 span { flex: 1; }
  h2 button { font-size: 11px; text-transform: none; letter-spacing: 0; padding: 0 6px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { position: relative; padding: 5px 8px 7px; cursor: pointer; }
  li:hover { background: var(--vscode-list-hoverBackground); }
  li.current { background: var(--vscode-list-inactiveSelectionBackground); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 44px; }
  .meta { font-size: 11px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .progress { position: absolute; left: 8px; right: 8px; bottom: 2px; height: 2px; background: var(--vscode-progressBar-background); opacity: 0.8; }
  .acts { position: absolute; right: 6px; top: 4px; display: none; gap: 2px; }
  li:hover .acts { display: flex; }
  .acts button { padding: 0 5px; background: transparent; color: var(--vscode-icon-foreground); }
  .acts button:hover { background: var(--vscode-toolbar-hoverBackground); }
  #none { padding: 4px 8px; color: var(--vscode-descriptionForeground); }
  label { display: block; padding: 2px 8px; cursor: pointer; }
  .hint { padding: 6px 8px 0; font-size: 11px; color: var(--vscode-descriptionForeground); line-height: 1.5; }
</style>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi()
  const list = document.getElementById('history')
  let current = null
  const clock = (t) => { t = Math.round(t || 0); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s }
  const ago = (ms, now) => { const s = (now - ms) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : Math.floor(s / 86400) + ' d ago' }
  const send = (type, extra) => vscode.postMessage(Object.assign({ type }, extra))
  const toEditor = document.getElementById('toEditor')
  if (toEditor) toEditor.onclick = () => current && send('editor', { file: current })
  document.getElementById('clear').onclick = () => send('clear')
  for (const r of document.querySelectorAll('input[name=playIn]')) r.onchange = () => send('playIn', { value: r.value })
  function button(label, title, fn) {
    const b = document.createElement('button'); b.textContent = label; b.title = title
    b.onclick = (e) => { e.stopPropagation(); fn() }
    return b
  }
  window.addEventListener('message', (e) => {
    const m = e.data
    if (m.type === 'state') {
      current = m.current || current
      for (const r of document.querySelectorAll('input[name=playIn]')) r.checked = r.value === m.playIn
      list.replaceChildren(...m.history.map((h) => {
        const li = document.createElement('li')
        if (h.file === current) li.className = 'current'
        li.title = h.file
        const name = document.createElement('div'); name.className = 'name'; name.textContent = h.name
        const meta = document.createElement('div'); meta.className = 'meta'
        meta.textContent = (h.duration ? clock(h.t) + ' / ' + clock(h.duration) : '') + (h.duration ? ' · ' : '') + ago(h.at, m.now) + ' · ' + h.dir
        const acts = document.createElement('div'); acts.className = 'acts'
        acts.append(
          button('↗', 'The original in your browser', () => send('browser', { file: h.file })),
          button('⌖', 'Reveal in the Explorer', () => send('reveal', { file: h.file })),
          button('✕', 'Remove from the history', () => send('remove', { file: h.file })),
        )
        li.append(name, meta, acts)
        if (h.duration) { const p = document.createElement('div'); p.className = 'progress'; p.style.width = 'calc((100% - 16px) * ' + Math.min(1, h.t / h.duration).toFixed(3) + ')'; li.append(p) }
        li.onclick = () => send('play', { file: h.file })
        return li
      }))
      document.getElementById('none').hidden = m.history.length > 0
    }
  })
  send('ready')
</script>`
  if (player) {
    return player
      .replace(/script-src ([^;]+);/, `script-src $1 'nonce-${nonce}';`)
      .replace('</body>', `${extras}\n</body>`)
  }
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head>
<body>
<div id="empty">Pick a file from the history below,<br>or right-click a media file → <b>Play in Side Panel</b>.</div>
${extras}
</body>
</html>`
}

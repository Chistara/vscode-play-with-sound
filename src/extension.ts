import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'
import * as path from 'node:path'
import { BASELINE_CAPS, type Caps, DEFAULT_CACHE_DIR, type Target, chooseTarget, describe, formatDetails, playableCopy, playsDirectly, pruneCache, saveFrame, waveform } from './core'
import { FileStreamServer } from './stream'
import { Positions } from './positions'
import * as fs from 'node:fs'

const VIEW_TYPE = 'playWithSound.player'

let log: vscode.OutputChannel
const streams = new FileStreamServer()
let positions: Positions

function config() {
  const c = vscode.workspace.getConfiguration('playWithSound')
  return {
    ffmpegPath: c.get<string>('ffmpegPath') || 'ffmpeg',
    ffprobePath: c.get<string>('ffprobePath') || 'ffprobe',
    slice: c.get<string>('systemdSlice') || '',
    maxDays: c.get<number>('cache.maxDays') ?? 7,
    maxBytes: (c.get<number>('cache.maxSizeGB') ?? 3) * 1024 ** 3,
  }
}

/** Messages the player page sends to the extension. */
type FromPage =
  | { type: 'log'; text: string }
  | { type: 'popOut' }
  | { type: 'position'; t: number; duration: number }
  | { type: 'saveFrame'; t: number }
  | { type: 'caps'; caps: Caps }
  | { type: 'browser'; t: number }
  | { type: 'undecodable' }

class PlayerProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(private readonly extensionUri: vscode.Uri) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose() {} }
  }

  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    const file = document.uri.fsPath
    const name = path.basename(file)
    const media = vscode.Uri.joinPath(this.extensionUri, 'media')
    log.appendLine(`open ${file}`)
    const stat = fs.statSync(file)
    const positionKey = `${file}\0${stat.size}\0${stat.mtimeMs}`
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [media, vscode.Uri.file(DEFAULT_CACHE_DIR), vscode.Uri.file(path.dirname(file))],
    }
    // The page says what its player decodes; builds differ, so the copy's format follows it.
    let gotCaps: (c: Caps) => void = () => {}
    const capsReady = new Promise<Caps>((resolve) => {
      gotCaps = resolve
      setTimeout(() => resolve(BASELINE_CAPS), 3000)
    })
    let deliver: (target?: Target) => Promise<void> = async () => {}
    // A tab closed during a conversion: the copy still finishes (reopening is then instant), but
    // nothing is sent to the page that is gone.
    let closed = false
    panel.onDidDispose(() => { closed = true })
    let delivered: Target | 'direct' | undefined
    panel.webview.onDidReceiveMessage((m: FromPage) => {
      if (m.type === 'log') log.appendLine(`${name}: ${m.text}`)
      if (m.type === 'caps') gotCaps(m.caps)
      if (m.type === 'browser') void watchInBrowser(file, m.t)
      // A last safety net: what the client claimed it decodes did not play, so remake the copy
      // in the format every Chromium decodes.
      if (m.type === 'undecodable' && delivered !== 'vp8') {
        log.appendLine(`${name}: not decodable as ${delivered}; making a VP8 + Vorbis copy`)
        void deliver('vp8')
      }
      if (m.type === 'popOut') void popOut(panel)
      if (m.type === 'position') void positions.set(positionKey, m.t, m.duration)
      if (m.type === 'saveFrame') void saveFrameOf(file, m.t)
    })
    // The forwarded origin of the loopback stream is known before any file is registered, so the
    // page's Content Security Policy can name exactly it.
    let streamOrigin = ''
    try {
      const external = await vscode.env.asExternalUri(vscode.Uri.parse(await streams.origin()))
      streamOrigin = `${external.scheme}://${external.authority}`
    } catch (e) {
      log.appendLine(`stream fallback unavailable: ${String(e)}`)
    }
    panel.webview.html = page(panel.webview, media, name, streamOrigin)
    const post = (m: unknown) => { if (!closed) void panel.webview.postMessage(m) }

    // The info strip describes the original file; it needs ffprobe, and the player works without it.
    const c = config()
    const details = describe(file, c.ffprobePath).catch((err) => {
      log.appendLine(`info unavailable for ${name}: ${String(err)}`)
      return undefined
    })
    void details
      .then(async (d) => {
        if (!d) return
        post({ type: 'info', text: formatDetails(d) })
        // The waveform needs the sound track and its length; a silent film gets none.
        if (d.audioCodec && d.duration > 0) post({ type: 'waveform', peaks: await waveform(file, d.duration, 1200, c.ffmpegPath) })
      })
      .catch((err) => log.appendLine(`waveform unavailable for ${name}: ${String(err)}`))

    const caps = await capsReady
    log.appendLine(`client decodes: ${Object.entries(caps).filter(([, ok]) => ok).map(([k]) => k).join(' ') || 'nothing reported'}`)
    deliver = async (forced?: Target) => {
      try {
        let target = file
        if (forced || !playsDirectly(file, await details, caps)) {
          const format = forced ?? chooseTarget(caps)
          target = await playableCopy(file, {
            ...c,
            target: format,
            onProgress: (f) => post({ type: 'progress', pct: Math.round(f * 100) }),
          })
          delivered = format
          log.appendLine(`copy ready (${format}) ${target}`)
          if (closed) return
        } else {
          delivered = 'direct'
        }
        // Two ways to the same bytes: the webview resource loader, and a forwarded loopback stream
        // for setups where the first cannot feed a media element (the page tries them in order).
        const sources = [panel.webview.asWebviewUri(vscode.Uri.file(target)).toString()]
        if (streamOrigin) {
          const local = await streams.register(target)
          sources.push((await vscode.env.asExternalUri(vscode.Uri.parse(local))).toString(true))
        }
        post({ type: 'ready', sources, resumeAt: positions.get(positionKey) })
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err)
        log.appendLine(`error ${name}: ${err instanceof Error ? err.stack : text}`)
        post({ type: 'error', text })
      }
    }
    await deliver()
  }
}

/**
 * The best quality there is: the original bytes, unconverted, to the user's own browser, whose
 * system decoders play H.264/AAC/HEVC in hardware. In a remote window the loopback port is
 * forwarded to the user's machine, so the browser there streams with byte ranges and seeks freely.
 */
async function watchInBrowser(file: string, t = 0): Promise<void> {
  try {
    const local = await streams.register(file)
    const external = await vscode.env.asExternalUri(vscode.Uri.parse(local))
    const url = t > 1 ? `${external.toString(true)}#t=${t.toFixed(1)}` : external.toString(true)
    log.appendLine(`watch in browser ${path.basename(file)} at ${t.toFixed(1)} s`)
    if (!(await vscode.env.openExternal(vscode.Uri.parse(url, true)))) throw new Error('the browser did not open')
  } catch (e) {
    log.appendLine(`watch in browser failed: ${String(e)}`)
    void vscode.window.showErrorMessage(`Play with Sound: could not open the browser (${e instanceof Error ? e.message : String(e)}).`)
  }
}

async function saveFrameOf(file: string, t: number): Promise<void> {
  try {
    const out = await saveFrame(file, t, undefined, config().ffmpegPath)
    log.appendLine(`frame saved ${out}`)
    const choice = await vscode.window.showInformationMessage(`Saved frame: ${path.basename(out)}`, 'Open', 'Reveal')
    if (choice === 'Open') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(out), { preview: false })
    if (choice === 'Reveal') await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(out))
  } catch (e) {
    log.appendLine(`frame failed: ${String(e)}`)
    void vscode.window.showErrorMessage(`Play with Sound: could not save the frame: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * Moves the player into its own floating VS Code window, kept on top of other windows: the
 * fallback for picture-in-picture where the client refuses it. VS Code 1.86+ has floating editor
 * windows; always-on-top and the compact frame came later, so each command is used only if this
 * VS Code has it.
 */
async function popOut(panel: vscode.WebviewPanel): Promise<void> {
  const have = new Set(await vscode.commands.getCommands(true))
  const run = async (id: string) => {
    if (!have.has(id)) return false
    try {
      await vscode.commands.executeCommand(id)
      return true
    } catch (e) {
      log.appendLine(`${id} failed: ${String(e)}`)
      return false
    }
  }
  panel.reveal(undefined, false)
  if (!(await run('workbench.action.moveEditorToNewWindow'))) {
    void vscode.window.showInformationMessage('Play with Sound: this VS Code has no floating editor windows (VS Code 1.86 or newer).')
    return
  }
  ;(await run('workbench.action.enableWindowAlwaysOnTop')) || (await run('workbench.action.toggleWindowAlwaysOnTop'))
  await run('workbench.action.enableCompactAuxiliaryWindow')
  log.appendLine('popped out into a floating window')
}

function page(webview: vscode.Webview, media: vscode.Uri, name: string, streamOrigin: string): string {
  const nonce = randomBytes(16).toString('hex')
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'player.js'))
  const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'player.css'))
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string)
  const csp = [
    "default-src 'none'",
    `media-src ${webview.cspSource} blob: ${streamOrigin}`.trim(),
    `connect-src ${webview.cspSource} ${streamOrigin}`.trim(),
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${style}">
</head>
<body data-name="${esc(name)}">
<div id="stage"><video id="player" controls hidden></video><canvas id="zones" hidden></canvas></div>
<div id="tools" hidden>
  <button id="pip" type="button" title="Picture in picture (P)">⧉ Picture in picture</button>
  <button id="pop" type="button" title="Floating window, always on top (O)">⇱ Floating window</button>
  <button id="frame" type="button" title="Save this frame as a PNG next to the file (S)">▣ Save frame</button>
  <button id="safe" type="button" title="Phone safe areas for vertical films: off, Story, Reels/Shorts (G)" hidden>▯ Safe areas: off</button>
</div>
<canvas id="wave" hidden title="Click or drag to seek"></canvas>
<div id="info" hidden></div>
<div id="status">${esc(name)}: preparing…</div>
<div id="actions"><button id="web" type="button" title="The original file, unconverted, in your own browser: full quality, hardware decoding (W)">↗ Watch the original in the browser (full quality)</button></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
}

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel('Play with Sound')
  positions = new Positions(context.globalState)
  context.subscriptions.push(log, { dispose: () => streams.dispose() })
  try {
    const { maxDays, maxBytes } = config()
    const removed = pruneCache(DEFAULT_CACHE_DIR, { maxDays, maxBytes })
    if (removed.length) log.appendLine(`cache: removed ${removed.length} old copies`)
  } catch (e) {
    log.appendLine(`cache prune failed: ${String(e)}`)
  }
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, new PlayerProvider(context.extensionUri), {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand('playWithSound.open', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri
      if (target) void vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE)
    }),
    vscode.commands.registerCommand('playWithSound.clearCache', async () => {
      const removed = pruneCache(DEFAULT_CACHE_DIR, { maxDays: 0, maxBytes: 0 })
      void vscode.window.showInformationMessage(`Play with Sound: removed ${removed.length} cached copies.`)
    }),
    vscode.commands.registerCommand('playWithSound.showLog', () => log.show()),
    vscode.commands.registerCommand('playWithSound.watchInBrowser', (uri?: vscode.Uri) => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab
      const target = uri ?? (tab?.input instanceof vscode.TabInputCustom ? tab.input.uri : undefined)
      if (target) void watchInBrowser(target.fsPath)
    }),
    vscode.commands.registerCommand('playWithSound.popOut', () => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab
      if (tab?.input instanceof vscode.TabInputCustom && tab.input.viewType === VIEW_TYPE) {
        void vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow')
      }
    }),
  )
}

export function deactivate(): void {
  streams.dispose()
}

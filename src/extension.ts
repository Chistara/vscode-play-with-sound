import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { COPY_DIR, type Copy, type CopyKind, cachedWaveform, copyPath, describe, formatDetails, needsMp4Copy, pruneCopies, saveFrame, startCopy, thumbnail } from './core'
import { PlayerServer, pageHtml } from './server'
import { Positions } from './positions'
import { floatedWhenClosed, type FloatState } from './floating'
import { History } from './history'
import { PanelProvider } from './panel'

const VIEW_TYPE = 'playWithSound.player'

let log: vscode.OutputChannel
let server: PlayerServer
let positions: Positions
let history: History
let sidePanel: PanelProvider
let version = ''
/** Whether each file's film floats in picture in picture, and when that last changed. */
const floating = new Map<string, FloatState>()
/** The editor tabs playing each file, so a film coming back from floating can be shown. */
const tabs = new Map<string, Set<vscode.WebviewPanel>>()

/** Brings the player of `file` to the front: its editor tab, or the side panel. */
function showPlayer(file: string, host: string): void {
  if (host === 'panel') {
    void vscode.commands.executeCommand(`${PanelProvider.id}.focus`)
    return
  }
  const open = [...(tabs.get(file) ?? [])]
  try {
    open[open.length - 1]?.reveal(undefined, false)
  } catch {
    // The tab is closing (its page ended the floating film): the side panel takes over.
  }
}
let extensionUri: vscode.Uri

function config() {
  const c = vscode.workspace.getConfiguration('playWithSound')
  return {
    ffmpegPath: c.get<string>('ffmpegPath') || 'ffmpeg',
    ffprobePath: c.get<string>('ffprobePath') || 'ffprobe',
    playIn: (['browser', 'panel'].includes(c.get<string>('playIn') ?? '') ? c.get<string>('playIn') : 'vscode') as 'vscode' | 'panel' | 'browser',
    slice: c.get<string>('systemdSlice') || '',
  }
}

/** One player per file version and window session; reopening a file reuses its page. */
const pages = new Map<string, string>()
/** Starts the copy a file's player will most likely ask for, per file version. */
const warmers = new Map<string, () => void>()

/** The URL of the file's player page, reachable from the user's machine (ports forwarded). */
async function playerUrl(file: string): Promise<string> {
  const stat = fs.statSync(file)
  const key = `${file}\0${stat.size}\0${stat.mtimeMs}`
  let local = pages.get(key)
  if (!local) {
    const c = config()
    const details = describe(file, c.ffprobePath).catch((e) => {
      log.appendLine(`no details for ${path.basename(file)} (is ffprobe installed?): ${String(e)}`)
      return undefined
    })
    let lastLogged = 0
    const copies = new Map<string, Copy>()
    const makeCopy = async (kind: CopyKind): Promise<Copy> => {
      const d = await details
      if (!d) throw new Error('ffprobe could not read the file')
      let copy = copies.get(kind)
      if (!copy) {
        copy = startCopy(file, d, { ffmpegPath: c.ffmpegPath, slice: c.slice, kind })
        copies.set(kind, copy)
        const what = kind === 'mp4' ? 'H.264 + MP3' : 'VP8 + Vorbis'
        log.appendLine(`${path.basename(file)}: ${copy.finished() ? 'reusing' : 'making'} the ${what} copy for VS Code's player`)
        copy.done.then(
          (p) => log.appendLine(`${path.basename(file)}: ${what} copy ready ${p}`),
          (err) => {
            copies.delete(kind)
            log.appendLine(`${path.basename(file)}: ${what} copy failed: ${String(err)}`)
          },
        )
      }
      return copy
    }
    // Inside VS Code nearly every film needs the H.264 + MP3 copy: start it now, not when the page asks.
    warmers.set(key, () => {
      void details.then((d) => (d && needsMp4Copy(d) ? makeCopy('mp4') : undefined)).catch(() => {})
    })
    local = await server.open({
      file,
      info: async () => {
        const d = await details
        return { text: d ? formatDetails(d) : '', videoCodec: d?.videoCodec, audioCodec: d?.audioCodec }
      },
      copy: makeCopy,
      browser: async (t) => {
        await openInBrowser(file, t)
      },
      peaks: async () => {
        const d = await details
        return d?.audioCodec && d.duration > 0 ? cachedWaveform(file, d.duration, { ffmpegPath: c.ffmpegPath }) : []
      },
      report: (line) => log.appendLine(`${path.basename(file)}: page: ${line}`),
      seen: (what) => log.appendLine(`${path.basename(file)}: the browser ${what === 'page' ? 'loaded the player' : 'is reading the file'}`),
      pip: (on, t, playing, host) => {
        floating.set(file, { on, at: Date.now() })
        log.appendLine(`${path.basename(file)}: picture in picture ${on ? 'on' : 'off'} at ${t.toFixed(1)} s (${host}${on ? '' : playing ? ', back to the player' : ', closed'})`)
        // «Back to tab» returns the film to its player, which is often hidden: bring it to the front.
        if (!on && playing) showPlayer(file, host)
      },
      resumeAt: () => positions.get(key) ?? 0,
      position: (t, duration) => {
        // The page reports every few seconds; the log keeps one line per half minute.
        if (Date.now() - lastLogged > 30_000) {
          lastLogged = Date.now()
          log.appendLine(`${path.basename(file)}: played to ${t.toFixed(0)} s of ${duration.toFixed(0)} s`)
        }
        void positions.set(key, t, duration)
        void history.played(file, t, duration).then(() => sidePanel.refresh())
      },
      saveFrame: async (t) => {
        const out = await saveFrame(file, t, undefined, c.ffmpegPath)
        log.appendLine(`frame saved ${out}`)
        void announceFrame(out)
        return out
      },
    })
    pages.set(key, local)
  }
  return (await vscode.env.asExternalUri(vscode.Uri.parse(local))).toString(true)
}

/**
 * Opens the file's player in the user's own browser, whose system decoders play H.264, AAC and
 * HEVC in hardware: the original, unconverted, at full quality.
 */
async function openInBrowser(file: string, t = 0): Promise<boolean> {
  try {
    const url = (await playerUrl(file)) + (t > 1 ? `#t=${t.toFixed(1)}` : '')
    log.appendLine(`open in browser ${path.basename(file)}${t > 1 ? ` at ${t.toFixed(0)} s` : ''}`)
    void history.opened(file).then(() => sidePanel.refresh())
    if (!(await vscode.env.openExternal(vscode.Uri.parse(url, true)))) throw new Error('the browser did not open')
    return true
  } catch (e) {
    log.appendLine(`open in browser failed: ${String(e)}`)
    void vscode.window.showErrorMessage(`Play with Sound: could not open the browser (${e instanceof Error ? e.message : String(e)}).`)
    return false
  }
}

async function announceFrame(out: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(`Saved frame: ${path.basename(out)}`, 'Open', 'Reveal')
  if (choice === 'Open') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(out), { preview: false })
  if (choice === 'Reveal') await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(out))
}

/** Resource roots a webview needs to play `file` and its copy. */
export function playerRoots(file: string): vscode.Uri[] {
  return [vscode.Uri.joinPath(extensionUri, 'media'), vscode.Uri.file(COPY_DIR), vscode.Uri.file(path.dirname(file))]
}

/**
 * The player page as a VS Code webview: the original and the copy load as the webview's own
 * resources (the one route every VS Code build plays), the script and style from the extension,
 * and the server's routes (details, waveform, frames, position) at their forwarded address.
 */
export async function webviewPlayer(webview: vscode.Webview, file: string, note?: string, host: 'tab' | 'panel' = 'tab'): Promise<string> {
  const api = await playerUrl(file)
  const stat = fs.statSync(file)
  warmers.get(`${file}\0${stat.size}\0${stat.mtimeMs}`)?.()
  const asset = (n: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', n)).toString()
  return pageHtml(path.basename(file), {
    api,
    inside: true,
    version,
    note,
    host,
    media: webview.asWebviewUri(vscode.Uri.file(file)).toString(),
    copyWebm: webview.asWebviewUri(vscode.Uri.file(copyPath(file, COPY_DIR, 'webm'))).toString(),
    copyMp4: webview.asWebviewUri(vscode.Uri.file(copyPath(file, COPY_DIR, 'mp4'))).toString(),
    script: asset('player.js'),
    style: asset('player.css'),
    csp: `default-src 'none'; media-src ${webview.cspSource} blob:; script-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; connect-src ${new URL(api).origin}; img-src ${webview.cspSource} data:`,
  })
}

/** Files to open in an editor tab even when media opens in the side panel (from the panel's ⧉). */
const forceTab = new Set<string>()

/** Files opened in the browser in the last half minute: a tab resolved twice opens one window. */
const recentlyOpened = new Map<string, number>()

/**
 * The editor tab. By default it shows the player page itself, in a frame (as VS Code's own
 * Simple Browser shows pages); the page plays the original where VS Code's player decodes it and a
 * VP8 + Vorbis copy otherwise. With `playIn: browser` the tab is a small card and the player opens
 * in the user's browser.
 */
class PlayerProvider implements vscode.CustomReadonlyEditorProvider {
  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose() {} }
  }

  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    const file = document.uri.fsPath
    const name = path.basename(file)
    log.appendLine(`open ${file}`)
    panel.webview.options = { enableScripts: true, localResourceRoots: [] }
    let closed = false
    const mine = tabs.get(file) ?? new Set<vscode.WebviewPanel>()
    mine.add(panel)
    tabs.set(file, mine)
    panel.onDidDispose(() => {
      closed = true
      mine.delete(panel)
      if (!mine.size) tabs.delete(file)
      // Closing a tab ends its page and the floating film with it; the side panel, which stays
      // open while files close, carries on from the same moment.
      if (floatedWhenClosed(floating.get(file), Date.now())) {
        floating.delete(file)
        log.appendLine(`${name}: the tab closed while the film floated; continuing in the side panel`)
        void sidePanel.play(file, 'The tab closed, so the film moved here. Press ⧉ (P) to float it again: from this panel it keeps floating while you switch and close files.')
      }
    })
    const post = (m: unknown) => {
      if (!closed) void panel.webview.postMessage(m)
    }
    panel.webview.onDidReceiveMessage(async (m: { type: string }) => {
      if (m.type === 'open') post({ type: 'state', opened: await openInBrowser(file) })
      if (m.type === 'copy') {
        await vscode.env.clipboard.writeText(await playerUrl(file))
        post({ type: 'copied' })
      }
    })
    const forced = forceTab.delete(file)
    if (config().playIn === 'panel' && !forced) {
      // Play in the side panel and close this tab.
      void sidePanel.play(file)
      setTimeout(() => {
        for (const group of vscode.window.tabGroups.all) {
          for (const tab of group.tabs) {
            if (tab.input instanceof vscode.TabInputCustom && tab.input.viewType === VIEW_TYPE && tab.input.uri.toString() === document.uri.toString()) {
              void vscode.window.tabGroups.close(tab)
            }
          }
        }
      }, 0)
      return
    }
    void history.opened(file).then(() => sidePanel.refresh())
    if (config().playIn === 'vscode' || forced) {
      try {
        panel.webview.options = { enableScripts: true, localResourceRoots: playerRoots(file) }
        panel.webview.html = await webviewPlayer(panel.webview, file)
      } catch (e) {
        log.appendLine(`player unavailable for ${name}: ${String(e)}`)
        panel.webview.html = card(name)
      }
      return
    }
    panel.webview.html = card(name)
    void describe(file, config().ffprobePath)
      .then((d) => post({ type: 'info', text: formatDetails(d) }))
      .catch(() => {})
    const last = recentlyOpened.get(file) ?? 0
    if (Date.now() - last > 30_000) {
      recentlyOpened.set(file, Date.now())
      post({ type: 'state', opened: await openInBrowser(file) })
    } else {
      post({ type: 'state', opened: false })
    }
  }
}

function card(name: string): string {
  const nonce = randomBytes(16).toString('hex')
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style nonce="${nonce}">
  body { display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;
         font-family: var(--vscode-font-family); color: var(--vscode-foreground); }
  main { max-width: 34em; padding: 0 1em; text-align: center; }
  h1 { font-size: 1.25em; font-weight: 600; margin: 0 0 0.4em; word-break: break-all; }
  #state { margin: 0 0 1.2em; opacity: 0.85; }
  #info { font-family: var(--vscode-editor-font-family); font-size: 12px; opacity: 0.7; margin: 0 0 1.4em; min-height: 1em; }
  button { font: inherit; padding: 6px 14px; margin: 0 4px; border: none; border-radius: 2px; cursor: pointer;
           color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  p.hint { margin-top: 1.6em; font-size: 12px; opacity: 0.6; line-height: 1.6; }
</style>
</head>
<body>
<main>
  <h1>${esc(name)}</h1>
  <p id="state">Opening the player in your browser…</p>
  <p id="info"></p>
  <button id="open" type="button">▶ Play in browser</button>
  <button id="copy" class="secondary" type="button">Copy link</button>
  <p class="hint">The original file plays in your own browser, decoded by your computer: full quality, no conversion.<br>
  Keys there: Space play · ←/→ 5 s · , . one frame · A/B repeat a part · S save frame · P picture in picture · ? all keys</p>
</main>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi()
  const state = document.getElementById('state')
  document.getElementById('open').addEventListener('click', () => vscode.postMessage({ type: 'open' }))
  document.getElementById('copy').addEventListener('click', () => vscode.postMessage({ type: 'copy' }))
  window.addEventListener('message', (e) => {
    const m = e.data
    if (m.type === 'state') state.textContent = m.opened ? 'Playing in your browser.' : 'Press Play in browser to watch it.'
    if (m.type === 'info') document.getElementById('info').textContent = m.text
    if (m.type === 'copied') state.textContent = 'Link copied: paste it into any browser on this computer.'
  })
</script>
</body>
</html>`
}

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel('Play with Sound')
  extensionUri = context.extensionUri
  version = String(context.extension.packageJSON.version ?? '')
  server = new PlayerServer(vscode.Uri.joinPath(context.extensionUri, 'media').fsPath)
  positions = new Positions(context.globalState)
  history = new History(context.globalState)
  sidePanel = new PanelProvider({
    history,
    playerUrl,
    webviewPlayer: (webview, file, note) => webviewPlayer(webview, file, note, 'panel'),
    roots: playerRoots,
    openInBrowser: (file) => openInBrowser(file),
    openInEditor: async (file) => {
      forceTab.add(file)
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), VIEW_TYPE)
    },
    thumbnail: (file) => thumbnail(file, { ffmpegPath: config().ffmpegPath }),
    thumbRoot: vscode.Uri.file(COPY_DIR),
    log: (line) => log.appendLine(line),
  })
  try {
    const removed = pruneCopies(COPY_DIR)
    if (removed.length) log.appendLine(`removed ${removed.length} old copies`)
  } catch (err) {
    log.appendLine(`could not tidy ${COPY_DIR}: ${String(err)}`)
  }
  const target = (uri?: vscode.Uri) => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab
    return uri ?? (tab?.input instanceof vscode.TabInputCustom ? tab.input.uri : vscode.window.activeTextEditor?.document.uri)
  }
  context.subscriptions.push(
    log,
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, new PlayerProvider(), {
      supportsMultipleEditorsPerDocument: true,
      // Keep the page when its tab is hidden: otherwise switching tabs reloads it and stops the film,
      // floating or not.
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('playWithSound.open', (uri?: vscode.Uri) => {
      const t = target(uri)
      if (t) void openInBrowser(t.fsPath)
    }),
    vscode.commands.registerCommand('playWithSound.copyLink', async (uri?: vscode.Uri) => {
      const t = target(uri)
      if (!t) return
      await vscode.env.clipboard.writeText(await playerUrl(t.fsPath))
      void vscode.window.showInformationMessage('Play with Sound: player link copied.')
    }),
    vscode.commands.registerCommand('playWithSound.showLog', () => log.show()),
    vscode.window.registerWebviewViewProvider(PanelProvider.id, sidePanel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('playWithSound.playInPanel', (uri?: vscode.Uri) => {
      const t = target(uri)
      if (t) void sidePanel.play(t.fsPath)
    }),
    vscode.commands.registerCommand('playWithSound.panelToEditor', () => sidePanel.toEditor()),
    vscode.commands.registerCommand('playWithSound.clearHistory', () => sidePanel.clear()),
    vscode.commands.registerCommand('playWithSound.chooseWhere', chooseWhere),
  )
}

/** Where media files open: a short pick of the three places, saved as playWithSound.playIn. */
async function chooseWhere(): Promise<void> {
  const now = config().playIn
  const items: (vscode.QuickPickItem & { value: 'vscode' | 'panel' | 'browser' })[] = [
    { value: 'vscode', label: 'An editor tab', detail: 'Plays inside VS Code, like any file.' },
    { value: 'panel', label: 'The side panel', detail: 'Plays beside your work and keeps playing while you switch and close files.' },
    { value: 'browser', label: 'My browser', detail: 'The original file at full quality, decoded by your computer.' },
  ]
  for (const i of items) i.description = i.value === now ? 'current' : undefined
  const pick = await vscode.window.showQuickPick(items, { title: 'Open media files in', placeHolder: 'Where should media files open?' })
  if (pick) await vscode.workspace.getConfiguration('playWithSound').update('playIn', pick.value, vscode.ConfigurationTarget.Global)
}

export function deactivate(): void {
  server?.dispose()
}

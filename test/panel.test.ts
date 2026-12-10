import { describe, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({
  commands: { executeCommand: vi.fn() },
  workspace: { getConfiguration: () => ({ get: () => 'vscode', update: vi.fn() }), asRelativePath: (p: string) => p },
  window: { showErrorMessage: vi.fn(), showWarningMessage: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}))

import { PanelProvider } from '../src/panel'

/** A fake webview view that records every page it is given and lets the test send messages. */
function fakeView() {
  let receive: (m: unknown) => Promise<void> = async () => {}
  const pages: string[] = []
  const webview = {
    options: {},
    set html(v: string) {
      pages.push(v)
    },
    get html() {
      return pages[pages.length - 1] ?? ''
    },
    postMessage: vi.fn(),
    onDidReceiveMessage: (f: (m: unknown) => Promise<void>) => {
      receive = f
    },
  }
  const view = { webview, visible: true, show: vi.fn(), onDidDispose: vi.fn(), onDidChangeVisibility: vi.fn() }
  return { view, pages, send: (m: unknown) => receive(m) }
}

function provider() {
  const played: string[] = []
  const p = new PanelProvider({
    history: { list: () => [], opened: async () => {}, remove: async () => {}, clear: async () => {} } as never,
    playerUrl: async (f) => `http://x/${f}`,
    webviewPlayer: async (_w, f) => {
      played.push(f)
      return `<html><body>player ${f}</body></html>`
    },
    roots: () => [],
    openInBrowser: async () => true,
    openInEditor: async () => {},
    log: () => {},
  })
  return { p, played }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('side panel', () => {
  it('loads a player once, though its page says «ready» after every load', async () => {
    const { p, played } = provider()
    const { view, send } = fakeView()
    await p.resolveWebviewView(view as never)
    await p.play('/films/a.mp4')
    // The player page loads and says ready, again and again: no reload follows.
    for (let i = 0; i < 5; i++) {
      await send({ type: 'ready' })
      await settle()
    }
    expect(played).toEqual(['/films/a.mp4'])
  })

  it('loads the file waiting for the panel into its first, empty page', async () => {
    const { p, played } = provider()
    const { view, send } = fakeView()
    await p.play('/films/b.mp4') // no view yet: waits
    await p.resolveWebviewView(view as never)
    await send({ type: 'ready' })
    await settle()
    await send({ type: 'ready' })
    await settle()
    expect(played).toEqual(['/films/b.mp4'])
  })

  it('plays a history item when clicked, even the one already playing', async () => {
    const { p, played } = provider()
    const { view, send } = fakeView()
    await p.resolveWebviewView(view as never)
    await send({ type: 'play', file: '/films/c.mp4' })
    await settle()
    await send({ type: 'ready' })
    await send({ type: 'play', file: '/films/c.mp4' })
    await settle()
    await send({ type: 'ready' })
    await settle()
    expect(played).toEqual(['/films/c.mp4', '/films/c.mp4'])
  })
})

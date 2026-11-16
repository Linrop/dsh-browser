// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_VIEW_POLL_ACTIVE_WINDOW_MS, LIVE_VIEW_POLL_MIN_GAP_MS, LIVE_VIEW_POLL_SLOW_MS } from '../src/background/live-view.ts'

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  readonly sent: unknown[] = []

  constructor(readonly url: string) {
    super()
    FakeWebSocket.instances.push(this)
  }

  send(value: string): void {
    this.sent.push(JSON.parse(value))
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }

  receive(frame: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.dispatchEvent(new CloseEvent('close', { code, reason }))
  }
}

function chromeEvent<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>()
  return {
    addListener: vi.fn((listener: (...args: T) => void) => { listeners.add(listener) }),
    emit: (...args: T) => { for (const listener of listeners) listener(...args) },
  }
}

/** Panels opened by the running test; closing them stops that background's live view. */
const openPanels: Array<{ onDisconnect: { emit(): void } }> = []

function panelPort() {
  const onMessage = chromeEvent<[unknown]>()
  const onDisconnect = chromeEvent<[]>()
  const postMessage = vi.fn()
  const port = { name: 'dsh-panel', postMessage, onMessage, onDisconnect } as unknown as chrome.runtime.Port
  openPanels.push({ onDisconnect })
  return { onDisconnect, onMessage, port, postMessage }
}

/** A fake browser with one controlled tab (id 1, window 1) and a recording debugger. */
function mockChrome() {
  const url = 'https://app.example/page'
  const tab = { id: 1, windowId: 1, index: 0, active: true, groupId: -1, title: 'Page', url } as chrome.tabs.Tab
  /** Window 1's state as `chrome.windows.get` reports it. */
  const win = { state: 'normal' }
  const onConnect = chromeEvent<[chrome.runtime.Port]>()
  const sessionData: Record<string, unknown> = {}
  const commands: string[] = []
  const debuggerEvents = chromeEvent<[{ tabId?: number }, string, object?]>()
  const debuggerApi = {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async (_target: { tabId: number }) => undefined),
    sendCommand: vi.fn(async (_target: { tabId: number }, method: string) => {
      commands.push(method)
      if (method === 'Runtime.evaluate') {
        return { result: { value: JSON.stringify({ viewportWidth: 800, viewportHeight: 600, scrollX: 0, scrollY: 0, dpr: 1 }) } }
      }
      if (method === 'Page.captureScreenshot') return { data: 'QUJD' }
      return {}
    }),
    onDetach: chromeEvent<[{ tabId?: number }, string]>(),
    onEvent: debuggerEvents,
  }
  const tabs = {
    get: vi.fn(async () => ({ ...tab })),
    // Window 2 holds one other tab; every other query answers with the controlled tab.
    query: vi.fn(async (query: { windowId?: number }) => (query.windowId === 2
      ? [{ id: 9, windowId: 2, index: 0, active: true, groupId: -1, title: 'Other', url: 'https://other.example/' }]
      : [{ ...tab }])),
    remove: vi.fn(async () => undefined),
    group: vi.fn(async () => 41),
    ungroup: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => ({ ok: true, result: { text: 'page' } })),
    onActivated: chromeEvent<[{ tabId: number; windowId: number }]>(),
    onUpdated: chromeEvent<[number, chrome.tabs.TabChangeInfo, chrome.tabs.Tab]>(),
    onReplaced: chromeEvent<[number, number]>(),
    onRemoved: chromeEvent<[number]>(),
    onAttached: chromeEvent<[number, object]>(),
    onDetached: chromeEvent<[number, object]>(),
  }
  const windows = {
    WINDOW_ID_NONE: -1,
    get: vi.fn(async (id: number) => ({ id, state: win.state })),
    getAll: vi.fn(async () => [{ id: 1 }]),
    getLastFocused: vi.fn(async () => ({ id: 1 })),
    onFocusChanged: chromeEvent<[number]>(),
    onBoundsChanged: chromeEvent<[object]>(),
    onRemoved: chromeEvent<[number]>(),
  }
  vi.stubGlobal('chrome', {
    action: {
      setBadgeText: vi.fn(async () => undefined),
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeTextColor: vi.fn(async () => undefined),
    },
    alarms: { create: vi.fn(), clear: vi.fn(async () => true), onAlarm: chromeEvent<[chrome.alarms.Alarm]>() },
    debugger: debuggerApi,
    notifications: { create: vi.fn(async () => ''), clear: vi.fn(async () => true), onClicked: chromeEvent<[string]>() },
    runtime: {
      id: 'test-extension',
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onConnect,
      onMessage: chromeEvent<[unknown, chrome.runtime.MessageSender, (response: unknown) => void]>(),
    },
    sidePanel: { open: vi.fn(async () => {}), setPanelBehavior: vi.fn(async () => {}) },
    storage: {
      local: {
        get: vi.fn(async () => ({
          dshSettings: { bridgeUrl: 'wss://bridge.example/ext/bridge', unrestrictedBrowserAccess: true, indicatorMode: 'off' },
        })),
        set: vi.fn(async () => {}),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(sessionData, items) }),
        remove: vi.fn(async (key: string) => { delete sessionData[key] }),
      },
    },
    tabGroups: { update: vi.fn(async () => undefined), query: vi.fn(async () => []), get: vi.fn(async () => undefined) },
    tabs,
    webNavigation: {
      getAllFrames: vi.fn(async () => [{ tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'document-1', url }]),
      onCommitted: chromeEvent<[{ tabId: number; frameId: number }]>(),
    },
    scripting: { executeScript: vi.fn(async () => []) },
    windows,
  } as unknown as typeof chrome)
  const count = (method: string): number => commands.filter((command) => command === method).length
  return { commands, count, debuggerApi, debuggerEvents, onConnect, sessionData, tab, tabs, win, windows }
}

type ChromeMock = ReturnType<typeof mockChrome>

/** Open a panel, connect the socket, and bind the session to tab 1. */
async function connectWithSession(chromeMock: ChromeMock, sessionId = 'session-1') {
  const panel = panelPort()
  const sockets = FakeWebSocket.instances.length
  chromeMock.onConnect.emit(panel.port)
  await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(sockets + 1) })
  const socket = FakeWebSocket.instances[sockets]!
  socket.open()
  await vi.waitFor(() => { expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'hello' })) })
  socket.receive({ t: 'hello.ok', caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 } })
  panel.onMessage.emit({ type: 'session.active', sessionId, isNew: true })
  await vi.waitFor(() => {
    expect(JSON.stringify(chromeMock.sessionData.dshTabAffinity ?? {})).toContain(sessionId)
  })
  return { panel, socket, sessionId }
}

/** The last live-view state the background sent to a panel. */
function liveState(panel: ReturnType<typeof panelPort>): unknown {
  return panel.postMessage.mock.calls
    .map((call) => call[0] as { type?: string; state?: unknown })
    .filter((message) => message.type === 'live-view-state')
    .at(-1)?.state
}

const STREAM = { status: 'streaming', source: 'stream', tabId: 1 }
const POLL = { status: 'streaming', source: 'poll', tabId: 1 }

/** Load the background, bind tab 1, and turn the live view on from one panel. */
async function startLiveView(chromeMock: ChromeMock) {
  vi.stubGlobal('WebSocket', FakeWebSocket)
  await import('../src/background/index.ts')
  const session = await connectWithSession(chromeMock)
  session.panel.onMessage.emit({ type: 'live-view', enabled: true })
  return session
}

afterEach(() => {
  // A background left polling would send its commands to the next test's fake browser.
  for (const panel of openPanels.splice(0)) panel.onDisconnect.emit()
  if (vi.isFakeTimers()) vi.clearAllTimers()
  vi.useRealTimers()
  vi.doUnmock('../src/background/tools.ts')
  vi.resetModules()
  vi.unstubAllGlobals()
  FakeWebSocket.instances = []
})

describe('live view source follows the controlled tab\'s visibility', () => {
  it('streams the active tab and polls it while its window is minimized', async () => {
    const chromeMock = mockChrome()
    const { panel } = await startLiveView(chromeMock)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })
    expect(chromeMock.count('Page.startScreencast')).toBe(1)
    expect(chromeMock.count('Page.captureScreenshot')).toBe(0)

    chromeMock.win.state = 'minimized'
    chromeMock.windows.onBoundsChanged.emit({})
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
    await vi.waitFor(() => { expect(chromeMock.count('Page.captureScreenshot')).toBeGreaterThan(0) })
    expect(chromeMock.count('Page.stopScreencast')).toBe(1)
    expect(chromeMock.commands).not.toContain('Page.bringToFront')

    // Restoring moves focus, the signal on browsers without a bounds event.
    chromeMock.win.state = 'normal'
    chromeMock.windows.onFocusChanged.emit(1)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })
    expect(chromeMock.count('Page.startScreencast')).toBe(2)

    chromeMock.win.state = 'minimized'
    chromeMock.windows.onFocusChanged.emit(-1)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
    expect(chromeMock.count('Page.stopScreencast')).toBe(2)
  })

  it('switches source when the controlled tab is moved between windows', async () => {
    const chromeMock = mockChrome()
    const { panel } = await startLiveView(chromeMock)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })

    chromeMock.tab.active = false
    chromeMock.tabs.onDetached.emit(1, {})
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })

    chromeMock.tab.active = true
    chromeMock.tabs.onAttached.emit(1, {})
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })
  })

  it('switches source when another tab is activated in a window that is not focused', async () => {
    const chromeMock = mockChrome()
    const { panel } = await startLiveView(chromeMock)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })

    // The user works in window 2; the controlled tab stays the active tab of window 1.
    chromeMock.windows.onFocusChanged.emit(2)
    await vi.waitFor(() => { expect(chromeMock.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 2 }) })
    expect(liveState(panel)).toEqual(STREAM)

    chromeMock.tab.active = false
    chromeMock.tabs.onActivated.emit({ tabId: 5, windowId: 1 })
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
  })

  it('polls a stream that Chrome reports as hidden', async () => {
    const chromeMock = mockChrome()
    const { panel } = await startLiveView(chromeMock)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(STREAM) })

    // A covered window: the tab is active and not minimized, but Chrome stopped drawing it.
    chromeMock.debuggerEvents.emit({ tabId: 1 }, 'Page.screencastVisibilityChanged', { visible: false })
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
    expect(chromeMock.count('Page.stopScreencast')).toBe(1)
  })
})

describe('live view after a tool call', () => {
  for (const outcome of ['finishes', 'throws'] as const) {
    it(`captures a still of the hidden tab right after a tool call ${outcome}`, async () => {
      vi.useFakeTimers()
      vi.doMock('../src/background/tools.ts', async (importOriginal) => ({
        ...await importOriginal<Record<string, unknown>>(),
        dispatchToolCall: async () => {
          if (outcome === 'throws') throw new Error('dispatch failed')
          return { ok: true, result: { text: 'done' } }
        },
      }))
      const chromeMock = mockChrome()
      chromeMock.tab.active = false
      const { panel, socket, sessionId } = await startLiveView(chromeMock)
      await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })

      // Leave the fast window, then stop just after a slow tick captured.
      await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_ACTIVE_WINDOW_MS + LIVE_VIEW_POLL_SLOW_MS)
      let quiet = chromeMock.count('Page.captureScreenshot')
      for (let step = 0; step < 100 && chromeMock.count('Page.captureScreenshot') === quiet; step += 1) {
        await vi.advanceTimersByTimeAsync(100)
      }
      quiet = chromeMock.count('Page.captureScreenshot')
      await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MIN_GAP_MS)
      expect(chromeMock.count('Page.captureScreenshot')).toBe(quiet)

      socket.receive({
        t: 'tool.call',
        id: 'call-live',
        name: 'browser_click',
        args: { index: 1 },
        expiresAt: Date.now() + 60_000,
        sessionId,
      })
      for (let step = 0; step < 50 && !socket.sent.some((frame) => (frame as { id?: string }).id === 'call-live'); step += 1) {
        await vi.advanceTimersByTimeAsync(10)
      }
      expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'call-live', ok: outcome === 'finishes' }))
      await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MIN_GAP_MS)
      // Without the notification the next still would be a slow interval away.
      expect(chromeMock.count('Page.captureScreenshot')).toBe(quiet + 1)
    })
  }
})

describe('live view when the bridge stops', () => {
  it('reports no controlled tab, stops polling, releases the debugger, and resumes with a new connection', async () => {
    vi.useFakeTimers()
    const chromeMock = mockChrome()
    chromeMock.tab.active = false
    const { panel, socket } = await startLiveView(chromeMock)
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
    await vi.waitFor(() => { expect(chromeMock.count('Page.captureScreenshot')).toBeGreaterThan(0) })

    // 4000 is the replacement code: the bridge stops instead of reconnecting.
    socket.close(4000, 'replaced')
    await vi.waitFor(() => { expect(liveState(panel)).toEqual({ status: 'unavailable', code: 'no-controlled-tab' }) })
    expect(chromeMock.debuggerApi.detach).toHaveBeenCalledWith({ tabId: 1 })
    const captures = chromeMock.count('Page.captureScreenshot')
    const attaches = chromeMock.debuggerApi.attach.mock.calls.length
    chromeMock.debuggerApi.detach.mockClear()
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS * 30)
    expect(chromeMock.count('Page.captureScreenshot')).toBe(captures)
    expect(chromeMock.debuggerApi.attach).toHaveBeenCalledTimes(attaches)
    // No idle-detach timer was left behind for the already detached tab.
    expect(chromeMock.debuggerApi.detach).not.toHaveBeenCalled()

    await connectWithSession(chromeMock, 'session-2')
    await vi.waitFor(() => { expect(liveState(panel)).toEqual(POLL) })
    await vi.waitFor(() => { expect(chromeMock.count('Page.captureScreenshot')).toBeGreaterThan(captures) })
  })
})

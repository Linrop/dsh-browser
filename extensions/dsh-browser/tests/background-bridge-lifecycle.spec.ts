// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'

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

function panelPort() {
  const onMessage = chromeEvent<[unknown]>()
  const onDisconnect = chromeEvent<[]>()
  const postMessage = vi.fn()
  const port = {
    name: 'dsh-panel',
    postMessage,
    onMessage,
    onDisconnect,
  } as unknown as chrome.runtime.Port
  return { onDisconnect, onMessage, port, postMessage }
}

function mockChrome(options: {
  /** Set false to model a build without the offscreen API (Firefox). */
  offscreenEnabled?: boolean
  /** Set false to model a build without the `downloads` permission (Firefox). */
  downloadsEnabled?: boolean
  download?: (options: chrome.downloads.DownloadOptions) => Promise<number>
  localGet?: () => Promise<Record<string, unknown>>
  localSet?: (items: Record<string, unknown>) => Promise<void>
  tabGet?: (tabId: number) => Promise<chrome.tabs.Tab>
  tabQuery?: (queryInfo: chrome.tabs.QueryInfo) => Promise<chrome.tabs.Tab[]>
  tabRemove?: (tabId: number) => Promise<void>
  tabSendMessage?: (tabId: number, message: unknown) => Promise<unknown>
  captureVisibleTab?: () => Promise<string>
  runtimeSendMessage?: (message: unknown) => Promise<unknown>
  executeScript?: () => Promise<unknown>
} = {}) {
  const onConnect = chromeEvent<[chrome.runtime.Port]>()
  const onAlarm = chromeEvent<[chrome.alarms.Alarm]>()
  let offscreenOpen = false
  const offscreen = {
    hasDocument: vi.fn(async () => offscreenOpen),
    createDocument: vi.fn(async () => { offscreenOpen = true }),
    closeDocument: vi.fn(async () => { offscreenOpen = false }),
  }
  const downloads = {
    download: vi.fn(options.download ?? (async () => 7)),
    onChanged: chromeEvent<[chrome.downloads.DownloadDelta]>(),
  }
  const alarms = {
    create: vi.fn(),
    clear: vi.fn(async () => true),
    onAlarm,
  }
  vi.stubGlobal('chrome', {
    alarms,
    notifications: {
      create: vi.fn(async () => ''),
      clear: vi.fn(async () => true),
      onClicked: chromeEvent<[string]>(),
    },
    runtime: {
      id: 'test-extension',
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onConnect,
      onMessage: chromeEvent<[unknown, chrome.runtime.MessageSender, (response: unknown) => void]>(),
      sendMessage: vi.fn(options.runtimeSendMessage ?? (async (message: unknown) => (
        (message as { type?: unknown }).type === 'DSH_OFFSCREEN_GIF'
          ? { ok: true, url: 'blob:chrome-extension://test/gif-1', filename: 'recording.gif' }
          : { ok: true }
      ))),
    },
    sidePanel: {
      open: vi.fn(async () => {}),
      setPanelBehavior: vi.fn(async () => {}),
    },
    storage: {
      local: {
        get: vi.fn(options.localGet ?? (async () => ({}))),
        set: vi.fn(options.localSet ?? (async () => {})),
      },
      session: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
    },
    tabs: {
      get: vi.fn(options.tabGet ?? (async (tabId: number) => ({ id: tabId, windowId: 1, title: 'Tab', url: 'https://example.com/' } as chrome.tabs.Tab))),
      query: vi.fn(options.tabQuery ?? (async () => [{ id: 1, windowId: 1, title: 'Tab', url: 'https://example.com/' }] as chrome.tabs.Tab[])),
      remove: vi.fn(options.tabRemove ?? (async () => {})),
      sendMessage: vi.fn(options.tabSendMessage ?? (async () => {})),
      captureVisibleTab: vi.fn(options.captureVisibleTab ?? (async () => 'data:image/png;base64,QUJD')),
      onActivated: chromeEvent<[{ tabId: number; windowId: number }]>(),
      onUpdated: chromeEvent<[number, chrome.tabs.TabChangeInfo, chrome.tabs.Tab]>(),
      onReplaced: chromeEvent<[number, number]>(),
      onRemoved: chromeEvent<[number]>(),
    },
    webNavigation: {
      getAllFrames: vi.fn(async () => [{
        tabId: 1,
        frameId: 0,
        parentFrameId: -1,
        documentId: 'document-1',
        url: 'https://example.com/',
      }]),
      onCommitted: chromeEvent<[{ tabId: number; frameId: number }]>(),
    },
    scripting: {
      executeScript: vi.fn(options.executeScript ?? (async () => [])),
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: chromeEvent<[number]>(),
      onRemoved: chromeEvent<[number]>(),
    },
    ...(options.offscreenEnabled === false ? {} : { offscreen }),
    ...(options.downloadsEnabled === false ? {} : { downloads }),
  } as unknown as typeof chrome)
  return { alarms, downloads, offscreen, onConnect, runtime: chrome.runtime, tabs: chrome.tabs, windows: chrome.windows }
}

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  FakeWebSocket.instances = []
})

describe('background bridge lifecycle', () => {
  it('does not probe, connect, or arm keepalive just because the extension loads', async () => {
    const chromeMock = mockChrome()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)

    await import('../src/background/index.ts')
    await vi.waitFor(() => { expect(chrome.storage.local.get).toHaveBeenCalled() })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(FakeWebSocket.instances).toHaveLength(0)
    expect(chromeMock.alarms.create).not.toHaveBeenCalled()
    expect(chromeMock.alarms.clear).toHaveBeenCalledWith('bridge-keepalive')
  })

  it('abandons an in-flight discovery when the last panel closes', async () => {
    const chromeMock = mockChrome()
    let finishDiscovery!: (response: Response) => void
    const fetchMock = vi.fn(async () => await new Promise<Response>((resolve) => {
      finishDiscovery = resolve
    }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')
    chromeMock.alarms.clear.mockClear()

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledOnce() })
    expect(chromeMock.alarms.create).toHaveBeenCalledWith('bridge-keepalive', { periodInMinutes: 0.5 })

    panel.onDisconnect.emit()
    finishDiscovery(new Response(null, { status: 503 }))
    await vi.waitFor(() => { expect(chromeMock.alarms.clear).toHaveBeenCalledWith('bridge-keepalive') })

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  it('does not let keepalive reclaim a bridge that replaced this client', async () => {
    const chromeMock = mockChrome()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    socket.close(4000, 'replaced')

    chromeMock.alarms.onAlarm.emit({ name: 'bridge-keepalive', scheduledTime: Date.now() })
    await new Promise((resolve) => { setTimeout(resolve, 0) })

    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('invalidates stale connection settings when their save outlives the panel', async () => {
    let finishSettingsWrite!: () => void
    const settingsWrite = new Promise<void>((resolve) => { finishSettingsWrite = resolve })
    const chromeMock = mockChrome({ localSet: async () => await settingsWrite })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const originalSocket = FakeWebSocket.instances[0]!
    originalSocket.open()
    await Promise.resolve()
    originalSocket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await vi.waitFor(() => {
      expect(panel.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }))
    })

    panel.onMessage.emit({
      type: 'settings',
      settings: { bridgeUrl: 'ws://127.0.0.1:3081', token: 'new-token' },
    })
    await vi.waitFor(() => { expect(chrome.storage.local.set).toHaveBeenCalledOnce() })
    panel.onDisconnect.emit()
    expect(originalSocket.readyState).toBe(FakeWebSocket.OPEN)

    finishSettingsWrite()
    await vi.waitFor(() => { expect(originalSocket.readyState).toBe(FakeWebSocket.CLOSED) })

    const reopened = panelPort()
    chromeMock.onConnect.emit(reopened.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    expect(FakeWebSocket.instances[1]!.url).toBe('ws://127.0.0.1:3081/ext/bridge')
  })

  it('acknowledges a policy setting only after persistence without restarting the bridge', async () => {
    let finishSettingsWrite!: () => void
    const settingsWrite = new Promise<void>((resolve) => { finishSettingsWrite = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({ dshSettings: { bridgeUrl: 'wss://bridge.example/ext/bridge', tabIsolation: false } }),
      localSet: async () => { await settingsWrite },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })

    panel.onMessage.emit({
      type: 'settings',
      id: 'settings-1',
      settings: { unrestrictedBrowserAccess: true },
    })
    await vi.waitFor(() => { expect(chrome.storage.local.set).toHaveBeenCalledOnce() })
    panel.onMessage.emit({
      type: 'settings',
      id: 'settings-2',
      settings: { approvalNotifications: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chrome.storage.local.set).toHaveBeenCalledOnce()
    expect(panel.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'settings.result',
      id: 'settings-1',
    }))
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(socket.readyState).toBe(FakeWebSocket.OPEN)

    finishSettingsWrite()
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'settings-1', ok: true })
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'settings-2', ok: true })
    })
    expect(chrome.storage.local.set).toHaveBeenCalledTimes(2)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(socket.readyState).toBe(FakeWebSocket.OPEN)
  })

  it('reports a settings persistence failure to the requesting panel', async () => {
    let settingsWrites = 0
    const chromeMock = mockChrome({
      localGet: async () => ({ dshSettings: { bridgeUrl: 'wss://bridge.example/ext/bridge', tabIsolation: false } }),
      localSet: async () => {
        settingsWrites += 1
        if (settingsWrites === 1) throw new Error('Storage is unavailable')
      },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    panel.onMessage.emit({
      type: 'settings',
      id: 'settings-failed',
      settings: { unrestrictedBrowserAccess: true },
    })

    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({
        type: 'settings.result',
        id: 'settings-failed',
        ok: false,
        error: { message: 'Storage is unavailable' },
      })
    })

    panel.onMessage.emit({
      type: 'settings',
      id: 'unrelated-setting-after-failure',
      settings: { approvalNotifications: false },
    })
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({
        type: 'settings.result',
        id: 'unrelated-setting-after-failure',
        ok: true,
      })
    })

    socket.receive({
      t: 'tool.call',
      id: 'close-after-failed-enable',
      name: 'browser_close_tab',
      args: { tabId: 1 },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'approval.request' }))
    })
    expect(chromeMock.tabs.remove).not.toHaveBeenCalled()
  })

  it('disarms selection capture as soon as unrestricted access is disabled', async () => {
    let finishSettingsWrite!: () => void
    const settingsWrite = new Promise<void>((resolve) => { finishSettingsWrite = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
          sharePageContent: 'off',
        },
      }),
      localSet: async () => { await settingsWrite },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    panel.onMessage.emit({ type: 'panel.window', windowId: 1 })
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(1, expect.objectContaining({
        type: 'DSH_SELECTION_WATCH',
        enabled: true,
      }))
    })
    vi.mocked(chromeMock.tabs.sendMessage).mockClear()

    panel.onMessage.emit({
      type: 'settings',
      id: 'disable-selection',
      settings: { unrestrictedBrowserAccess: false },
    })
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(1, expect.objectContaining({
        type: 'DSH_SELECTION_WATCH',
        enabled: false,
      }))
    })
    expect(panel.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'settings.result',
      id: 'disable-selection',
    }))

    finishSettingsWrite()
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'disable-selection', ok: true })
    })
  })

  it('cancels in-flight unrestricted calls before persisting revocation', async () => {
    let finishTabLookup!: (tab: chrome.tabs.Tab) => void
    const tabLookup = new Promise<chrome.tabs.Tab>((resolve) => { finishTabLookup = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
        },
      }),
      tabGet: async () => await tabLookup,
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    socket.receive({
      t: 'tool.call',
      id: 'close-in-flight',
      name: 'browser_close_tab',
      args: { tabId: 1 },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.get).toHaveBeenCalledWith(1) })

    panel.onMessage.emit({
      type: 'settings',
      settings: { unrestrictedBrowserAccess: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    panel.onMessage.emit({
      type: 'settings',
      settings: { approvalNotifications: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chrome.storage.local.set).not.toHaveBeenCalled()

    finishTabLookup({ id: 1, windowId: 1, title: 'Tab', url: 'https://example.com/' } as chrome.tabs.Tab)
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual({
        t: 'tool.result',
        id: 'close-in-flight',
        ok: false,
        error: { code: 'action-failed', message: 'Tool call was cancelled' },
      })
      expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({
        dshSettings: expect.objectContaining({ unrestrictedBrowserAccess: false }),
      }))
    })
    await vi.waitFor(() => { expect(chrome.storage.local.set).toHaveBeenCalledTimes(2) })

    expect(chromeMock.tabs.remove).not.toHaveBeenCalled()
  })

  it('settles a committed unrestricted action before persisting revocation', async () => {
    const events: string[] = []
    let finishClose!: () => void
    const close = new Promise<void>((resolve) => { finishClose = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
        },
      }),
      localSet: async () => { events.push('saved') },
      tabRemove: async () => {
        await close
        events.push('closed')
      },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    socket.receive({
      t: 'tool.call',
      id: 'close-committed',
      name: 'browser_close_tab',
      args: { tabId: 1 },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.remove).toHaveBeenCalledWith(1) })

    panel.onMessage.emit({
      type: 'settings',
      settings: { unrestrictedBrowserAccess: false },
    })
    await Promise.resolve()
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    expect(socket.sent).not.toContainEqual(expect.objectContaining({
      t: 'tool.result',
      id: 'close-committed',
      ok: false,
    }))

    finishClose()
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({
        t: 'tool.result',
        id: 'close-committed',
        ok: true,
      }))
      expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({
        dshSettings: expect.objectContaining({ unrestrictedBrowserAccess: false }),
      }))
    })
    expect(events).toEqual(['closed', 'saved'])
  })

  it('keeps a rapid re-enable restricted until revocation settles and persists toggles in order', async () => {
    let finishFirstClose!: () => void
    const firstClose = new Promise<void>((resolve) => { finishFirstClose = resolve })
    const persistedAccess: boolean[] = []
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
        },
      }),
      localSet: async (items) => {
        persistedAccess.push((items.dshSettings as { unrestrictedBrowserAccess: boolean }).unrestrictedBrowserAccess)
      },
      tabGet: async (tabId) => ({ id: tabId, windowId: 1, title: `Tab ${tabId}`, url: `https://example.com/${tabId}` } as chrome.tabs.Tab),
      tabRemove: async (tabId) => {
        if (tabId === 1) await firstClose
      },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    socket.receive({
      t: 'tool.call',
      id: 'close-before-toggle',
      name: 'browser_close_tab',
      args: { tabId: 1 },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.remove).toHaveBeenCalledWith(1) })

    panel.onMessage.emit({ type: 'settings', id: 'disable-fast', settings: { unrestrictedBrowserAccess: false } })
    panel.onMessage.emit({ type: 'settings', id: 'enable-fast', settings: { unrestrictedBrowserAccess: true } })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    socket.receive({
      t: 'tool.call',
      id: 'close-during-revocation',
      name: 'browser_close_tab',
      args: { tabId: 2 },
      expiresAt: Date.now() + 10_000,
    })

    const approval = await vi.waitFor(() => {
      const message = panel.postMessage.mock.calls
        .map((args: unknown[]) => args[0] as { type?: string; request?: { id?: string } })
        .find((value) => value.type === 'approval.request')
      expect(message?.request?.id).toBeTypeOf('string')
      return message!
    })
    expect(chromeMock.tabs.remove).not.toHaveBeenCalledWith(2)
    expect(chrome.storage.local.set).not.toHaveBeenCalled()

    finishFirstClose()
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'disable-fast', ok: true })
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'enable-fast', ok: true })
    })
    expect(persistedAccess).toEqual([false, true])
    expect(FakeWebSocket.instances).toHaveLength(1)

    panel.onMessage.emit({
      type: 'approval.response',
      id: approval.request!.id,
      decision: 'allow-once',
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.remove).toHaveBeenCalledWith(2) })
  })

  it('waits for disconnected committed actions during revocation and drops their results', async () => {
    let finishClose!: () => void
    const close = new Promise<void>((resolve) => { finishClose = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
        },
      }),
      tabRemove: async () => { await close },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const originalSocket = FakeWebSocket.instances[0]!
    originalSocket.open()
    await Promise.resolve()
    originalSocket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    originalSocket.receive({
      t: 'tool.call',
      id: 'old-close',
      name: 'browser_close_tab',
      args: { tabId: 1 },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.remove).toHaveBeenCalledWith(1) })

    panel.onMessage.emit({
      type: 'settings',
      settings: { bridgeUrl: 'wss://replacement.example/ext/bridge' },
    })
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    const replacementSocket = FakeWebSocket.instances[1]!
    replacementSocket.open()
    await Promise.resolve()
    replacementSocket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()

    panel.onMessage.emit({
      type: 'settings',
      id: 'disable-after-reconnect',
      settings: { unrestrictedBrowserAccess: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    const savedBeforeClose = vi.mocked(chrome.storage.local.set).mock.calls.some(([items]) => (
      (items.dshSettings as { unrestrictedBrowserAccess?: boolean }).unrestrictedBrowserAccess === false
    ))
    finishClose()
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'disable-after-reconnect', ok: true })
    })
    expect(savedBeforeClose).toBe(false)

    expect(originalSocket.sent).not.toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'old-close' }))
    expect(replacementSocket.sent).not.toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'old-close' }))
  })

  it('does not send a navigation result across a reconnect during its checkpoint', async () => {
    const tab = { id: 1, windowId: 1, title: 'New tab', url: 'chrome://newtab/' } as chrome.tabs.Tab
    let pauseCheckpoint = false
    let checkpointStarted = false
    let finishCheckpoint!: (tab: chrome.tabs.Tab) => void
    const checkpoint = new Promise<chrome.tabs.Tab>((resolve) => { finishCheckpoint = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({ dshSettings: {
        bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
        unrestrictedBrowserAccess: true,
      } }),
      tabQuery: async () => [tab],
      tabGet: async () => {
        if (!pauseCheckpoint) return tab
        checkpointStarted = true
        return checkpoint
      },
    })
    chrome.tabs.reload = vi.fn(async () => { pauseCheckpoint = true })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')
    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const original = FakeWebSocket.instances[0]!
    original.open()
    await Promise.resolve()
    original.receive({ t: 'hello.ok', caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 } })
    await Promise.resolve()
    original.receive({
      t: 'tool.call', id: 'follow-before-reload', name: 'browser_follow_tab',
      sessionId: 'checkpoint-session', args: { tabId: 1 }, expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => {
      expect(original.sent).toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'follow-before-reload', ok: true }))
    })
    original.receive({
      t: 'tool.call', id: 'old-reload', name: 'browser_reload',
      sessionId: 'checkpoint-session', args: {}, expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(checkpointStarted).toBe(true) })
    panel.onMessage.emit({ type: 'settings', settings: { bridgeUrl: 'wss://replacement.example/ext/bridge' } })
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    const replacement = FakeWebSocket.instances[1]!
    replacement.open()
    await Promise.resolve()
    replacement.receive({ t: 'hello.ok', caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 } })
    await Promise.resolve()
    finishCheckpoint(tab)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    for (const socket of [original, replacement]) {
      expect(socket.sent).not.toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'old-reload' }))
    }
  })

  it('cancels unrestricted recovery after an undelivered action rolls back its commit', async () => {
    let finishInjection!: () => void
    const injection = new Promise<void>((resolve) => { finishInjection = resolve })
    const actionMessages: unknown[] = []
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
        },
      }),
      tabSendMessage: async (_tabId, message) => {
        if ((message as { type?: unknown }).type !== 'DSH_ACTION') return undefined
        actionMessages.push(message)
        throw new Error('Could not establish connection. Receiving end does not exist.')
      },
      executeScript: async () => { await injection },
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    socket.receive({
      t: 'tool.call',
      id: 'recovering-action',
      name: 'browser_press',
      args: { key: 'Enter' },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => { expect(chrome.scripting.executeScript).toHaveBeenCalledOnce() })

    panel.onMessage.emit({
      type: 'settings',
      settings: { unrestrictedBrowserAccess: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chrome.storage.local.set).not.toHaveBeenCalled()

    finishInjection()
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({
        t: 'tool.result',
        id: 'recovering-action',
        ok: false,
      }))
      expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({
        dshSettings: expect.objectContaining({ unrestrictedBrowserAccess: false }),
      }))
    })
    expect(actionMessages).toHaveLength(1)
  })

  it('keeps an already-started restricted call under approval across access toggles', async () => {
    let holdTarget = false
    let releaseTarget!: (tabs: chrome.tabs.Tab[]) => void
    const target = new Promise<chrome.tabs.Tab[]>((resolve) => { releaseTarget = resolve })
    const tab = { id: 1, windowId: 1, title: 'Tab', url: 'https://example.com/' } as chrome.tabs.Tab
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: false,
          sharePageContent: 'auto',
        },
      }),
      tabQuery: async (queryInfo) => holdTarget && queryInfo.active === true ? await target : [tab],
      tabSendMessage: async (_tabId, message) => (message as { type?: unknown }).type === 'DSH_ACTION'
        ? { ok: true, result: { text: 'Pressed Enter.' } }
        : undefined,
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    holdTarget = true
    socket.receive({
      t: 'tool.call',
      id: 'restricted-across-toggle',
      name: 'browser_press',
      args: { key: 'Enter' },
      expiresAt: Date.now() + 10_000,
    })
    await vi.waitFor(() => {
      expect(chromeMock.tabs.query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true })
    })

    panel.onMessage.emit({ type: 'settings', settings: { unrestrictedBrowserAccess: true } })
    await vi.waitFor(() => { expect(chrome.storage.local.set).toHaveBeenCalledOnce() })
    releaseTarget([tab])
    const approval = await vi.waitFor(() => {
      const message = panel.postMessage.mock.calls
        .map((args: unknown[]) => args[0] as { type?: string; request?: { id?: string } })
        .find((value) => value.type === 'approval.request')
      expect(message?.request?.id).toBeTypeOf('string')
      return message!
    })

    panel.onMessage.emit({ type: 'settings', settings: { unrestrictedBrowserAccess: false } })
    await vi.waitFor(() => { expect(chrome.storage.local.set).toHaveBeenCalledTimes(2) })
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(socket.sent).not.toContainEqual(expect.objectContaining({
      t: 'tool.result',
      id: 'restricted-across-toggle',
    }))

    panel.onMessage.emit({
      type: 'approval.response',
      id: approval.request!.id,
      decision: 'allow-once',
    })
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({
        t: 'tool.result',
        id: 'restricted-across-toggle',
        ok: true,
      }))
    })
  })

  it('waits for and suppresses an unrestricted automatic snapshot during revocation', async () => {
    let finishSnapshot!: (answer: unknown) => void
    const snapshot = new Promise<unknown>((resolve) => { finishSnapshot = resolve })
    const chromeMock = mockChrome({
      localGet: async () => ({
        dshSettings: {
          bridgeUrl: 'wss://bridge.example/ext/bridge',
              // These cases exercise approval/revocation, not tab isolation; the
              // isolation default is covered by tests/tab-isolation.spec.ts.
              tabIsolation: false,
          unrestrictedBrowserAccess: true,
          sharePageContent: 'off',
        },
      }),
      tabSendMessage: async (_tabId, message) => (message as { type?: unknown }).type === 'DSH_ACTION'
        ? await snapshot
        : undefined,
    })
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await Promise.resolve()
    panel.onMessage.emit({ type: 'session.active', sessionId: 'session-refresh', isNew: true })
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(1, expect.objectContaining({
        type: 'DSH_ACTION',
        action: 'browser_snapshot',
      }), expect.any(Object))
    })

    panel.onMessage.emit({
      type: 'settings',
      id: 'disable-refresh',
      settings: { unrestrictedBrowserAccess: false },
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chrome.storage.local.set).not.toHaveBeenCalled()

    finishSnapshot({ ok: true, result: { text: 'private page snapshot' } })
    await vi.waitFor(() => {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: 'settings.result', id: 'disable-refresh', ok: true })
    })
    expect(socket.sent).not.toContainEqual(expect.objectContaining({
      t: 'rpc',
      method: 'bridge.injectBrowserSnapshot',
    }))
  })
})

describe('bridge watchdog and keepalive', () => {
  const CAPS_FRAME = {
    t: 'hello.ok',
    caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
  }

  it('closes a socket that misses the 30 s handshake deadline', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('WebSocket', FakeWebSocket)
      const { BridgeClient, CONNECT_TIMEOUT_MS } = await import('../src/background/bridge.ts')
      const states: string[] = []
      const client = new BridgeClient(
        { onStateChange: (state) => states.push(state), onFrame: () => {}, onHelloOk: () => {} },
        async () => true,
        () => true,
      )
      client.start('ws://127.0.0.1:3080/ext/bridge', 'token')
      // The probe and the socket creation are microtasks, not timers.
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      expect(FakeWebSocket.instances).toHaveLength(1)
      const socket = FakeWebSocket.instances[0]!

      // The socket never opens: the deadline, not the socket, decides its fate.
      await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS)
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
      expect(states).toContain('reconnecting')
      client.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rebuilds a connected socket after 90 s without inbound traffic', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('WebSocket', FakeWebSocket)
      const { BridgeClient, IDLE_TIMEOUT_MS, WATCHDOG_INTERVAL_MS } = await import('../src/background/bridge.ts')
      const states: string[] = []
      const client = new BridgeClient(
        { onStateChange: (state) => states.push(state), onFrame: () => {}, onHelloOk: () => {} },
        async () => true,
        () => true,
      )
      client.start('ws://127.0.0.1:3080/ext/bridge', 'token')
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      const socket = FakeWebSocket.instances[0]!
      socket.open()
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      socket.receive(CAPS_FRAME)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.state).toBe('connected')

      // A ping inside the window refreshes the deadline.
      await vi.advanceTimersByTimeAsync(60_000)
      socket.receive({ t: 'ping' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(socket.readyState).toBe(FakeWebSocket.OPEN)

      // Silence past the deadline closes the socket and schedules a reconnect.
      await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS + WATCHDOG_INTERVAL_MS)
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
      expect(states).toContain('reconnecting')
      client.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('records the offscreen keepalive timestamp', async () => {
    mockChrome()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const background = await import('../src/background/index.ts')
    const onMessage = chrome.runtime.onMessage as unknown as {
      emit: (...args: unknown[]) => void
    }
    onMessage.emit({ type: 'SW_KEEPALIVE' }, { id: 'test-extension' }, () => {})
    expect(background.swKeepAliveAt()).toBeGreaterThan(0)
  })
})

describe('offscreen lease lifecycle', () => {
  const CAPS_FRAME = {
    t: 'hello.ok',
    caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
  }

  it('closes the heartbeat document once the panel lease ends', async () => {
    const chromeMock = mockChrome()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(chromeMock.offscreen.createDocument).toHaveBeenCalledOnce() })

    panel.onDisconnect.emit()
    await vi.waitFor(() => { expect(chromeMock.offscreen.closeDocument).toHaveBeenCalledOnce() })
    // Repeated lease events must not close an already-closed document.
    chromeMock.alarms.onAlarm.emit({ name: 'bridge-keepalive', scheduledTime: Date.now() })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chromeMock.offscreen.closeDocument).toHaveBeenCalledOnce()
  })

  it('never creates the document when keepAliveEnabled is false', async () => {
    const chromeMock = mockChrome({
      localGet: async () => ({ dshSettings: { keepAliveEnabled: false } }),
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(chromeMock.alarms.create).toHaveBeenCalledWith('bridge-keepalive', { periodInMinutes: 0.5 }) })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(chromeMock.offscreen.createDocument).not.toHaveBeenCalled()
  })

  it('settles an in-flight tool call when the bridge reports send_failed', async () => {
    // The content script never answers, so the snapshot call stays in flight
    // until the bridge's send_failed notice settles it.
    const chromeMock = mockChrome({ tabSendMessage: () => new Promise(() => {}) })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive(CAPS_FRAME)
    await vi.waitFor(() => { expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'hello' })) })

    // An unanswered snapshot keeps the call pending when the bridge reports
    // that an answer cannot be sent.
    socket.receive({
      t: 'tool.call',
      id: 'call-1',
      name: 'browser_open_tab',
      args: { url: 'https://example.com/' },
      expiresAt: Date.now() + 60_000,
    })
    await new Promise((resolve) => { setTimeout(resolve, 0) })

    socket.receive({
      t: 'error',
      code: 'send_failed',
      id: 'call-1',
      message: 'frame of 20 bytes exceeds the cap',
    })
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual({
        t: 'tool.result',
        id: 'call-1',
        ok: false,
        error: { code: 'send_failed', message: 'frame of 20 bytes exceeds the cap' },
      })
    })
  })

  it('refreshes the idle deadline from inbound frames only', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('WebSocket', FakeWebSocket)
      const { BridgeClient, IDLE_TIMEOUT_MS, WATCHDOG_INTERVAL_MS } = await import('../src/background/bridge.ts')
      const client = new BridgeClient(
        { onStateChange: () => {}, onFrame: () => {}, onHelloOk: () => {} },
        async () => true,
        () => true,
      )
      client.start('ws://127.0.0.1:3080/ext/bridge', 'token')
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      const socket = FakeWebSocket.instances[0]!
      socket.open()
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      socket.receive(CAPS_FRAME)
      for (let i = 0; i < 5; i += 1) await Promise.resolve()

      // Outbound writes do not prove liveness; the socket dies on silence.
      await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 10_000)
      expect(client.send({ t: 'pong' })).toBe(true)
      await vi.advanceTimersByTimeAsync(20_000 + WATCHDOG_INTERVAL_MS)
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
      client.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('offscreen lease does not follow a connected socket', () => {
  it('releases the document when the last panel closes on a live connection', async () => {
    const chromeMock = mockChrome()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const background = await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await vi.waitFor(() => { expect(background.keepAliveWanted()).toBe(true) })
    await vi.waitFor(() => { expect(chromeMock.offscreen.createDocument).toHaveBeenCalledOnce() })

    // Closing the panel keeps the socket (suspendReconnect), but the lease end
    // must still release the heartbeat document.
    panel.onDisconnect.emit()
    expect(socket.readyState).toBe(FakeWebSocket.OPEN)
    expect(background.keepAliveWanted()).toBe(false)
    chromeMock.alarms.onAlarm.emit({ name: 'bridge-keepalive', scheduledTime: Date.now() })
    await vi.waitFor(() => { expect(chromeMock.offscreen.closeDocument).toHaveBeenCalledOnce() })
  })
})

describe('targeted send_failed settlement', () => {
  it('settles only the refused call and leaves the other one running', async () => {
    const chromeMock = mockChrome()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      wsUrl: 'ws://127.0.0.1:3080/ext/bridge',
    }), { status: 200 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    await Promise.resolve()
    socket.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await vi.waitFor(() => { expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'hello' })) })

    // Both calls wait for approval, so both are in flight.
    for (const id of ['call-a', 'call-b']) {
      socket.receive({
        t: 'tool.call',
        id,
        name: 'browser_open_tab',
        args: { url: 'https://example.com/' },
        expiresAt: Date.now() + 60_000,
      })
    }
    await new Promise((resolve) => { setTimeout(resolve, 0) })

    socket.receive({ t: 'error', code: 'send_failed', id: 'call-a', message: 'frame too large' })
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({
        t: 'tool.result',
        id: 'call-a',
        ok: false,
      }))
    })
    // The unrelated call keeps running: it is settled later, by cancellation.
    expect(socket.sent.some((frame) => (frame as { id?: string }).id === 'call-b')).toBe(false)
    socket.receive({ t: 'tool.cancel', id: 'call-b' })
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'tool.result', id: 'call-b', ok: false }))
    })
    expect((socket.sent.find((frame) => (frame as { id?: string }).id === 'call-a') as { error?: { code?: string } }).error?.code)
      .toBe('send_failed')
  })
})

describe('recording survives a disabled keepalive', () => {
  it('creates the encoder document and exports while keepAliveEnabled is false', async () => {
    const chromeMock = mockChrome({
      localGet: async () => ({ dshSettings: { keepAliveEnabled: false } }),
      captureVisibleTab: async () => 'data:image/png;base64,QUJD',
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const background = await import('../src/background/index.ts')

    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    panel.onMessage.emit({ type: 'panel.window', windowId: 1 })
    panel.onMessage.emit({ type: 'recording.start' })

    // The encoder lives in the offscreen document, so a recording needs it
    // even though the worker-warming lease is disabled.
    await vi.waitFor(() => { expect(background.keepAliveWanted()).toBe(true) })
    await vi.waitFor(() => { expect(chromeMock.offscreen.createDocument).toHaveBeenCalledOnce() })

    await vi.waitFor(() => { expect(chromeMock.tabs.captureVisibleTab).toHaveBeenCalled() })
    panel.onMessage.emit({ type: 'recording.export' })
    await vi.waitFor(() => {
      expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: expect.stringContaining('GIF'),
        frames: expect.arrayContaining([expect.objectContaining({ base64: 'QUJD' })]),
      }))
    })
    // Nothing reported a missing receiving end.
    expect(panel.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'recording',
      error: expect.stringContaining('receiving end'),
    }))
  })
})

describe('recording export and discard', () => {
  const BLOB_URL = 'blob:chrome-extension://test/gif-1'
  const REVOKE = { type: 'DSH_OFFSCREEN_GIF_REVOKE', url: BLOB_URL }

  /** Load the background, open one panel in window 1, and start recording. */
  async function startRecordingSession(options: Parameters<typeof mockChrome>[0] = {}) {
    const chromeMock = mockChrome(options)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const background = await import('../src/background/index.ts')
    const panel = panelPort()
    chromeMock.onConnect.emit(panel.port)
    panel.onMessage.emit({ type: 'panel.window', windowId: 1 })
    panel.onMessage.emit({ type: 'recording.start' })
    return { background, chromeMock, panel }
  }

  function recordingMessages(panel: ReturnType<typeof panelPort>): Array<{
    status: { active: boolean; frames: number; exporting?: boolean; filename?: string; clearedAt?: number; download?: string }
    error?: string
  }> {
    return panel.postMessage.mock.calls
      .map(([message]) => message as { type?: string })
      .filter((message) => message.type === 'recording') as never
  }

  function lastRecording(panel: ReturnType<typeof panelPort>) {
    return recordingMessages(panel).at(-1)
  }

  function sweptCount(panel: ReturnType<typeof panelPort>): number | undefined {
    const diagnostics = panel.postMessage.mock.calls
      .map(([message]) => message as { type?: string; counts?: Record<string, number> })
      .filter((message) => message.type === 'diagnostics')
    return diagnostics.at(-1)?.counts?.['artifact.swept']
  }

  async function waitForFrames(panel: ReturnType<typeof panelPort>, frames: number): Promise<void> {
    await vi.waitFor(() => { expect(lastRecording(panel)?.status.frames).toBeGreaterThanOrEqual(frames) })
  }

  it('downloads the offscreen blob URL from the service worker and revokes it when the download completes', async () => {
    const { background, chromeMock, panel } = await startRecordingSession()
    await waitForFrames(panel, 1)

    panel.onMessage.emit({ type: 'recording.export' })
    await vi.waitFor(() => {
      expect(chromeMock.downloads.download).toHaveBeenCalledWith({
        url: BLOB_URL,
        filename: 'recording.gif',
        saveAs: false,
      })
    })
    await vi.waitFor(() => {
      expect(lastRecording(panel)?.status).toMatchObject({
        active: false, frames: 0, filename: 'recording.gif', download: 'pending',
      })
    })
    expect(lastRecording(panel)?.error).toBeUndefined()
    // The blob lives in the offscreen document until the download settles.
    expect(chromeMock.runtime.sendMessage).not.toHaveBeenCalledWith(REVOKE)
    expect(background.keepAliveWanted()).toBe(true)

    chromeMock.downloads.onChanged.emit({ id: 99, state: { current: 'complete' } })
    expect(chromeMock.runtime.sendMessage).not.toHaveBeenCalledWith(REVOKE)
    chromeMock.downloads.onChanged.emit({ id: 7, state: { current: 'in_progress' } })
    expect(chromeMock.runtime.sendMessage).not.toHaveBeenCalledWith(REVOKE)

    chromeMock.downloads.onChanged.emit({ id: 7, state: { current: 'complete' } })
    await vi.waitFor(() => { expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(REVOKE) })
    await vi.waitFor(() => { expect(sweptCount(panel)).toBe(1) })
    expect(lastRecording(panel)?.status.download).toBe('complete')

    // A repeated end state releases nothing twice.
    chromeMock.downloads.onChanged.emit({ id: 7, state: { current: 'complete' } })
    await Promise.resolve()
    expect(vi.mocked(chromeMock.runtime.sendMessage).mock.calls.filter(([message]) => (
      (message as { type?: unknown }).type === REVOKE.type
    ))).toHaveLength(1)
  })

  it('revokes the blob URL when the download is interrupted', async () => {
    const { chromeMock, panel } = await startRecordingSession()
    await waitForFrames(panel, 1)
    panel.onMessage.emit({ type: 'recording.export' })
    await vi.waitFor(() => { expect(chromeMock.downloads.download).toHaveBeenCalledOnce() })
    await vi.waitFor(() => { expect(lastRecording(panel)?.status.filename).toBe('recording.gif') })

    chromeMock.downloads.onChanged.emit({ id: 7, state: { current: 'interrupted' } })

    await vi.waitFor(() => { expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(REVOKE) })
    await vi.waitFor(() => { expect(sweptCount(panel)).toBe(1) })
    // A cancelled save dialog arrives as an interruption: the panel must not claim a file.
    expect(lastRecording(panel)?.status.download).toBe('failed')
  })

  it('revokes the blob URL after the grace period when the download never reports an end state', async () => {
    vi.useFakeTimers()
    try {
      // With the worker-warming lease off, only the recording holds the document.
      const { background, chromeMock, panel } = await startRecordingSession({
        localGet: async () => ({ dshSettings: { keepAliveEnabled: false } }),
      })
      await waitForFrames(panel, 1)
      panel.onMessage.emit({ type: 'recording.export' })
      await vi.waitFor(() => { expect(lastRecording(panel)?.status.filename).toBe('recording.gif') })

      // Polling above already moved the fake clock a little, hence the margin.
      await vi.advanceTimersByTimeAsync(background.RECORDING_BLOB_GRACE_MS - 5_000)
      expect(chromeMock.runtime.sendMessage).not.toHaveBeenCalledWith(REVOKE)
      expect(background.keepAliveWanted()).toBe(true)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(REVOKE)
      expect(sweptCount(panel)).toBe(1)
      expect(background.keepAliveWanted()).toBe(false)
      await vi.waitFor(() => { expect(chromeMock.offscreen.closeDocument).toHaveBeenCalled() })
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows each frame until the next capture and holds the last one for a capture interval', async () => {
    vi.useFakeTimers()
    try {
      const { background, chromeMock, panel } = await startRecordingSession()
      await waitForFrames(panel, 1)
      await vi.advanceTimersByTimeAsync(background.RECORDING_CAPTURE_INTERVAL_MS)
      await waitForFrames(panel, 2)

      panel.onMessage.emit({ type: 'recording.export' })
      await vi.waitFor(() => { expect(chromeMock.downloads.download).toHaveBeenCalledOnce() })

      const request = vi.mocked(chromeMock.runtime.sendMessage).mock.calls
        .map(([message]) => message as { type?: string; frames?: Array<{ delayMs: number }> })
        .find((message) => message.type === 'DSH_OFFSCREEN_GIF')
      const delays = request?.frames?.map((frame) => frame.delayMs) ?? []
      expect(delays.length).toBeGreaterThanOrEqual(2)
      expect(delays[0]).toBeGreaterThan(0)
      expect(delays.at(-1)).toBe(background.RECORDING_CAPTURE_INTERVAL_MS)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the export failure visible across capture ticks and releases the blob of a download that cannot start', async () => {
    vi.useFakeTimers()
    try {
      const { background, chromeMock, panel } = await startRecordingSession({
        download: async () => { throw new Error('Download blocked by policy') },
      })
      await waitForFrames(panel, 1)

      panel.onMessage.emit({ type: 'recording.export' })
      await vi.waitFor(() => { expect(lastRecording(panel)?.error).toBe('Download blocked by policy') })
      expect(lastRecording(panel)?.status).toMatchObject({ active: true })
      expect(lastRecording(panel)?.status.exporting).toBeUndefined()
      expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(REVOKE)

      // Capture resumes; every later state push still carries the failure.
      const before = recordingMessages(panel).length
      const framesBefore = lastRecording(panel)!.status.frames
      await vi.advanceTimersByTimeAsync(background.RECORDING_CAPTURE_INTERVAL_MS * 2)
      await waitForFrames(panel, framesBefore + 1)
      const later = recordingMessages(panel).slice(before)
      expect(later.length).toBeGreaterThan(0)
      expect(later.every((message) => message.error === 'Download blocked by policy')).toBe(true)

      // A panel that asks for the state again sees the failure too.
      panel.onMessage.emit({ type: 'request-status' })
      expect(lastRecording(panel)?.error).toBe('Download blocked by policy')

      // Discarding ends the recording and the failure with it.
      panel.onMessage.emit({ type: 'recording.clear' })
      expect(lastRecording(panel)?.status).toMatchObject({ active: false, frames: 0 })
      expect(lastRecording(panel)?.error).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears a kept failure when the user stops again', async () => {
    let attempts = 0
    const { chromeMock, panel } = await startRecordingSession({
      download: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('Download blocked by policy')
        return 7
      },
    })
    await waitForFrames(panel, 1)
    panel.onMessage.emit({ type: 'recording.export' })
    await vi.waitFor(() => { expect(lastRecording(panel)?.error).toBe('Download blocked by policy') })

    panel.onMessage.emit({ type: 'recording.export' })

    await vi.waitFor(() => { expect(lastRecording(panel)?.status.filename).toBe('recording.gif') })
    expect(lastRecording(panel)?.error).toBeUndefined()
    expect(chromeMock.downloads.download).toHaveBeenCalledTimes(2)
  })

  it('reports an encoder failure and keeps the frames for a retry', async () => {
    const { chromeMock, panel } = await startRecordingSession({
      runtimeSendMessage: async (message) => (
        (message as { type?: unknown }).type === 'DSH_OFFSCREEN_GIF'
          ? { ok: false, error: 'The GIF encoder worker stopped' }
          : { ok: true }
      ),
    })
    await waitForFrames(panel, 1)

    panel.onMessage.emit({ type: 'recording.export' })

    await vi.waitFor(() => { expect(lastRecording(panel)?.error).toBe('The GIF encoder worker stopped') })
    expect(lastRecording(panel)?.status.active).toBe(true)
    expect(lastRecording(panel)?.status.frames).toBeGreaterThanOrEqual(1)
    expect(chromeMock.downloads.download).not.toHaveBeenCalled()
  })

  it('discards a recording that captured no frames', async () => {
    const { background, chromeMock, panel } = await startRecordingSession({
      captureVisibleTab: async () => { throw new Error('Cannot capture this page') },
    })
    await vi.waitFor(() => { expect(chromeMock.tabs.captureVisibleTab).toHaveBeenCalled() })
    await vi.waitFor(() => { expect(lastRecording(panel)?.status).toMatchObject({ active: true, frames: 0 }) })

    // Stopping has nothing to export; the reason stays with the recording.
    panel.onMessage.emit({ type: 'recording.export' })
    expect(lastRecording(panel)).toMatchObject({
      status: { active: true, frames: 0 },
      error: 'Nothing has been recorded yet',
    })
    expect(chromeMock.downloads.download).not.toHaveBeenCalled()

    panel.onMessage.emit({ type: 'recording.clear' })

    expect(lastRecording(panel)?.status).toMatchObject({ active: false, frames: 0 })
    expect(lastRecording(panel)?.status.clearedAt).toEqual(expect.any(Number))
    expect(lastRecording(panel)?.error).toBeUndefined()
    panel.onDisconnect.emit()
    expect(background.keepAliveWanted()).toBe(false)
  })

  it('discards while encoding without downloading the finished GIF', async () => {
    let finishEncode!: (reply: unknown) => void
    const { chromeMock, panel } = await startRecordingSession({
      runtimeSendMessage: async (message) => {
        if ((message as { type?: unknown }).type !== 'DSH_OFFSCREEN_GIF') return { ok: true }
        return await new Promise((resolve) => { finishEncode = resolve })
      },
    })
    await waitForFrames(panel, 1)
    panel.onMessage.emit({ type: 'recording.export' })
    await vi.waitFor(() => { expect(lastRecording(panel)?.status.exporting).toBe(true) })
    await vi.waitFor(() => { expect(finishEncode).toBeTypeOf('function') })

    panel.onMessage.emit({ type: 'recording.clear' })
    expect(lastRecording(panel)?.status).toMatchObject({ active: false, frames: 0 })
    finishEncode({ ok: true, url: BLOB_URL, filename: 'recording.gif' })

    await vi.waitFor(() => { expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(REVOKE) })
    expect(chromeMock.downloads.download).not.toHaveBeenCalled()
    expect(lastRecording(panel)?.status.filename).toBeUndefined()
  })

  it('ends the recording when its window closes', async () => {
    const { background, chromeMock, panel } = await startRecordingSession()
    await waitForFrames(panel, 1)
    const windowRemoved = chromeMock.windows.onRemoved as unknown as { emit: (windowId: number) => void }

    windowRemoved.emit(2)
    expect(lastRecording(panel)?.status.active).toBe(true)

    windowRemoved.emit(1)
    expect(lastRecording(panel)?.status).toMatchObject({ active: false, frames: 0 })
    panel.onDisconnect.emit()
    expect(background.keepAliveWanted()).toBe(false)
  })

  it.each([
    ['the offscreen API', { offscreenEnabled: false }],
    ['the downloads permission', { downloadsEnabled: false }],
  ])('refuses to start a recording in a browser without %s', async (_label, options) => {
    const { background, chromeMock, panel } = await startRecordingSession(options)

    expect(lastRecording(panel)).toMatchObject({
      status: { active: false, frames: 0 },
      error: 'This browser cannot export a recording as a GIF',
    })
    await Promise.resolve()
    expect(chromeMock.tabs.captureVisibleTab).not.toHaveBeenCalled()
    panel.onDisconnect.emit()
    expect(background.keepAliveWanted()).toBe(false)
  })
})

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TabAffinityState } from '../src/background/tab-affinity.ts'

const SNAPSHOT_METHOD = 'bridge.injectBrowserSnapshot'

/** Bridge socket that acknowledges every gateway RPC. */
class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  readonly sent: Array<{ t?: string; id?: string; method?: string; payload?: unknown; ok?: boolean }> = []

  constructor(readonly url: string) {
    super()
    FakeWebSocket.instances.push(this)
  }

  send(value: string): void {
    const frame = JSON.parse(value) as { t?: string; id?: string }
    this.sent.push(frame)
    if (frame.t === 'rpc') queueMicrotask(() => { this.receive({ t: 'rpc.result', id: frame.id, ok: true, result: {} }) })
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
    removeListener: vi.fn((listener: (...args: T) => void) => { listeners.delete(listener) }),
    emit: (...args: T) => { for (const listener of listeners) listener(...args) },
  }
}

function browserTab(id: number, url = `https://example.com/${id}`): chrome.tabs.Tab {
  return {
    id,
    index: 0,
    pinned: false,
    highlighted: true,
    active: true,
    incognito: false,
    selected: true,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
    windowId: 1,
    title: `Tab ${id}`,
    url,
  }
}

interface HarnessOptions {
  sharePageContent?: 'auto' | 'ask'
  sessionStorage?: Record<string, unknown>
}

async function startBackground(options: HarnessOptions = {}) {
  const tabs = new Map<number, chrome.tabs.Tab>([[1, browserTab(1)]])
  let activeTabId = 1
  const onConnect = chromeEvent<[chrome.runtime.Port]>()
  const onActivated = chromeEvent<[{ tabId: number; windowId: number }]>()
  const onRemoved = chromeEvent<[number]>()
  const sessionData: Record<string, unknown> = { ...options.sessionStorage }
  const sendMessage = vi.fn(async (tabId: number, message: unknown) => {
    return (message as { action?: string }).action === undefined
      ? undefined
      : { ok: true, result: { text: `snapshot of tab ${tabId}` } }
  })
  vi.stubGlobal('chrome', {
    alarms: { create: vi.fn(), clear: vi.fn(async () => true), onAlarm: chromeEvent<[chrome.alarms.Alarm]>() },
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
    },
    sidePanel: { open: vi.fn(async () => {}), setPanelBehavior: vi.fn(async () => {}) },
    storage: {
      local: {
        get: vi.fn(async () => ({
          dshSettings: {
            bridgeUrl: 'wss://bridge.example/ext/bridge',
            sharePageContent: options.sharePageContent ?? 'auto',
          },
        })),
        set: vi.fn(async () => {}),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(sessionData, items) }),
        remove: vi.fn(async (key: string) => { delete sessionData[key] }),
      },
    },
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const found = tabs.get(tabId)
        if (found === undefined) throw new Error(`No tab with id: ${tabId}`)
        return found
      }),
      query: vi.fn(async () => {
        const active = tabs.get(activeTabId)
        return active === undefined ? [] : [active]
      }),
      sendMessage,
      onActivated,
      onUpdated: chromeEvent<[number, chrome.tabs.TabChangeInfo, chrome.tabs.Tab]>(),
      onReplaced: chromeEvent<[number, number]>(),
      onRemoved,
    },
    scripting: { executeScript: vi.fn(async () => []) },
    webNavigation: {
      getAllFrames: vi.fn(async ({ tabId }: { tabId: number }) => [{
        tabId,
        frameId: 0,
        parentFrameId: -1,
        documentId: `document-${tabId}`,
        url: tabs.get(tabId)?.url ?? '',
      }]),
      onCommitted: chromeEvent<[{ tabId: number; frameId: number }]>(),
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: chromeEvent<[number]>(),
      onRemoved: chromeEvent<[number]>(),
    },
  } as unknown as typeof chrome)
  vi.stubGlobal('WebSocket', FakeWebSocket)
  await import('../src/background/index.ts')

  const onMessage = chromeEvent<[unknown]>()
  const postMessage = vi.fn()
  const port = { name: 'dsh-panel', postMessage, onMessage, onDisconnect: chromeEvent<[]>() } as unknown as chrome.runtime.Port
  onConnect.emit(port)
  onMessage.emit({ type: 'panel.window', windowId: 1 })
  await vi.waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
  const socket = FakeWebSocket.instances[0]!
  socket.open()
  await vi.waitFor(() => { expect(socket.sent).toContainEqual(expect.objectContaining({ t: 'hello' })) })
  socket.receive({ t: 'hello.ok', caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 } })
  await vi.waitFor(() => {
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'tab-affinity' }))
  })

  const posted = <T extends { type?: string }>(type: string): T[] => postMessage.mock.calls
    .map(([message]) => message as T)
    .filter((message) => message.type === type)
  const affinity = (): TabAffinityState => {
    const states = posted<{ type: string; state: TabAffinityState }>('tab-affinity')
    return states[states.length - 1]!.state
  }
  /** The user opens or switches to another tab in the panel's window. */
  const switchTo = async (tabId: number, url?: string): Promise<void> => {
    tabs.set(tabId, browserTab(tabId, url))
    activeTabId = tabId
    onActivated.emit({ tabId, windowId: 1 })
    await vi.waitFor(() => {
      expect(affinity().active).toMatchObject({ tabId, url: tabs.get(tabId)!.url })
    })
  }
  /** The active tab changes before the background hears about it. */
  const activateSilently = (tabId: number): void => {
    tabs.set(tabId, browserTab(tabId))
    activeTabId = tabId
  }
  /** A panel port that has announced no session, as after a port reconnect. */
  const connectFreshPanel = () => {
    const messages = chromeEvent<[unknown]>()
    const post = vi.fn()
    onConnect.emit({ name: 'dsh-panel', postMessage: post, onMessage: messages, onDisconnect: chromeEvent<[]>() } as unknown as chrome.runtime.Port)
    return { onMessage: messages, postMessage: post }
  }
  const closeTab = (tabId: number): void => {
    tabs.delete(tabId)
    onRemoved.emit(tabId)
  }
  const startSession = async (sessionId: string): Promise<void> => {
    onMessage.emit({ type: 'session.active', sessionId, isNew: true })
    await vi.waitFor(() => {
      expect(socket.sent).toContainEqual(expect.objectContaining({
        t: 'rpc',
        method: SNAPSHOT_METHOD,
        payload: expect.objectContaining({ sessionId }),
      }))
    })
  }
  const toolCall = (id: string, sessionId?: string): void => {
    socket.receive({
      t: 'tool.call',
      id,
      name: 'browser_snapshot',
      args: {},
      expiresAt: Date.now() + 10_000,
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  const toolResult = (id: string) => socket.sent.find((frame) => frame.t === 'tool.result' && frame.id === id)
  const result = async (type: string, id: string) => {
    await vi.waitFor(() => {
      expect(posted<{ type: string; id: string }>(type).some((message) => message.id === id)).toBe(true)
    })
    return posted<{ type: string; id: string; ok: boolean; error?: { code: string; message: string } }>(type)
      .find((message) => message.id === id)!
  }
  return { activateSilently, affinity, closeTab, connectFreshPanel, onMessage, posted, result, sendMessage, socket, startSession, switchTo, toolCall, toolResult }
}

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  FakeWebSocket.instances = []
})

describe('manual tab switches', () => {
  it('keeps session and session-less tool calls on the controlled tab', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    await bg.switchTo(3)

    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 3 } })
    bg.sendMessage.mockClear()
    bg.toolCall('with-session', 'session-1')
    bg.toolCall('without-session')

    await vi.waitFor(() => {
      expect(bg.toolResult('with-session')).toMatchObject({ ok: true })
      expect(bg.toolResult('without-session')).toMatchObject({ ok: true })
    })
    const snapshotTabs = bg.sendMessage.mock.calls
      .filter(([, message]) => (message as { action?: string }).action === 'browser_snapshot')
      .map(([tabId]) => tabId)
    expect(snapshotTabs).toEqual([1, 1])
  })

  it('leaves a pending approval and its page read open for the user to answer', async () => {
    const bg = await startBackground({ sharePageContent: 'ask' })
    bg.onMessage.emit({ type: 'session.active', sessionId: 'session-1', isNew: true })
    await vi.waitFor(() => { expect(bg.posted('approval.request')).toHaveLength(1) })
    const request = bg.posted<{ type: string; request: { id: string } }>('approval.request')[0]!.request

    await bg.switchTo(2)

    expect(bg.posted('approval.resolved')).toHaveLength(0)
    bg.onMessage.emit({ type: 'approval.response', id: request.id, decision: 'allow-once' })
    await vi.waitFor(() => {
      expect(bg.socket.sent).toContainEqual(expect.objectContaining({
        method: SNAPSHOT_METHOD,
        payload: { sessionId: 'session-1', snapshot: expect.stringContaining('snapshot of tab 1') },
      }))
    })
  })

  it('reads a record persisted with the retired pin fields', async () => {
    const bg = await startBackground({
      sessionStorage: { dshTabAffinity: { controlledTabId: 1, keptActiveTabId: 2, pinned: true } },
    })

    expect(bg.affinity()).toMatchObject({ status: 'following', controlled: { tabId: 1 } })
    expect(bg.affinity()).not.toHaveProperty('pinned')
    await bg.switchTo(2)
    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 2 } })
  })
})

describe('using the page the user is looking at', () => {
  it('follows a web page and seeds its snapshot into the session', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)

    bg.onMessage.emit({
      type: 'tab-affinity.response',
      id: 'follow-1',
      revision: bg.affinity().revision,
      decision: 'follow',
      sessionId: 'session-1',
    })

    expect(await bg.result('tab-affinity.response.result', 'follow-1')).toMatchObject({ ok: true })
    expect(bg.affinity()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
    expect(bg.socket.sent).toContainEqual(expect.objectContaining({
      method: SNAPSHOT_METHOD,
      payload: { sessionId: 'session-1', snapshot: expect.stringContaining('snapshot of tab 2') },
    }))
  })

  it.each([
    'chrome://settings/',
    'chrome-extension://test/panel.html',
    '',
  ])('refuses a follow decision onto %j and keeps the binding', async (url) => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2, url)

    bg.onMessage.emit({
      type: 'tab-affinity.response',
      id: 'follow-1',
      revision: bg.affinity().revision,
      decision: 'follow',
      sessionId: 'session-1',
    })

    const refused = await bg.result('tab-affinity.response.result', 'follow-1')
    expect(refused).toMatchObject({ ok: false, error: { code: 'not-followable' } })
    expect(refused.error?.message).toMatch(/cannot work on this page/)
    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 2 } })
    bg.toolCall('still-bound', 'session-1')
    await vi.waitFor(() => { expect(bg.toolResult('still-bound')).toMatchObject({ ok: true }) })
  })

  it('refuses a follow decision made on an outdated revision', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    const outdated = bg.affinity().revision
    await bg.switchTo(3)

    bg.onMessage.emit({ type: 'tab-affinity.response', id: 'follow-1', revision: outdated, decision: 'follow', sessionId: 'session-1' })

    expect(await bg.result('tab-affinity.response.result', 'follow-1')).toMatchObject({
      ok: false,
      error: { code: 'stale' },
    })
    expect(bg.affinity()).toMatchObject({ controlled: { tabId: 1 } })
  })

  it('closes the previous page\'s pending approval and never acts on that page', async () => {
    const bg = await startBackground({ sharePageContent: 'ask' })
    bg.onMessage.emit({ type: 'session.active', sessionId: 'session-1', isNew: true })
    await vi.waitFor(() => { expect(bg.posted('approval.request')).toHaveLength(1) })
    bg.toolCall('old-page-call', 'session-1')
    await vi.waitFor(() => { expect(bg.posted('approval.request')).toHaveLength(2) })
    const pending = bg.posted<{ type: string; request: { id: string } }>('approval.request').map((message) => message.request.id)
    await bg.switchTo(2)

    bg.onMessage.emit({
      type: 'tab-affinity.response',
      id: 'follow-1',
      revision: bg.affinity().revision,
      decision: 'follow',
      sessionId: 'session-1',
    })

    await vi.waitFor(() => {
      const resolved = bg.posted<{ type: string; id: string }>('approval.resolved').map((message) => message.id)
      expect(resolved).toEqual(expect.arrayContaining(pending))
      expect(bg.toolResult('old-page-call')).toMatchObject({ ok: false })
    })
    expect(bg.affinity()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
    const actedOnOldPage = bg.sendMessage.mock.calls
      .filter(([tabId, message]) => tabId === 1 && (message as { action?: string }).action !== undefined)
    expect(actedOnOldPage).toEqual([])
  })

  it('ignores the retired keep decisions', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    const before = bg.affinity()

    for (const decision of ['keep', 'keep-always', 'ask-again']) {
      bg.onMessage.emit({ type: 'tab-affinity.response', id: decision, revision: before.revision, decision })
    }
    // Port messages settle in order, so this answer follows any accepted decision above.
    bg.onMessage.emit({ type: 'tab-affinity.response', id: 'sentinel', revision: before.revision - 1, decision: 'follow', sessionId: 'session-1' })
    expect(await bg.result('tab-affinity.response.result', 'sentinel')).toMatchObject({ ok: false, error: { code: 'stale' } })

    expect(bg.posted<{ type: string; id: string }>('tab-affinity.response.result').map((message) => message.id)).toEqual(['sentinel'])
    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 2 } })
  })
})

describe('binding the active page on send', () => {
  it('refuses to rebind onto a browser-internal page', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2, 'chrome://newtab/')

    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'rebind-1', tabId: 2, sessionId: 'session-1' })

    expect(await bg.result('tab-affinity.rebind.result', 'rebind-1')).toMatchObject({
      ok: false,
      error: { code: 'not-followable' },
    })
    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 } })
  })

  it('delivers the newly bound page to the Host before the prompt', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)

    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'rebind-1', tabId: 2, sessionId: 'session-1' })
    expect(await bg.result('tab-affinity.rebind.result', 'rebind-1')).toMatchObject({ ok: true })
    bg.onMessage.emit({ type: 'rpc', id: 'prompt-1', method: 'session.prompt', payload: { sessionId: 'session-1' } })

    expect(await bg.result('rpc.result', 'prompt-1')).toMatchObject({ ok: true })
    const methods = bg.socket.sent.filter((frame) => frame.t === 'rpc')
    const snapshot = methods.findIndex((frame) => frame.method === SNAPSHOT_METHOD
      && (frame.payload as { snapshot: string }).snapshot.includes('snapshot of tab 2'))
    const prompt = methods.findIndex((frame) => frame.method === 'session.prompt')
    expect(snapshot).toBeGreaterThanOrEqual(0)
    expect(prompt).toBeGreaterThan(snapshot)
    expect(bg.affinity()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
  })

  it('refuses as stale when the active tab is no longer the one the panel named', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    bg.activateSilently(3)

    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'rebind-1', tabId: 2, sessionId: 'session-1' })

    expect(await bg.result('tab-affinity.rebind.result', 'rebind-1')).toMatchObject({
      ok: false,
      error: { code: 'stale' },
    })
    expect(bg.affinity()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 3 } })
  })

  it('ignores a rebind that names no tab', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)

    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'unnamed', sessionId: 'session-1' })
    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'sentinel', tabId: 9, sessionId: 'session-1' })

    expect(await bg.result('tab-affinity.rebind.result', 'sentinel')).toMatchObject({ ok: false, error: { code: 'stale' } })
    expect(bg.posted<{ type: string; id: string }>('tab-affinity.rebind.result').map((message) => message.id)).toEqual(['sentinel'])
    expect(bg.affinity()).toMatchObject({ controlled: { tabId: 1 } })
  })

  it('rebinds the named session from a port that announced no session', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    const fresh = bg.connectFreshPanel()

    fresh.onMessage.emit({ type: 'tab-affinity.rebind', id: 'rebind-1', tabId: 2, sessionId: 'session-1' })

    await vi.waitFor(() => {
      expect(fresh.postMessage).toHaveBeenCalledWith({ type: 'tab-affinity.rebind.result', id: 'rebind-1', ok: true })
    })
    bg.sendMessage.mockClear()
    bg.toolCall('after-rebind', 'session-1')
    await vi.waitFor(() => { expect(bg.toolResult('after-rebind')).toMatchObject({ ok: true }) })
    const snapshotTabs = bg.sendMessage.mock.calls
      .filter(([, message]) => (message as { action?: string }).action === 'browser_snapshot')
      .map(([tabId]) => tabId)
    expect(snapshotTabs).toEqual([2])
  })

  it('binds the active page after the controlled tab was closed', async () => {
    const bg = await startBackground()
    await bg.startSession('session-1')
    await bg.switchTo(2)
    bg.closeTab(1)
    await vi.waitFor(() => { expect(bg.affinity()).toMatchObject({ status: 'lost', controlled: null }) })

    bg.onMessage.emit({ type: 'tab-affinity.rebind', id: 'rebind-1', tabId: 2, sessionId: 'session-1' })

    expect(await bg.result('tab-affinity.rebind.result', 'rebind-1')).toMatchObject({ ok: true })
    expect(bg.affinity()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
  })
})

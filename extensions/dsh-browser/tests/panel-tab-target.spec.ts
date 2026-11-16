// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { BridgeState } from '../src/background/bridge.ts'
import type { AffinityTab, TabAffinityState, TabAffinityStatus } from '../src/background/tab-affinity.ts'
import type { PanelApi } from '../src/panel/api.ts'
import { PANEL_COPY } from '../src/panel/strings.ts'
import { resolveTabTarget } from '../src/panel/tab-target.ts'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/panel/api.ts')>(),
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'

const copy = PANEL_COPY.en.tabTarget

const WORK: AffinityTab = { tabId: 1, windowId: 1, title: 'Work page', url: 'https://work.example/' }
const NEWS: AffinityTab = { tabId: 2, windowId: 1, title: 'News page', url: 'https://news.example/' }
const SETTINGS: AffinityTab = { tabId: 3, windowId: 1, title: 'Settings', url: 'chrome://settings/' }

let revision = 0
function affinityState(
  status: TabAffinityStatus,
  controlled: AffinityTab | null,
  active: AffinityTab | null,
): TabAffinityState {
  revision += 1
  return { revision, status, controlled, active }
}

describe('next prompt target', () => {
  it('shows nothing before the first state or binding', () => {
    expect(resolveTabTarget(null, false)).toMatchObject({ tab: null, rebind: false, blocked: false })
    expect(resolveTabTarget(affinityState('unbound', null, SETTINGS), false))
      .toMatchObject({ tab: null, rebind: false, blocked: false })
    expect(resolveTabTarget(affinityState('unbound', null, NEWS), false))
      .toMatchObject({ tab: NEWS, onActiveTab: true, rebind: false })
  })

  it('stays on the controlled page while the user is looking at it', () => {
    expect(resolveTabTarget(affinityState('following', WORK, WORK), false))
      .toEqual({ tab: WORK, onActiveTab: true, toggleable: false, rebind: false, blocked: false })
  })

  it('defaults to a followable active page and lets the user keep the controlled one', () => {
    const state = affinityState('background', WORK, NEWS)
    expect(resolveTabTarget(state, false))
      .toEqual({ tab: NEWS, onActiveTab: true, toggleable: true, rebind: true, blocked: false })
    expect(resolveTabTarget(state, true))
      .toEqual({ tab: WORK, onActiveTab: false, toggleable: true, rebind: false, blocked: false })
  })

  it('never offers a page that cannot be followed', () => {
    expect(resolveTabTarget(affinityState('background', WORK, SETTINGS), false))
      .toEqual({ tab: WORK, onActiveTab: false, toggleable: false, rebind: false, blocked: false })
    expect(resolveTabTarget(affinityState('background', WORK, null), false))
      .toMatchObject({ tab: WORK, toggleable: false, rebind: false })
  })

  it('binds the active page after the controlled one closed, or blocks sending', () => {
    expect(resolveTabTarget(affinityState('lost', null, NEWS), false))
      .toEqual({ tab: NEWS, onActiveTab: true, toggleable: false, rebind: true, blocked: false })
    expect(resolveTabTarget(affinityState('lost', null, SETTINGS), false))
      .toEqual({ tab: null, onActiveTab: false, toggleable: false, rebind: false, blocked: true })
    expect(resolveTabTarget(affinityState('lost', null, null), false)).toMatchObject({ blocked: true })
  })
})

describe('panel tab following', () => {
  let root: Root
  let onStatus: ((state: BridgeState, caps: null) => void) | undefined
  let onResumeHint: ((sessionId: string | null) => void) | undefined
  let onTabAffinity: ((state: TabAffinityState) => void) | undefined
  let rpc: Mock<(method: string, payload?: unknown) => Promise<unknown>>
  let executeResult: unknown

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({ dshSettings: { autoResumeSession: false } })) } },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
    })
    executeResult = { execution: { commandId: 'cmd-1', name: 'goal', result: { kind: 'success' } } }
    rpc = vi.fn(async (method: string) => {
      if (method === 'session.create') return { sessionId: 'session-current' }
      if (method === 'session.history') return { events: [] }
      if (method === 'session.models') return { models: [] }
      if (method === 'session.prompt') return {}
      if (method === 'speech.catalog') return { providers: [] }
      if (method === 'commands.list') return { commands: [{ name: 'goal', description: 'Set the goal' }] }
      if (method === 'commands.execute') return executeResult
      throw new Error(`unexpected RPC: ${method}`)
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(method: string, payload?: unknown): Promise<T> => await rpc(method, payload) as T,
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn((callback) => { onStatus = callback; return unsubscribe }),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn((callback) => { onTabAffinity = callback; return unsubscribe }),
      onSelection: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn((callback) => { onResumeHint = callback; return unsubscribe }),
      respondToApproval: vi.fn(async () => {}),
      followActiveTab: vi.fn(async () => {}),
      rebindTabAffinity: vi.fn(async () => {}),
      clearSelection: vi.fn(async () => {}),
      focusTab: vi.fn(async () => {}),
      registerWindow: vi.fn(async () => {}),
      setActiveSession: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      requestStatus: vi.fn(async () => {}),
      onRecording: vi.fn(() => unsubscribe),
      onDiagnostics: vi.fn(() => unsubscribe),
      onLiveView: vi.fn(() => unsubscribe),
      onLiveFrame: vi.fn(() => unsubscribe),
      setLiveView: vi.fn(async () => {}),
      startRecording: vi.fn(async () => {}),
      exportRecording: vi.fn(async () => {}),
      clearRecording: vi.fn(async () => {}),
    }
    root = createRoot(document.querySelector('#root')!)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function startPanel(): Promise<void> {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('connected', null)
      onResumeHint?.(null)
    })
    await vi.waitFor(() => { expect(rpc).toHaveBeenCalledWith('session.create', { agentPreset: 'ptc' }) })
    await vi.waitFor(() => { expect(composer().disabled).toBe(false) })
  }

  async function affinity(
    status: TabAffinityStatus,
    controlled: AffinityTab | null,
    active: AffinityTab | null,
  ): Promise<TabAffinityState> {
    const state = affinityState(status, controlled, active)
    await act(async () => { onTabAffinity?.(state) })
    return state
  }

  async function type(value: string): Promise<void> {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(composer(), value)
      composer().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function submit(value: string): Promise<void> {
    await type(value)
    await act(async () => {
      composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
  }

  /** Start a turn on the controlled page and leave it running. */
  async function startTurn(): Promise<void> {
    await affinity('following', WORK, WORK)
    await submit('start working')
    await vi.waitFor(() => { expect(rpc).toHaveBeenCalledWith('session.prompt', expect.anything()) })
    await vi.waitFor(() => { expect(document.querySelector('.stop-button')).not.toBeNull() })
    rpc.mockClear()
  }

  async function click(element: Element | null | undefined): Promise<void> {
    expect(element).toBeTruthy()
    await act(async () => { (element as HTMLElement).click() })
  }

  const composer = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>('.composer textarea')!
  const line = (): HTMLElement | null => document.querySelector<HTMLElement>('.tab-affinity-line')
  const lineButton = (label: string): HTMLButtonElement | undefined =>
    [...(line()?.querySelectorAll('button') ?? [])].find((button) => button.textContent === label)
  const chip = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('.composer-target')
  const prompts = (): unknown[] => rpc.mock.calls.filter(([method]) => method === 'session.prompt')

  describe('while a turn runs', () => {
    it('names the working page in one line with switch and use-this-page actions', async () => {
      await startPanel()
      await startTurn()
      expect(line()).toBeNull()
      expect(chip()).toBeNull()

      const state = await affinity('background', WORK, NEWS)

      expect(line()?.querySelector('.tab-affinity-text')?.textContent).toBe(copy.workingIn('Work page'))
      expect(line()?.querySelector('.tab-affinity-text')?.getAttribute('title')).toBe(copy.workingIn('Work page'))
      expect([...line()!.querySelectorAll('button')].map((button) => button.textContent))
        .toEqual([copy.switchToIt, copy.useThisPage])
      expect(lineButton(copy.switchToIt)?.title).toBe(copy.switchToItTitle)
      expect(document.querySelector('.tab-affinity')).toBeNull()

      await click(lineButton(copy.switchToIt))
      expect(panelApi.focusTab).toHaveBeenCalledWith(WORK.tabId)

      await click(lineButton(copy.useThisPage))
      expect(panelApi.followActiveTab).toHaveBeenCalledWith(state.revision, 'session-current')
    })

    it('does not offer a page that cannot be followed', async () => {
      await startPanel()
      await startTurn()
      await affinity('background', WORK, SETTINGS)

      expect([...line()!.querySelectorAll('button')].map((button) => button.textContent)).toEqual([copy.switchToIt])
    })

    it('reports a closed working page and offers the current one', async () => {
      await startPanel()
      await startTurn()

      await affinity('lost', null, NEWS)
      expect(line()?.querySelector('.tab-affinity-text')?.textContent).toBe(copy.closed)
      expect([...line()!.querySelectorAll('button')].map((button) => button.textContent)).toEqual([copy.useThisPage])

      await affinity('lost', null, SETTINGS)
      expect(line()?.querySelectorAll('button')).toHaveLength(0)
    })

    it('shows a refused follow as an error', async () => {
      vi.mocked(panelApi.followActiveTab).mockRejectedValueOnce(new Error('cannot work on this page'))
      await startPanel()
      await startTurn()
      await affinity('background', WORK, NEWS)

      await click(lineButton(copy.useThisPage))

      await vi.waitFor(() => {
        expect(document.querySelector('.error')?.textContent).toContain('cannot work on this page')
      })
    })

    it('queues a message without moving the running turn to another page', async () => {
      await startPanel()
      await startTurn()
      await affinity('background', WORK, NEWS)

      await submit('one more thing')

      await vi.waitFor(() => { expect(prompts()).toHaveLength(1) })
      expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
    })
  })

  describe('while idle', () => {
    it('shows no line and names the active page on the chip', async () => {
      await startPanel()
      await affinity('following', WORK, WORK)

      expect(line()).toBeNull()
      expect(chip()?.textContent).toBe(copy.thisPage)
      expect(chip()?.title).toBe(copy.chipTitle('Work page'))
      expect(chip()?.getAttribute('aria-label')).toBe(copy.chipTitle('Work page'))
      expect(chip()?.disabled).toBe(true)
      expect(chip()?.closest('.composer-model')).not.toBeNull()
    })

    it('toggles between this page and the controlled page, resetting on a tab change', async () => {
      await startPanel()
      await affinity('background', WORK, NEWS)
      expect(line()).toBeNull()
      expect(chip()?.textContent).toBe(copy.thisPage)
      expect(chip()?.title).toBe(copy.chipToggleTitle('News page'))

      await click(chip())
      expect(chip()?.textContent).toBe('Work page')
      expect(chip()?.title).toBe(copy.chipToggleTitle('Work page'))
      await click(chip())
      expect(chip()?.textContent).toBe(copy.thisPage)

      await click(chip())
      expect(chip()?.textContent).toBe('Work page')
      await affinity('background', WORK, { ...NEWS, tabId: 9, title: 'Another page' })
      expect(chip()?.textContent).toBe(copy.thisPage)
    })

    it('keeps the controlled page when the active one cannot be followed', async () => {
      await startPanel()
      await affinity('background', WORK, SETTINGS)

      expect(chip()?.textContent).toBe('Work page')
      expect(chip()?.disabled).toBe(true)
      await submit('hello')
      await vi.waitFor(() => { expect(prompts()).toHaveLength(1) })
      expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
    })

    it('binds the active page before sending the prompt', async () => {
      const order: string[] = []
      let lineWhileBinding: HTMLElement | null | undefined
      vi.mocked(panelApi.rebindTabAffinity).mockImplementation(async () => {
        order.push('rebind')
        await act(async () => {})
        lineWhileBinding = line()
        onTabAffinity?.(affinityState('following', NEWS, NEWS))
      })
      rpc.mockImplementation(async (method: string) => {
        if (method === 'session.prompt') order.push('prompt')
        return method === 'session.create' ? { sessionId: 'session-current' } : { events: [], models: [], providers: [], commands: [] }
      })
      await startPanel()
      await affinity('background', WORK, NEWS)

      await submit('summarize this')

      await vi.waitFor(() => { expect(order).toEqual(['rebind', 'prompt']) })
      expect(panelApi.rebindTabAffinity).toHaveBeenCalledExactlyOnceWith(NEWS.tabId, 'session-current')
      expect(lineWhileBinding).toBeNull()
      expect(line()).toBeNull()
    })

    it('sends to the controlled page when the user chose it, then resets the choice', async () => {
      await startPanel()
      await affinity('background', WORK, NEWS)
      await click(chip())

      await submit('continue there')

      await vi.waitFor(() => { expect(prompts()).toHaveLength(1) })
      expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
    })

    it('does not send and restores the draft when binding fails', async () => {
      vi.mocked(panelApi.rebindTabAffinity).mockRejectedValueOnce(new Error('The assistant cannot work on this page'))
      await startPanel()
      await affinity('background', WORK, NEWS)

      await submit('summarize this')

      await vi.waitFor(() => {
        expect(document.querySelector('.error')?.textContent).toContain('The assistant cannot work on this page')
      })
      expect(prompts()).toHaveLength(0)
      expect(composer().value).toBe('summarize this')
      expect(document.querySelector('.stop-button')).toBeNull()
      expect(chip()?.textContent).toBe(copy.thisPage)
    })

    it('runs a slash command without binding a page', async () => {
      await startPanel()
      await affinity('background', WORK, NEWS)
      await submit('/goal')
      await vi.waitFor(() => { expect(composer().value).toBe('/goal ') })

      await act(async () => {
        composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })

      await vi.waitFor(() => {
        expect(rpc).toHaveBeenCalledWith('commands.execute', { sessionId: 'session-current', line: '/goal' })
      })
      expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
      expect(prompts()).toHaveLength(0)
    })

    it('binds the active page automatically after the controlled one closed', async () => {
      await startPanel()
      await affinity('lost', null, NEWS)
      expect(line()).toBeNull()
      expect(chip()?.textContent).toBe(copy.thisPage)

      await submit('carry on here')

      await vi.waitFor(() => { expect(prompts()).toHaveLength(1) })
      expect(panelApi.rebindTabAffinity).toHaveBeenCalledExactlyOnceWith(NEWS.tabId, 'session-current')
    })

    it('refuses to send when the controlled page closed and the current one is unusable', async () => {
      await startPanel()
      await affinity('lost', null, SETTINGS)
      expect(chip()?.textContent).toBe(copy.noPage)
      expect(chip()?.title).toBe(copy.noUsablePage)

      await submit('carry on here')

      await vi.waitFor(() => { expect(document.querySelector('.error')?.textContent).toContain(copy.noUsablePage) })
      expect(prompts()).toHaveLength(0)
      expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
      expect(composer().value).toBe('carry on here')
    })
  })
})

// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeState } from '../src/background/bridge.ts'
import type { RecordingStatus } from '../src/content/recorder.ts'
import type { PanelApi } from '../src/panel/api.ts'
import { PANEL_COPY } from '../src/panel/strings.ts'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', () => ({
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'

const copy = PANEL_COPY.en.app

function status(overrides: Partial<RecordingStatus> = {}): RecordingStatus {
  return { active: true, frames: 3, bytes: 3_072, dropped: 0, expired: 0, ...overrides }
}

describe('panel recording controls', () => {
  let root: Root
  let onStatus: ((state: BridgeState, caps: null) => void) | undefined
  let onRecording: ((status: RecordingStatus, error?: string) => void) | undefined

  beforeEach(async () => {
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({ dshSettings: { autoResumeSession: false } })) } },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: vi.fn(async (method: string) => {
        if (method === 'session.create') return { sessionId: 'session-current' }
        if (method === 'session.history') return { events: [] }
        if (method === 'session.list') return { items: [] }
        throw new Error(`unexpected RPC: ${method}`)
      }) as PanelApi['rpc'],
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn((callback) => { onStatus = callback; return unsubscribe }),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn(() => unsubscribe),
      respondToApproval: vi.fn(async () => {}),
      followActiveTab: vi.fn(async () => {}),
      rebindTabAffinity: vi.fn(async () => {}),
      clearSelection: vi.fn(async () => {}),
      focusTab: vi.fn(),
      registerWindow: vi.fn(async () => {}),
      setActiveSession: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      requestStatus: vi.fn(async () => {}),
      onRecording: vi.fn((callback) => { onRecording = callback; return unsubscribe }),
      onDiagnostics: vi.fn(() => unsubscribe),
      onLiveView: vi.fn(() => unsubscribe),
      onLiveFrame: vi.fn(() => unsubscribe),
      setLiveView: vi.fn(async () => {}),
      startRecording: vi.fn(async () => {}),
      exportRecording: vi.fn(async () => {}),
      clearRecording: vi.fn(async () => {}),
    }
    root = createRoot(document.querySelector('#root')!)
    await act(async () => { root.render(createElement(App)) })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function bridge(state: BridgeState): Promise<void> {
    await act(async () => { onStatus?.(state, null) })
  }

  async function recording(next: RecordingStatus, error?: string): Promise<void> {
    await act(async () => { onRecording?.(next, error) })
  }

  async function click(element: Element | null): Promise<void> {
    expect(element).not.toBeNull()
    await act(async () => { (element as HTMLElement).click() })
  }

  const recordButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('.record-trigger')!
  const strip = (): HTMLElement | null => document.querySelector<HTMLElement>('.recording-strip')
  const discardButton = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('.recording-discard')

  it('starts a recording only while the bridge is connected', async () => {
    await bridge('reconnecting')
    expect(recordButton().disabled).toBe(true)
    expect(strip()).toBeNull()

    await bridge('connected')
    expect(recordButton().disabled).toBe(false)
    expect(recordButton().getAttribute('aria-label')).toBe(copy.record)
    await click(recordButton())
    expect(panelApi.startRecording).toHaveBeenCalledOnce()
  })

  it.each(['reconnecting', 'stopped'] as const)('keeps stop and discard usable for an active recording while the bridge is %s', async (state) => {
    await bridge('connected')
    await recording(status())
    await bridge(state)

    expect(recordButton().disabled).toBe(false)
    expect(recordButton().getAttribute('aria-pressed')).toBe('true')
    expect(recordButton().getAttribute('aria-label')).toBe(copy.recordStop)
    await click(recordButton())
    expect(panelApi.exportRecording).toHaveBeenCalledOnce()
    expect(panelApi.startRecording).not.toHaveBeenCalled()

    await click(discardButton())
    expect(panelApi.clearRecording).toHaveBeenCalledOnce()

    // Once the recording has ended, starting needs the connection again.
    await recording(status({ active: false, frames: 0, bytes: 0, clearedAt: 1 }))
    expect(recordButton().disabled).toBe(true)
  })

  it('offers a labelled discard control while recording, including with zero frames', async () => {
    await bridge('connected')
    await recording(status({ frames: 0, bytes: 0 }))

    const discard = discardButton()
    expect(discard?.textContent).toBe(copy.recordDiscard)
    expect(discard?.getAttribute('aria-label')).toBe(copy.recordDiscardTitle)
    expect(discard?.title).toBe(copy.recordDiscardTitle)
    expect(strip()?.textContent).toContain(copy.recordingFrames(0, 0))

    await click(discard)
    expect(panelApi.clearRecording).toHaveBeenCalledOnce()
    expect(panelApi.exportRecording).not.toHaveBeenCalled()

    await recording(status({ active: false, frames: 0, bytes: 0, clearedAt: 1 }))
    expect(discardButton()).toBeNull()
    expect(strip()?.textContent).toContain(copy.recordingCleared)
  })

  it('keeps discard available while the GIF is being encoded', async () => {
    await bridge('connected')
    await recording(status({ active: false, exporting: true }))

    expect(recordButton().disabled).toBe(true)
    expect(strip()?.textContent).toContain(copy.recordingExporting)
    await click(discardButton())
    expect(panelApi.clearRecording).toHaveBeenCalledOnce()
  })

  it('shows an export failure for as long as the background reports it', async () => {
    await bridge('connected')
    await recording(status(), 'Download blocked by policy')
    expect(strip()?.textContent).toContain(copy.recordingFailed('Download blocked by policy'))

    // A capture tick repeats the kept failure with a new frame count.
    await recording(status({ frames: 4 }), 'Download blocked by policy')
    expect(strip()?.textContent).toContain(copy.recordingFailed('Download blocked by policy'))
    expect(discardButton()).not.toBeNull()

    // Stopping again clears it on the background side.
    await recording(status({ active: false, exporting: true }))
    expect(strip()?.textContent).not.toContain('Download blocked by policy')
  })

  it('lets the user dismiss a refused start', async () => {
    await bridge('connected')
    await recording(status({ active: false, frames: 0, bytes: 0 }), 'This browser cannot export a recording as a GIF')

    expect(strip()?.textContent).toContain(copy.recordingFailed('This browser cannot export a recording as a GIF'))
    expect(discardButton()).toBeNull()
    await click(strip()!.querySelector(`button[aria-label="${copy.dismissError}"]`))

    expect(strip()).toBeNull()
    expect(panelApi.clearRecording).not.toHaveBeenCalled()
  })
})

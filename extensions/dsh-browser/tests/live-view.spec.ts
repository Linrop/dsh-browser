// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIVE_VIEW_CAPTURE_TIMEOUT_MS,
  LIVE_VIEW_MAX_HEIGHT,
  LIVE_VIEW_MAX_WIDTH,
  LIVE_VIEW_POLL_ACTIVE_WINDOW_MS,
  LIVE_VIEW_POLL_FAST_MS,
  LIVE_VIEW_POLL_MIN_GAP_MS,
  LIVE_VIEW_POLL_SLOW_MS,
  LIVE_VIEW_QUALITY,
  LiveViewController,
  type LiveViewDeps,
  type LiveViewFrame,
  type LiveViewState,
} from '../src/background/live-view.ts'

interface Still { data: string; width: number; height: number }

interface PendingStill {
  tabId: number
  resolve(still: Still): void
  reject(error: Error): void
}

const OPTIONS = { quality: LIVE_VIEW_QUALITY, maxWidth: LIVE_VIEW_MAX_WIDTH, maxHeight: LIVE_VIEW_MAX_HEIGHT }
const STILL: Still = { data: 'STILL', width: 640, height: 400 }
const SCREENCAST_FRAME = { data: 'AAA', metadata: { deviceWidth: 10, deviceHeight: 5 } }

/** Build a controller with recording fakes, fake timers, and per-test overrides. */
function harness(overrides: Partial<LiveViewDeps> = {}) {
  const events: string[] = []
  const states: LiveViewState[] = []
  const frames: LiveViewFrame[] = []
  /** Attachment holds per tab, as the two sources take and release them. */
  const holds = new Map<number, number>()
  const hold = (tabId: number, delta: number): void => { holds.set(tabId, (holds.get(tabId) ?? 0) + delta) }
  const env = {
    /** Whether the target is the visible tab of a window that is not minimized. */
    visible: true,
    /** `auto` settles each still at once; `manual` leaves it in `pending`. */
    stills: 'auto' as 'auto' | 'manual' | 'fail',
    pending: [] as PendingStill[],
  }
  const start = vi.fn(async (tabId: number) => {
    events.push('start')
    hold(tabId, 1)
  })
  const stop = vi.fn(async (tabId: number) => {
    events.push('stop')
    hold(tabId, -1)
  })
  const ack = vi.fn(async () => { events.push('ack') })
  const startStills = vi.fn(async (tabId: number) => {
    events.push('stills-start')
    hold(tabId, 1)
  })
  const stopStills = vi.fn((tabId: number) => {
    events.push('stills-stop')
    hold(tabId, -1)
  })
  const captureStill = vi.fn((tabId: number): Promise<Still> => {
    if (env.stills === 'auto') return Promise.resolve(STILL)
    if (env.stills === 'fail') return Promise.reject(new Error('capture failed'))
    return new Promise<Still>((resolve, reject) => { env.pending.push({ tabId, resolve, reject }) })
  })
  const deps: LiveViewDeps = {
    isDebuggerAvailable: () => true,
    isOwnPage: async () => false,
    isTabVisible: async () => env.visible,
    isTabDiscarded: async () => false,
    startScreencast: start,
    stopScreencast: stop,
    ackFrame: ack,
    startStills,
    stopStills,
    captureStill,
    onState: (state) => { states.push(state) },
    onFrame: (frame) => {
      events.push('frame')
      frames.push(frame)
    },
    viewport: () => ({ width: 100, height: 50 }),
    now: () => Date.now(),
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer: (handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
    ...overrides,
  }
  const controller = new LiveViewController(deps)
  /** Turn the live view on for one tab with the given visibility. */
  const watch = async (tabId: number, visible: boolean): Promise<void> => {
    env.visible = visible
    await controller.setWatching(true)
    await controller.setTarget(tabId)
  }
  /** Report a visibility change the way the background does: by repeating the target. */
  const setVisible = async (tabId: number, visible: boolean): Promise<void> => {
    env.visible = visible
    await controller.setTarget(tabId)
  }
  return { controller, states, frames, events, holds, env, start, stop, ack, startStills, stopStills, captureStill, watch, setVisible }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('live view lifecycle', () => {
  it('starts the screencast for the controlled tab and reports streaming', async () => {
    const h = harness()
    await h.controller.setWatching(true)
    expect(h.start).not.toHaveBeenCalled()
    await h.controller.setTarget(7)
    expect(h.start).toHaveBeenCalledWith(7, OPTIONS)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
    expect(h.controller.state()).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
  })

  it('turns off immediately, stops the screencast, and ignores later frames', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleFrame(7, { sessionId: 1, ...SCREENCAST_FRAME })
    expect(h.frames).toHaveLength(1)
    await h.controller.setWatching(false)
    expect(h.stop).toHaveBeenCalledWith(7)
    expect(h.states.at(-1)).toEqual({ status: 'off' })
    h.ack.mockClear()
    h.controller.handleFrame(7, { sessionId: 2, ...SCREENCAST_FRAME })
    expect(h.ack).not.toHaveBeenCalled()
    expect(h.frames).toHaveLength(1)
  })

  it('acknowledges each frame before forwarding it and keeps seq rising', async () => {
    const h = harness()
    await h.watch(7, true)
    h.events.length = 0
    h.controller.handleFrame(7, { sessionId: 11, data: 'AAA', metadata: { deviceWidth: 300, deviceHeight: 200 } })
    h.controller.handleFrame(7, { sessionId: 12, data: 'BBB', metadata: {} })
    expect(h.events).toEqual(['ack', 'frame', 'ack', 'frame'])
    expect(h.ack).toHaveBeenNthCalledWith(1, 7, 11)
    expect(h.frames).toHaveLength(2)
    expect(h.frames[1]!.seq).toBeGreaterThan(h.frames[0]!.seq)
    expect(h.frames[0]).toMatchObject({ width: 300, height: 200 })
    expect(h.frames[1]).toMatchObject({ width: 100, height: 50 })
  })

  it('reports no-debugger without trying either source', async () => {
    for (const visible of [true, false]) {
      const h = harness({ isDebuggerAvailable: () => false })
      await h.watch(7, visible)
      expect(h.start).not.toHaveBeenCalled()
      expect(h.startStills).not.toHaveBeenCalled()
      expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'no-debugger', tabId: 7 })
    }
  })

  it('refuses to show the panel\'s own page, which would show the panel in the panel', async () => {
    for (const visible of [true, false]) {
      const h = harness({ isOwnPage: async () => true })
      await h.watch(7, visible)
      expect(h.start).not.toHaveBeenCalled()
      expect(h.startStills).not.toHaveBeenCalled()
      expect(h.states.at(-1)).toMatchObject({ status: 'unavailable', code: 'own-page', tabId: 7 })
    }
  })

  it('reports a discarded tab without trying either source', async () => {
    for (const visible of [true, false]) {
      const h = harness({ isTabDiscarded: async () => true })
      await h.watch(7, visible)
      expect(h.start).not.toHaveBeenCalled()
      expect(h.startStills).not.toHaveBeenCalled()
      expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'tab-discarded', tabId: 7 })
    }
  })

  it('reports a missing controlled tab without starting', async () => {
    const h = harness()
    await h.controller.setWatching(true)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'no-controlled-tab' })
  })

  it('reports an attach failure with its detail for both sources', async () => {
    const failing = async (): Promise<void> => { throw new Error('DevTools is open') }
    const stream = harness({ startScreencast: failing })
    await stream.watch(7, true)
    expect(stream.states.at(-1)).toMatchObject({ status: 'unavailable', code: 'attach-failed', detail: 'DevTools is open' })
    const poll = harness({ startStills: failing })
    await poll.watch(7, false)
    expect(poll.states.at(-1)).toMatchObject({ status: 'unavailable', code: 'attach-failed', detail: 'DevTools is open' })
    expect(poll.captureStill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports a browser detach instead of keeping the last picture', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleDetach(7)
    expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'debugger-detached', tabId: 7 })
    h.ack.mockClear()
    h.controller.handleFrame(7, { sessionId: 5, data: 'AAA', metadata: {} })
    expect(h.ack).not.toHaveBeenCalled()
    expect(h.frames).toHaveLength(0)
  })

  it('stops the previous tab when the target changes', async () => {
    const h = harness()
    await h.watch(7, true)
    await h.controller.setTarget(8)
    expect(h.stop).toHaveBeenCalledWith(7)
    expect(h.start).toHaveBeenLastCalledWith(8, expect.any(Object))
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'stream', tabId: 8 })
  })
})

describe('live view source selection', () => {
  it('streams a visible tab and never captures stills for it', async () => {
    const h = harness()
    await h.watch(7, true)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS * 3)
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.startStills).not.toHaveBeenCalled()
    expect(h.captureStill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('polls stills for a hidden tab, where a screencast would stay silent', async () => {
    const h = harness()
    await h.watch(7, false)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.startStills).toHaveBeenCalledWith(7)
    expect(h.captureStill).toHaveBeenCalledWith(7, OPTIONS)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.frames).toEqual([{ tabId: 7, seq: 1, width: 640, height: 400, data: 'STILL' }])
  })

  it('switches from the screencast to stills when the tab is hidden, without overlap', async () => {
    const h = harness()
    await h.watch(7, true)
    await h.setVisible(7, false)
    expect(h.events.filter((event) => event !== 'frame')).toEqual(['start', 'stop', 'stills-start'])
    expect(h.holds.get(7)).toBe(1)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    // The picture stays on screen across a source switch on the same tab.
    expect(h.states.some((state) => state.status === 'starting' && h.states.indexOf(state) > 1)).toBe(false)
    // A screencast frame that arrives late is neither acknowledged nor shown.
    h.ack.mockClear()
    const shown = h.frames.length
    h.controller.handleFrame(7, { sessionId: 3, ...SCREENCAST_FRAME })
    expect(h.ack).not.toHaveBeenCalled()
    expect(h.frames).toHaveLength(shown)
  })

  it('switches from stills back to the screencast when the tab becomes visible, without overlap', async () => {
    const h = harness()
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(0)
    await h.setVisible(7, true)
    expect(h.events.filter((event) => event !== 'frame')).toEqual(['stills-start', 'stills-stop', 'start'])
    expect(h.holds.get(7)).toBe(1)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
    expect(vi.getTimerCount()).toBe(0)
    const captures = h.captureStill.mock.calls.length
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS * 3)
    expect(h.captureStill).toHaveBeenCalledTimes(captures)
  })

  it('keeps the running source when visibility is re-read unchanged', async () => {
    const h = harness()
    await h.watch(7, false)
    await h.setVisible(7, false)
    expect(h.startStills).toHaveBeenCalledTimes(1)
    expect(h.stopStills).not.toHaveBeenCalled()
    expect(h.holds.get(7)).toBe(1)
  })

  it('keeps seq rising across both sources', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleFrame(7, { sessionId: 1, ...SCREENCAST_FRAME })
    await h.setVisible(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    await h.setVisible(7, true)
    h.controller.handleFrame(7, { sessionId: 2, ...SCREENCAST_FRAME })
    const seqs = h.frames.map((frame) => frame.seq)
    expect(seqs.length).toBeGreaterThanOrEqual(4)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(h.frames.map((frame) => frame.data)).toEqual(['AAA', 'STILL', 'STILL', 'AAA'])
  })
})

describe('live view stream that Chrome reports hidden', () => {
  it('falls back to stills without overlap and keeps one hold', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleStreamVisibility(7, false)
    await vi.waitFor(() => { expect(h.controller.state()).toEqual({ status: 'streaming', source: 'poll', tabId: 7 }) })
    expect(h.events.filter((event) => event !== 'frame')).toEqual(['start', 'stop', 'stills-start'])
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.startStills).toHaveBeenCalledTimes(1)
    expect(h.captureStill).toHaveBeenCalledWith(7, OPTIONS)
    expect(h.holds.get(7)).toBe(1)
    // The picture stays on screen across the fallback.
    expect(h.states.filter((state) => state.status === 'starting')).toHaveLength(1)
  })

  it('tries the stream again when visibility is re-read, and falls back again if still hidden', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleStreamVisibility(7, false)
    await vi.waitFor(() => { expect(h.controller.state().source).toBe('poll') })
    await h.setVisible(7, true)
    expect(h.events.filter((event) => event !== 'frame')).toEqual(['start', 'stop', 'stills-start', 'stills-stop', 'start'])
    expect(h.controller.state()).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
    expect(vi.getTimerCount()).toBe(0)
    h.controller.handleStreamVisibility(7, false)
    await vi.waitFor(() => { expect(h.controller.state().source).toBe('poll') })
    expect(h.holds.get(7)).toBe(1)
  })

  it('keeps a hidden report that a visibility re-read overtakes', async () => {
    const h = harness()
    await h.watch(7, true)
    h.controller.handleStreamVisibility(7, false)
    // The re-read arrives before the fallback ran; the stream is still the hidden one.
    await h.setVisible(7, true)
    expect(h.controller.state()).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('falls back when the report arrives while the screencast is starting', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness()
    h.start.mockImplementationOnce(async (tabId: number) => {
      await gate
      h.holds.set(tabId, (h.holds.get(tabId) ?? 0) + 1)
    })
    await h.controller.setWatching(true)
    const starting = h.controller.setTarget(7)
    await vi.advanceTimersByTimeAsync(0)
    h.controller.handleStreamVisibility(7, false)
    release()
    await starting
    await vi.waitFor(() => { expect(h.controller.state()).toEqual({ status: 'streaming', source: 'poll', tabId: 7 }) })
    expect(h.stop).toHaveBeenCalledWith(7)
    expect(h.holds.get(7)).toBe(1)
  })

  it('ignores a visible report, a report for another tab, and a report while polling or off', async () => {
    const streamed = harness()
    await streamed.watch(7, true)
    streamed.controller.handleStreamVisibility(7, true)
    streamed.controller.handleStreamVisibility(8, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(streamed.stop).not.toHaveBeenCalled()
    expect(streamed.startStills).not.toHaveBeenCalled()
    expect(streamed.controller.state()).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
    await streamed.controller.setWatching(false)
    streamed.controller.handleStreamVisibility(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(streamed.startStills).not.toHaveBeenCalled()
    expect(streamed.controller.state()).toEqual({ status: 'off' })

    const polled = harness()
    await polled.watch(7, false)
    polled.controller.handleStreamVisibility(7, false)
    await vi.advanceTimersByTimeAsync(0)
    await polled.setVisible(7, true)
    expect(polled.controller.state()).toEqual({ status: 'streaming', source: 'stream', tabId: 7 })
    await polled.controller.setWatching(false)
  })
})

describe('live view polling cadence', () => {
  it('captures about once a second after starting, then every few seconds', async () => {
    const h = harness()
    await h.watch(7, false)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_ACTIVE_WINDOW_MS - LIVE_VIEW_POLL_FAST_MS)
    // One still at the start and one per fast interval through the active window.
    const fast = 1 + LIVE_VIEW_POLL_ACTIVE_WINDOW_MS / LIVE_VIEW_POLL_FAST_MS
    expect(h.captureStill).toHaveBeenCalledTimes(fast)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(fast)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(fast + 1)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(fast + 2)
  })

  it('runs one capture at a time and schedules the next only after it settles', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_CAPTURE_TIMEOUT_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    h.env.pending[0]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    expect(h.frames).toHaveLength(1)
  })

  it('captures at once when a tool call on the polled tab finishes, and restarts the fast cadence', async () => {
    const h = harness()
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_ACTIVE_WINDOW_MS + LIVE_VIEW_POLL_SLOW_MS)
    const quiet = h.captureStill.mock.calls.length
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(quiet)
    h.controller.noteActivity(7)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.captureStill).toHaveBeenCalledTimes(quiet + 1)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(quiet + 2)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(quiet + 3)
  })

  it('coalesces a burst of tool calls into one capture per minimum gap', async () => {
    const h = harness()
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_ACTIVE_WINDOW_MS + LIVE_VIEW_POLL_SLOW_MS + LIVE_VIEW_POLL_FAST_MS)
    const before = h.captureStill.mock.calls.length
    for (let call = 0; call < 5; call += 1) h.controller.noteActivity(7)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.captureStill).toHaveBeenCalledTimes(before + 1)
    for (let call = 0; call < 5; call += 1) h.controller.noteActivity(7)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MIN_GAP_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(before + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(before + 2)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('defers a tool-call capture until the capture in flight settles', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    h.controller.noteActivity(7)
    h.controller.noteActivity(7)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    h.env.pending[0]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
  })

  it('ignores tool calls on another tab and on a streamed tab', async () => {
    const polled = harness()
    await polled.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MIN_GAP_MS)
    polled.controller.noteActivity(8)
    await vi.advanceTimersByTimeAsync(0)
    expect(polled.captureStill).toHaveBeenCalledTimes(1)
    await polled.controller.setWatching(false)
    const streamed = harness()
    await streamed.watch(7, true)
    streamed.controller.noteActivity(7)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(streamed.captureStill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('live view polling failures', () => {
  it('counts a capture that does not settle in time as failed and drops its late picture', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_CAPTURE_TIMEOUT_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    // The browser has not answered the first still, so the next tick sends no second one.
    await vi.advanceTimersByTimeAsync(1 + LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    h.env.pending[0]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.frames).toHaveLength(0)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    h.env.pending[1]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.frames).toHaveLength(1)
  })

  it('reports tab-not-active after a still stays unanswered for three ticks, keeps polling slowly, and recovers', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    // The timeout is the first failure; the next two ticks find the still unanswered.
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_CAPTURE_TIMEOUT_MS + LIVE_VIEW_POLL_FAST_MS * 2 - 1)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'tab-not-active', tabId: 7 })
    expect(h.controller.state()).toEqual({ status: 'unavailable', code: 'tab-not-active', tabId: 7 })
    // Re-reading an unchanged visibility does not claim a picture again.
    await h.setVisible(7, false)
    expect(h.controller.state()).toMatchObject({ status: 'unavailable', code: 'tab-not-active' })
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    // Once the browser answers, the late picture is dropped and the next slow tick captures again.
    h.env.pending[0]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    expect(h.frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    h.env.pending[1]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 7 })
    expect(h.frames).toHaveLength(1)
    expect(h.holds.get(7)).toBe(1)
  })

  it('keeps one still outstanding on a tab that never answers, across tool calls and a restart of polling', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_CAPTURE_TIMEOUT_MS + LIVE_VIEW_POLL_SLOW_MS * 5)
    for (let call = 0; call < 3; call += 1) {
      h.controller.noteActivity(7)
      await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MIN_GAP_MS)
    }
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    expect(h.controller.state()).toEqual({ status: 'unavailable', code: 'tab-not-active', tabId: 7 })
    await h.controller.setWatching(false)
    await h.controller.setWatching(true)
    expect(h.startStills).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_CAPTURE_TIMEOUT_MS + LIVE_VIEW_POLL_SLOW_MS * 3)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    expect(h.controller.state()).toEqual({ status: 'unavailable', code: 'tab-not-active', tabId: 7 })
    h.env.pending[0]!.reject(new Error('detached'))
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    await h.controller.setWatching(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(h.holds.get(7)).toBe(0)
  })

  it('reports tab-not-active after three rejected captures and slows down', async () => {
    const h = harness()
    h.env.stills = 'fail'
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(2)
    expect(h.controller.state().status).toBe('streaming')
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    expect(h.captureStill).toHaveBeenCalledTimes(3)
    expect(h.controller.state()).toEqual({ status: 'unavailable', code: 'tab-not-active', tabId: 7 })
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS - 1)
    expect(h.captureStill).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.captureStill).toHaveBeenCalledTimes(4)
    expect(h.states.filter((state) => state.code === 'tab-not-active')).toHaveLength(1)
  })

  it('does not count failures across a success', async () => {
    const h = harness()
    h.env.stills = 'fail'
    await h.watch(7, false)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    h.env.stills = 'auto'
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS)
    h.env.stills = 'fail'
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_FAST_MS * 2)
    expect(h.captureStill).toHaveBeenCalledTimes(5)
    expect(h.controller.state().status).toBe('streaming')
  })
})

describe('live view stop paths', () => {
  const stops: Record<string, (h: ReturnType<typeof harness>) => Promise<void>> = {
    'the live view is turned off or the last panel closes': (h) => h.controller.setWatching(false),
    'the target changes to a visible tab': async (h) => {
      h.env.visible = true
      await h.controller.setTarget(8)
    },
    'the target is cleared (no controlled tab)': (h) => h.controller.setTarget(undefined),
    'the tab becomes visible': (h) => h.setVisible(7, true),
  }

  for (const [name, stopPolling] of Object.entries(stops)) {
    it(`leaves no timer and no hold on the polled tab when ${name}`, async () => {
      for (const stills of ['auto', 'manual'] as const) {
        const h = harness()
        h.env.stills = stills
        await h.watch(7, false)
        await vi.advanceTimersByTimeAsync(0)
        // `auto` waits on the cadence timer; `manual` waits on the capture timeout.
        expect(vi.getTimerCount()).toBe(1)
        await stopPolling(h)
        expect(vi.getTimerCount()).toBe(0)
        expect(h.stopStills).toHaveBeenCalledTimes(1)
        const frames = h.frames.length
        for (const pending of h.env.pending) pending.resolve(STILL)
        h.controller.noteActivity(7)
        await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS * 2)
        expect(h.frames.filter((frame) => frame.data === 'STILL')).toHaveLength(frames)
        expect(vi.getTimerCount()).toBe(0)
        // A screencast that replaced the poll keeps its own single hold.
        const streaming = h.controller.state().source === 'stream'
        const streamedTab = h.controller.state().tabId
        expect(h.holds.get(7)).toBe(streaming && streamedTab === 7 ? 1 : 0)
        await h.controller.setWatching(false)
        expect([...h.holds.values()].every((count) => count === 0)).toBe(true)
      }
    })
  }

  it('drops the poll without releasing when the browser detached the debugger', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    h.controller.handleDetach(7)
    expect(vi.getTimerCount()).toBe(0)
    // The detach already removed the hold; a second release would be one too many.
    expect(h.stopStills).not.toHaveBeenCalled()
    expect(h.states.at(-1)).toEqual({ status: 'unavailable', code: 'debugger-detached', tabId: 7 })
    h.env.pending[0]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_SLOW_MS)
    expect(h.frames).toHaveLength(0)
    expect(h.captureStill).toHaveBeenCalledTimes(1)
    await h.controller.setWatching(false)
    expect(h.stopStills).not.toHaveBeenCalled()
  })
})

describe('live view races', () => {
  it('drops a still that settles after the target changed', async () => {
    const h = harness()
    h.env.stills = 'manual'
    await h.watch(7, false)
    await h.controller.setTarget(8)
    expect(h.env.pending.map((pending) => pending.tabId)).toEqual([7, 8])
    h.env.pending[0]!.resolve({ ...STILL, data: 'LATE' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.frames).toHaveLength(0)
    h.env.pending[1]!.resolve(STILL)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.frames).toEqual([{ tabId: 8, seq: 1, width: 640, height: 400, data: 'STILL' }])
    expect(h.holds.get(7)).toBe(0)
    expect(h.holds.get(8)).toBe(1)
  })

  it('releases the hold of a poll whose start lost to a newer target', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness()
    h.startStills.mockImplementationOnce(async (tabId: number) => {
      await gate
      h.holds.set(tabId, (h.holds.get(tabId) ?? 0) + 1)
    })
    h.env.visible = false
    await h.controller.setWatching(true)
    const first = h.controller.setTarget(7)
    await vi.advanceTimersByTimeAsync(0)
    const second = h.controller.setTarget(8)
    release()
    await Promise.all([first, second])
    expect(h.holds.get(7)).toBe(0)
    expect(h.holds.get(8)).toBe(1)
    expect(h.captureStill.mock.calls.map(([tabId]) => tabId)).toEqual([8])
    expect(h.states.at(-1)).toEqual({ status: 'streaming', source: 'poll', tabId: 8 })
  })

  it('stops a screencast whose start lost to the toggle being turned off', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness()
    h.start.mockImplementationOnce(async (tabId: number) => {
      await gate
      h.holds.set(tabId, (h.holds.get(tabId) ?? 0) + 1)
    })
    await h.controller.setWatching(true)
    const starting = h.controller.setTarget(7)
    await vi.advanceTimersByTimeAsync(0)
    await h.controller.setWatching(false)
    release()
    await starting
    expect(h.stop).toHaveBeenCalledWith(7)
    expect(h.holds.get(7)).toBe(0)
    expect(h.controller.state()).toEqual({ status: 'off' })
  })
})

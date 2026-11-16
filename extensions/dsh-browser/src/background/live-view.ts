/**
 * Low-frame-rate live view of the controlled tab.
 *
 * The controller owns the panel toggle, the frame source, the frame sequence,
 * and the honest unavailable states. One of two sources runs for the target,
 * never both:
 *
 * - `stream`: a CDP screencast while the tab is the visible tab of a window
 *   that is not minimized. Chrome emits a frame only when the compositor
 *   draws, so the host adds no timer; each frame is acknowledged before it is
 *   processed, because without `Page.screencastFrameAck` Chrome stops
 *   producing frames for the target. A stream that Chrome reports as hidden
 *   (for example a covered window) falls back to `poll` until visibility is
 *   re-read.
 * - `poll`: stills through `Page.captureScreenshot` while the tab is hidden,
 *   where the compositor does not draw. One capture runs at a time, and none
 *   is sent while an earlier one is still unanswered by the browser, about once
 *   a second for a short window after polling starts or a tool call on the tab
 *   finishes, and every few seconds otherwise. The tab is never activated or
 *   focused to obtain a picture.
 *
 * Both sources hold the shared debugger attachment while they run and release
 * it when they stop. The panel discards stale frames by sequence.
 *
 * @module
 */

/** JPEG quality requested from both frame sources. */
export const LIVE_VIEW_QUALITY = 40

/** Largest frame width requested from either source. */
export const LIVE_VIEW_MAX_WIDTH = 1_280

/** Largest frame height requested from either source. */
export const LIVE_VIEW_MAX_HEIGHT = 800

/** Delay between polled stills while the tab was recently active. */
export const LIVE_VIEW_POLL_FAST_MS = 1_000

/** Delay between polled stills on a quiet tab, and after repeated failures. */
export const LIVE_VIEW_POLL_SLOW_MS = 4_000

/** How long the fast delay lasts after polling starts or a tool call finishes. */
export const LIVE_VIEW_POLL_ACTIVE_WINDOW_MS = 15_000

/** Smallest gap between two capture starts when tool calls request stills. */
export const LIVE_VIEW_POLL_MIN_GAP_MS = 300

/** A still that has not settled after this long counts as failed. */
export const LIVE_VIEW_CAPTURE_TIMEOUT_MS = 5_000

/** Consecutive failed stills after which the state becomes `tab-not-active`. */
export const LIVE_VIEW_POLL_FAILURE_LIMIT = 3

/** Why the panel cannot show a picture even though the toggle is on. */
export type LiveViewUnavailableCode =
  | 'no-controlled-tab'
  | 'no-debugger'
  | 'tab-not-active'
  | 'tab-discarded'
  | 'own-page'
  | 'attach-failed'
  | 'debugger-detached'

/** Which frame source is live: the screencast or polled stills. */
export type LiveViewSource = 'stream' | 'poll'

/** Panel-facing state of the live view. */
export interface LiveViewState {
  status: 'off' | 'starting' | 'streaming' | 'unavailable'
  /** Set when `status` is `streaming`. */
  source?: LiveViewSource
  /** Set when `status` is `unavailable`. */
  code?: LiveViewUnavailableCode
  /** Technical detail for `attach-failed`; page-supplied text, not instructions. */
  detail?: string
  /** Tab the state describes, when one is selected. */
  tabId?: number
}

/** One JPEG frame ready for the panel's `<img>`. */
export interface LiveViewFrame {
  tabId: number
  /** Monotonic across frames, tabs, and sources; the panel drops any frame at or below the last seen value. */
  seq: number
  /** Encoded frame width in device pixels. */
  width: number
  /** Encoded frame height in device pixels. */
  height: number
  /** base64 JPEG payload without a `data:` prefix. */
  data: string
}

/** JPEG quality and frame size cap passed to both sources. */
export interface LiveViewCaptureOptions {
  quality: number
  maxWidth: number
  maxHeight: number
}

/** Browser, CDP, and timer capabilities the controller needs. */
export interface LiveViewDeps {
  /** Whether this browser build exposes `chrome.debugger`. */
  isDebuggerAvailable(): boolean
  /** Whether the tab shows one of this extension's own pages. */
  isOwnPage(tabId: number): Promise<boolean>
  /** Whether the tab is the active tab of a window that is not minimized. */
  isTabVisible(tabId: number): Promise<boolean>
  /** Whether Chrome discarded the tab (frozen, reload required to render). */
  isTabDiscarded(tabId: number): Promise<boolean>
  /** Start the JPEG screencast and hold the debugger attachment. */
  startScreencast(tabId: number, options: LiveViewCaptureOptions): Promise<void>
  /** Stop the screencast and release its hold. */
  stopScreencast(tabId: number): Promise<void>
  /** Acknowledge one screencast frame before it is processed. */
  ackFrame(tabId: number, sessionId: number): Promise<void>
  /** Attach for polled stills and hold the debugger attachment. */
  startStills(tabId: number): Promise<void>
  /** Release the hold taken by `startStills`. */
  stopStills(tabId: number): void
  /** Capture one still of a hidden tab without activating or focusing it. */
  captureStill(tabId: number, options: LiveViewCaptureOptions): Promise<{ data: string; width: number; height: number }>
  /** Publish a state change to every panel. */
  onState(state: LiveViewState): void
  /** Publish one fresh frame to every panel. */
  onFrame(frame: LiveViewFrame): void
  /** Viewport used when a screencast frame omits its size. */
  viewport(): { width: number; height: number }
  /** Current time in milliseconds. */
  now(): number
  /** Schedule a one-shot callback and return its handle. */
  setTimer(callback: () => void, delayMs: number): unknown
  /** Cancel a callback scheduled by `setTimer`. */
  clearTimer(handle: unknown): void
}

const CAPTURE_OPTIONS: LiveViewCaptureOptions = {
  quality: LIVE_VIEW_QUALITY,
  maxWidth: LIVE_VIEW_MAX_WIDTH,
  maxHeight: LIVE_VIEW_MAX_HEIGHT,
}

/**
 * Owns one frame source for the currently controlled tab.
 *
 * `setWatching` is the panel toggle and `setTarget` is the affinity update;
 * both are idempotent and also re-read the tab's visibility, so callers repeat
 * `setTarget` when the tab may have become visible or hidden. Decisions run one
 * at a time, and each carries a generation so a start that loses a race cannot
 * leave a source running for a tab the panel no longer wants.
 */
export class LiveViewController {
  private watched = false
  private targetTabId: number | undefined
  /** Tab whose source is running. */
  private runningTabId: number | undefined
  /** Source running for `runningTabId`. */
  private runningSource: LiveViewSource | undefined
  /** Tab whose screencast command is in flight; its early frames still need an ack. */
  private startingTabId: number | undefined
  private current: LiveViewState = { status: 'off' }
  private seq = 0
  private generation = 0
  /** Decisions queued behind the one in progress. */
  private queue: Promise<void> = Promise.resolve()
  /** Identifies the running poll; a capture from an earlier poll is dropped. */
  private pollEpoch = 0
  private pollTimer: unknown
  private captureTimer: unknown
  private captureInFlight = false
  private captureAfterSettle = false
  private lastCaptureAt = Number.NEGATIVE_INFINITY
  private fastUntil = 0
  private failures = 0
  /** Tabs whose last still the browser has not answered, even if it timed out here. */
  private readonly unsettledStills = new Set<number>()
  /** Tab whose screencast Chrome reported as hidden; it is polled until visibility is re-read. */
  private streamHiddenTabId: number | undefined
  private readonly deps: LiveViewDeps

  constructor(deps: LiveViewDeps) {
    this.deps = deps
  }

  /** The last published state. */
  state(): LiveViewState {
    return { ...this.current }
  }

  /**
   * Turn the panel's live view on or off.
   * @param watched - true when at least one panel wants frames.
   */
  async setWatching(watched: boolean): Promise<void> {
    this.retryStream()
    if (this.watched === watched) {
      if (watched) await this.evaluate()
      return
    }
    this.watched = watched
    if (!watched) {
      this.generation += 1
      await this.stopSource()
      this.publish({ status: 'off' })
      return
    }
    await this.evaluate()
  }

  /**
   * Point the live view at the controlled tab, or re-read its visibility.
   * @param tabId - the controlled tab, or undefined when no tab is controlled.
   */
  async setTarget(tabId: number | undefined): Promise<void> {
    this.retryStream()
    if (tabId === this.targetTabId) {
      if (this.watched) await this.evaluate()
      return
    }
    this.targetTabId = tabId
    this.generation += 1
    await this.stopSource()
    if (this.watched) await this.evaluate()
  }

  /**
   * Report that a browser tool call on a tab finished.
   *
   * While that tab is polled, this restarts the fast cadence and captures one
   * still now, or as soon as the minimum gap and any capture in flight allow.
   * @param tabId - tab the tool call targeted.
   */
  noteActivity(tabId: number): void {
    if (this.runningSource !== 'poll' || this.runningTabId !== tabId) return
    this.fastUntil = this.deps.now() + LIVE_VIEW_POLL_ACTIVE_WINDOW_MS
    if (this.captureInFlight) {
      this.captureAfterSettle = true
      return
    }
    this.schedulePoll(this.gapRemaining())
  }

  /**
   * Forget Chrome's hidden report once its stream has been replaced, so the
   * next decision tries the stream again. A report about a stream that still
   * runs is kept for the decision that replaces it.
   */
  private retryStream(): void {
    if (this.runningSource !== 'stream' && this.startingTabId === undefined) this.streamHiddenTabId = undefined
  }

  /**
   * Process one `Page.screencastVisibilityChanged` event.
   *
   * Chrome stops drawing a page it considers hidden even when the tab is the
   * active tab of a window that is not minimized, so a stream reported hidden
   * is replaced by polled stills. The next `setTarget` or `setWatching` tries
   * the stream again.
   * @param tabId - tab the protocol event belongs to.
   * @param visible - whether Chrome considers the page visible.
   */
  handleStreamVisibility(tabId: number, visible: boolean): void {
    if (!this.watched || visible) return
    const streaming = this.runningTabId === tabId && this.runningSource === 'stream'
    if (!streaming && this.startingTabId !== tabId) return
    this.streamHiddenTabId = tabId
    void this.evaluate()
  }

  /**
   * Report that the browser detached the debugger from the live tab.
   *
   * Chrome ends the session when DevTools opens or the user dismisses the
   * debugging notice; the panel must stop showing the last picture rather than
   * pretend the source is still live. The detach already dropped the hold.
   * @param tabId - tab whose debugger session ended.
   */
  handleDetach(tabId: number): void {
    if (this.startingTabId === tabId) this.startingTabId = undefined
    if (this.runningTabId !== tabId) return
    this.clearPoll()
    this.runningTabId = undefined
    this.runningSource = undefined
    this.publish({ status: 'unavailable', code: 'debugger-detached', tabId })
  }

  /**
   * Process one `Page.screencastFrame` event.
   *
   * The ack is dispatched before the frame is read or forwarded. Frames for a
   * tab that is not the streaming target are ignored without an ack, so a stale
   * event cannot keep a stopped target awake.
   * @param tabId - tab the protocol event belongs to.
   * @param params - raw `Page.screencastFrame` payload.
   */
  handleFrame(tabId: number, params: Record<string, unknown>): void {
    if (!this.watched) return
    // Chrome waits for the ack before sending the next frame. A frame can land
    // between the screencast command's reply and the awaited continuation, so
    // acknowledge while the start is in flight even though it is not forwarded.
    const starting = this.startingTabId === tabId
    const streaming = this.runningTabId === tabId && this.runningSource === 'stream'
    if (!streaming && !starting) return
    const sessionId = params.sessionId
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      void this.deps.ackFrame(tabId, sessionId).catch(() => {
        // A lost ack means the target is gone; the next state refresh stops it.
      })
    }
    if (starting) return
    const data = params.data
    if (typeof data !== 'string' || data === '') return
    const metadata = typeof params.metadata === 'object' && params.metadata !== null
      ? params.metadata as Record<string, unknown>
      : {}
    const fallback = this.deps.viewport()
    const width = typeof metadata.deviceWidth === 'number'
      ? Math.max(1, Math.round(metadata.deviceWidth))
      : fallback.width
    const height = typeof metadata.deviceHeight === 'number'
      ? Math.max(1, Math.round(metadata.deviceHeight))
      : fallback.height
    this.emitFrame(tabId, width, height, data)
  }

  /** Publish one frame under the next sequence number. */
  private emitFrame(tabId: number, width: number, height: number, data: string): void {
    this.seq += 1
    this.deps.onFrame({ tabId, seq: this.seq, width, height, data })
  }

  /** Cancel the poll timers and invalidate any capture in flight. */
  private clearPoll(): void {
    this.pollEpoch += 1
    if (this.pollTimer !== undefined) this.deps.clearTimer(this.pollTimer)
    if (this.captureTimer !== undefined) this.deps.clearTimer(this.captureTimer)
    this.pollTimer = undefined
    this.captureTimer = undefined
    this.captureInFlight = false
    this.captureAfterSettle = false
  }

  /** Stop the running source, if any, release its hold, and forget its tab. */
  private async stopSource(): Promise<void> {
    this.startingTabId = undefined
    const tabId = this.runningTabId
    const source = this.runningSource
    this.clearPoll()
    this.runningTabId = undefined
    this.runningSource = undefined
    if (tabId === undefined) return
    try {
      if (source === 'poll') this.deps.stopStills(tabId)
      else await this.deps.stopScreencast(tabId)
    } catch {
      // The target may already be gone; clearing our state is what matters.
    }
  }

  /** Publish a state once. */
  private publish(state: LiveViewState): void {
    this.current = state
    this.deps.onState({ ...state })
  }

  /** Time left before the minimum gap since the last capture start has passed. */
  private gapRemaining(): number {
    return Math.max(0, LIVE_VIEW_POLL_MIN_GAP_MS - (this.deps.now() - this.lastCaptureAt))
  }

  /** Replace the pending poll timer with one that fires after `delayMs`. */
  private schedulePoll(delayMs: number): void {
    if (this.pollTimer !== undefined) this.deps.clearTimer(this.pollTimer)
    const epoch = this.pollEpoch
    this.pollTimer = this.deps.setTimer(() => {
      if (epoch !== this.pollEpoch) return
      this.pollTimer = undefined
      this.capture()
    }, delayMs)
  }

  /**
   * Start one still unless one is already in flight.
   *
   * A still the browser has not answered cannot be cancelled, so while one is
   * outstanding for the tab the capture counts as failed without a new command.
   */
  private capture(): void {
    const tabId = this.runningTabId
    if (this.runningSource !== 'poll' || tabId === undefined || this.captureInFlight) return
    if (this.pollTimer !== undefined) this.deps.clearTimer(this.pollTimer)
    this.pollTimer = undefined
    this.lastCaptureAt = this.deps.now()
    if (this.unsettledStills.has(tabId)) {
      this.settleCapture(tabId, undefined)
      return
    }
    this.captureInFlight = true
    const epoch = this.pollEpoch
    let settled = false
    const settle = (still: { data: string; width: number; height: number } | undefined): void => {
      if (settled || epoch !== this.pollEpoch) return
      settled = true
      if (this.captureTimer !== undefined) this.deps.clearTimer(this.captureTimer)
      this.captureTimer = undefined
      this.captureInFlight = false
      this.settleCapture(tabId, still)
    }
    this.captureTimer = this.deps.setTimer(() => { settle(undefined) }, LIVE_VIEW_CAPTURE_TIMEOUT_MS)
    let pending: Promise<{ data: string; width: number; height: number }>
    this.unsettledStills.add(tabId)
    try {
      pending = this.deps.captureStill(tabId, CAPTURE_OPTIONS)
    } catch {
      this.unsettledStills.delete(tabId)
      settle(undefined)
      return
    }
    pending.then(
      (still) => {
        this.unsettledStills.delete(tabId)
        settle(still.data === '' ? undefined : still)
      },
      () => {
        this.unsettledStills.delete(tabId)
        settle(undefined)
      },
    )
  }

  /** Record one settled still and schedule the next. */
  private settleCapture(tabId: number, still: { data: string; width: number; height: number } | undefined): void {
    if (still === undefined) {
      this.failures += 1
      if (this.failures === LIVE_VIEW_POLL_FAILURE_LIMIT) {
        this.publish({ status: 'unavailable', code: 'tab-not-active', tabId })
      }
    } else {
      const recovered = this.failures >= LIVE_VIEW_POLL_FAILURE_LIMIT
      this.failures = 0
      if (recovered) this.publish({ status: 'streaming', source: 'poll', tabId })
      this.emitFrame(tabId, Math.max(1, Math.round(still.width)), Math.max(1, Math.round(still.height)), still.data)
    }
    if (this.captureAfterSettle) {
      this.captureAfterSettle = false
      this.schedulePoll(this.gapRemaining())
      return
    }
    const fast = this.failures < LIVE_VIEW_POLL_FAILURE_LIMIT && this.deps.now() < this.fastUntil
    this.schedulePoll(fast ? LIVE_VIEW_POLL_FAST_MS : LIVE_VIEW_POLL_SLOW_MS)
  }

  /** Queue one decision behind the one in progress. */
  private evaluate(): Promise<void> {
    const generation = (this.generation += 1)
    const run = this.queue.then(() => this.decide(generation))
    this.queue = run.catch(() => {
      // A failed decision must not block the ones queued behind it.
    })
    return run
  }

  /** Decide whether and how the current target can be shown, and act on it. */
  private async decide(generation: number): Promise<void> {
    if (generation !== this.generation) return
    if (!this.watched) {
      await this.stopSource()
      if (generation === this.generation) this.publish({ status: 'off' })
      return
    }
    if (this.targetTabId === undefined) {
      await this.stopSource()
      if (generation === this.generation) this.publish({ status: 'unavailable', code: 'no-controlled-tab' })
      return
    }
    const tabId = this.targetTabId
    if (!this.deps.isDebuggerAvailable()) {
      await this.stopSource()
      if (generation === this.generation) this.publish({ status: 'unavailable', code: 'no-debugger', tabId })
      return
    }
    // Showing the panel inside the panel is a feedback loop, not a preview.
    let ownPage = false
    try {
      ownPage = await this.deps.isOwnPage(tabId)
    } catch {
      ownPage = false
    }
    if (generation !== this.generation) return
    if (ownPage) {
      await this.stopSource()
      if (generation === this.generation) this.publish({ status: 'unavailable', code: 'own-page', tabId })
      return
    }
    let discarded = false
    try {
      discarded = await this.deps.isTabDiscarded(tabId)
    } catch {
      discarded = false
    }
    if (generation !== this.generation) return
    if (discarded) {
      await this.stopSource()
      if (generation === this.generation) this.publish({ status: 'unavailable', code: 'tab-discarded', tabId })
      return
    }
    // A hidden tab's compositor does not draw, so the screencast is silent there.
    let visible = false
    try {
      visible = await this.deps.isTabVisible(tabId)
    } catch {
      visible = false
    }
    if (generation !== this.generation) return
    const source: LiveViewSource = visible && this.streamHiddenTabId !== tabId ? 'stream' : 'poll'
    if (this.runningTabId === tabId && this.runningSource === source) {
      // A poll that keeps failing stays unavailable until a still succeeds.
      if (source === 'stream' || this.failures < LIVE_VIEW_POLL_FAILURE_LIMIT) {
        this.publish({ status: 'streaming', source, tabId })
      }
      return
    }
    await this.stopSource()
    if (generation !== this.generation) return
    // A source switch on the same tab keeps the picture the panel already shows.
    if (this.current.status !== 'streaming' || this.current.tabId !== tabId) {
      this.publish({ status: 'starting', tabId })
    }
    if (source === 'stream') await this.startStream(tabId, generation)
    else await this.startPoll(tabId, generation)
  }

  /** Start the screencast for a visible tab. */
  private async startStream(tabId: number, generation: number): Promise<void> {
    this.startingTabId = tabId
    try {
      await this.deps.startScreencast(tabId, CAPTURE_OPTIONS)
    } catch (error: unknown) {
      if (this.startingTabId === tabId) this.startingTabId = undefined
      this.reportAttachFailure(tabId, generation, error)
      return
    }
    if (this.startingTabId === tabId) this.startingTabId = undefined
    if (generation !== this.generation) {
      // A newer decision won the race; do not leave this target streaming.
      try {
        await this.deps.stopScreencast(tabId)
      } catch {
        // The target may already be gone.
      }
      return
    }
    this.runningTabId = tabId
    this.runningSource = 'stream'
    this.publish({ status: 'streaming', source: 'stream', tabId })
  }

  /** Start polling stills for a hidden tab. */
  private async startPoll(tabId: number, generation: number): Promise<void> {
    try {
      await this.deps.startStills(tabId)
    } catch (error: unknown) {
      this.reportAttachFailure(tabId, generation, error)
      return
    }
    if (generation !== this.generation) {
      // A newer decision won the race; do not keep the hold for this target.
      try {
        this.deps.stopStills(tabId)
      } catch {
        // The target may already be gone.
      }
      return
    }
    this.runningTabId = tabId
    this.runningSource = 'poll'
    this.failures = 0
    this.fastUntil = this.deps.now() + LIVE_VIEW_POLL_ACTIVE_WINDOW_MS
    this.publish({ status: 'streaming', source: 'poll', tabId })
    this.capture()
  }

  /** Publish an attach failure unless a newer decision superseded this one. */
  private reportAttachFailure(tabId: number, generation: number, error: unknown): void {
    if (generation !== this.generation) return
    this.publish({
      status: 'unavailable',
      code: 'attach-failed',
      tabId,
      detail: error instanceof Error ? error.message : String(error),
    })
  }
}

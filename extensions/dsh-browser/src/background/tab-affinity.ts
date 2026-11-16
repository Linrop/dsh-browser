/**
 * Pure state machine for binding browser tools to one user-visible tab.
 *
 * The controller deliberately separates Chrome event handling from the
 * affinity rules so transitions can be tested without a browser runtime.
 * A manual tab switch never changes the tool target and never blocks it: the
 * tools keep operating the controlled tab (`background`) until the user
 * explicitly follows the page they are looking at or a session is rebound.
 * Only followable pages (see {@link isFollowableUrl}) can be followed.
 *
 * @module
 */

/** Minimal, panel-safe metadata for one Chrome tab. */
export interface AffinityTab {
  tabId: number
  windowId: number
  title: string
  url: string
}

export type TabAffinityStatus = 'unbound' | 'following' | 'background' | 'lost'
/** The one panel decision: use the page the user is looking at. */
export type TabAffinityDecision = 'follow'

/** Narrow an untrusted panel message field to a decision. */
export function isTabAffinityDecision(value: unknown): value is TabAffinityDecision {
  return value === 'follow'
}

/**
 * Whether the assistant may be pointed at a page by the user.
 *
 * Only web and local-file documents qualify; browser-internal pages, extension
 * pages and tabs without a URL cannot be operated and are never offered.
 * @param url - the tab URL as Chrome reports it.
 * @returns true for `http:`, `https:` and `file:` URLs.
 */
export function isFollowableUrl(url: string): boolean {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return false
  }
  return protocol === 'http:' || protocol === 'https:' || protocol === 'file:'
}

/**
 * Outcome of a `follow` decision.
 *
 * `stale` means the panel decided on an older revision, `unavailable` that
 * there is no other active tab to follow, and `not-followable` that the active
 * page cannot be operated.
 */
export type TabFollowOutcome = 'followed' | 'stale' | 'unavailable' | 'not-followable'

/** Serializable state sent from the service worker to every side panel. */
export interface TabAffinityState {
  revision: number
  status: TabAffinityStatus
  controlled: AffinityTab | null
  active: AffinityTab | null
}

export type TabTargetResolution =
  | { kind: 'initial' }
  | { kind: 'target'; tab: AffinityTab }
  | { kind: 'lost' }

/**
 * How a tab entered this connection's ownership set.
 *
 * Every entry is a user-facing decision: the tab a session bound to when the
 * user started working, a tab the model opened, or a tab the user explicitly
 * told the model to follow. Ownership never outlives the connection, and a
 * tab outside the set is refused rather than silently operated.
 */
export type TabOwnershipOrigin = 'bound' | 'opened' | 'followed'

function sameTab(left: AffinityTab | null, right: AffinityTab | null): boolean {
  return left?.tabId === right?.tabId
    && left?.windowId === right?.windowId
    && left?.title === right?.title
    && left?.url === right?.url
}

/** Owns the controlled-tab lifecycle for one extension/bridge connection. */
export class TabAffinityController {
  private controlled: AffinityTab | null = null
  private active: AffinityTab | null = null
  private hasBound = false
  private lost = false
  private revision = 0
  private sessionTabs = new Map<string, AffinityTab>()
  private focusedSessionId: string | null = null
  private readonly ownedTabs = new Map<number, TabOwnershipOrigin>()

  /**
   * Notified when a tab stops belonging to this connection.
   *
   * The owner uses it to release per-tab browser state (a debugger session)
   * that must not outlive ownership even when the tab itself stays open.
   */
  onOwnershipReleased: ((tabId: number) => void) | undefined

  snapshot(): TabAffinityState {
    return {
      revision: this.revision,
      status: this.status(),
      controlled: this.controlled === null ? null : { ...this.controlled },
      active: this.active === null ? null : { ...this.active },
    }
  }

  /** Tabs this connection owns, in insertion order. */
  ownedTabIds(): number[] {
    return [...this.ownedTabs.keys()]
  }

  /** Associate a session with its controlled tab. */
  bindSession(sessionId: string, tab: AffinityTab): void {
    this.sessionTabs.set(sessionId, { ...tab })
    this.claimTab(tab.tabId, 'bound')
  }

  sessionMap(): Record<string, AffinityTab> {
    const result: Record<string, AffinityTab> = {}
    for (const [sid, tab] of this.sessionTabs.entries()) {
      result[sid] = { ...tab }
    }
    return result
  }

  restoreSessionTabs(sessions: Record<string, AffinityTab>): void {
    for (const [sid, tab] of Object.entries(sessions)) {
      this.sessionTabs.set(sid, { ...tab })
      this.claimTab(tab.tabId, 'bound')
    }
  }

  restoreFocusedSession(sessionId: string | null): void {
    this.focusedSessionId = sessionId
  }

  getSessionTab(sessionId: string): AffinityTab | undefined {
    return this.sessionTabs.get(sessionId)
  }

  focusedSession(): string | null {
    return this.focusedSessionId
  }

  /** Focus or select a session to align the visible controlled tab in the panel. */
  focusSession(sessionId: string): boolean {
    const previousFocusedSessionId = this.focusedSessionId
    const previousControlled = this.controlled
    const previousLost = this.lost
    this.focusedSessionId = sessionId
    const tab = this.sessionTabs.get(sessionId)
    this.controlled = tab === undefined ? null : { ...tab }
    this.hasBound = true
    this.lost = tab === undefined
    const changed = previousFocusedSessionId !== sessionId
      || !sameTab(previousControlled, this.controlled)
      || previousLost !== this.lost
    if (changed) this.revision += 1
    return changed
  }

  /** Observe the active tab after a user tab/window focus change. */
  observeActive(tab: AffinityTab): boolean {
    const previousActive = this.active
    const previousControlled = this.controlled
    this.active = { ...tab }
    if (this.controlled?.tabId === tab.tabId) this.controlled = { ...tab }
    return this.bumpIfChanged(previousActive, previousControlled)
  }

  /** Refresh title/URL metadata without interpreting it as a tab switch. */
  observeTab(tab: AffinityTab): boolean {
    const previousActive = this.active
    const previousControlled = this.controlled
    if (this.active?.tabId === tab.tabId) this.active = { ...tab }
    if (this.controlled?.tabId === tab.tabId) this.controlled = { ...tab }
    for (const [sid, sTab] of this.sessionTabs.entries()) {
      if (sTab.tabId === tab.tabId) this.sessionTabs.set(sid, { ...tab })
    }
    return this.bumpIfChanged(previousActive, previousControlled)
  }

  /** Bind the first prompt/direct browser call to the then-active tab. */
  bindInitial(tab: AffinityTab, sessionId?: string): boolean {
    const sid = sessionId?.trim()
    if (sid !== undefined && sid !== '') {
      if (this.sessionTabs.has(sid)) return false
      this.sessionTabs.set(sid, { ...tab })
      this.claimTab(tab.tabId, 'bound')
      if (this.focusedSessionId === null) this.focusedSessionId = sid
      if (this.focusedSessionId === sid) {
        this.active = { ...tab }
        this.controlled = { ...tab }
        this.hasBound = true
        this.lost = false
      }
      this.revision += 1
      return true
    }
    if (this.controlled !== null || this.hasBound || this.lost) return false
    this.active = { ...tab }
    this.controlled = { ...tab }
    this.hasBound = true
    this.revision += 1
    return true
  }

  /** Bind an unmapped session only after an explicit new-session activation. */
  bindNewSession(sessionId: string, tab: AffinityTab): boolean {
    const sid = sessionId.trim()
    if (sid === '') return false
    const previous = this.sessionTabs.get(sid)
    this.sessionTabs.set(sid, { ...tab })
    this.claimTab(tab.tabId, 'bound')
    this.focusedSessionId = sid
    this.active = { ...tab }
    this.controlled = { ...tab }
    this.hasBound = true
    this.lost = false
    if (!sameTab(previous ?? null, tab)) this.revision += 1
    return true
  }

  /** Explicitly rebind to the active tab for the named session. */
  rebindActive(tab: AffinityTab, sessionId?: string): boolean {
    const sid = sessionId?.trim()
    this.active = { ...tab }
    this.controlled = { ...tab }
    this.hasBound = true
    this.lost = false
    this.claimTab(tab.tabId, 'bound')
    if (sid !== undefined && sid !== '') {
      this.sessionTabs.set(sid, { ...tab })
      this.focusedSessionId = sid
    }
    this.revision += 1
    return true
  }

  /** Explicitly control an existing tab without changing the browser's active tab. */
  rebindControlled(tab: AffinityTab, sessionId?: string): boolean {
    const sid = sessionId?.trim()
    this.controlled = { ...tab }
    this.hasBound = true
    this.lost = false
    this.claimTab(tab.tabId, 'bound')
    if (sid !== undefined && sid !== '') {
      this.sessionTabs.set(sid, { ...tab })
      this.focusedSessionId = sid
    }
    this.revision += 1
    return true
  }

  /** Rehydrate a still-live controlled tab after an MV3 worker restart. */
  restoreControlled(tab: AffinityTab): boolean {
    if (this.controlled !== null || this.hasBound || this.lost) return false
    this.controlled = { ...tab }
    this.claimTab(tab.tabId, 'bound')
    this.hasBound = true
    this.revision += 1
    return true
  }

  /** Rehydrate the fail-closed state when the prior controlled tab was lost. */
  restoreLost(): boolean {
    if (this.controlled !== null || this.hasBound || this.lost) return false
    this.hasBound = true
    this.lost = true
    this.revision += 1
    return true
  }

  sessionIdsForTab(tabId: number): string[] {
    const result: string[] = []
    for (const [sid, tab] of this.sessionTabs.entries()) {
      if (tab.tabId === tabId) result.push(sid)
    }
    return result
  }

  /**
   * Record one tab as belonging to this connection.
   *
   * Ownership is deliberately additive and connection-scoped: only the session
   * binding, an opened tab, or an approved follow claims a tab, and no browser
   * tool can widen the set on its own.
   * @param tabId - Chrome tab id to own.
   * @param origin - which user-facing decision claimed it.
   */
  claimTab(tabId: number, origin: TabOwnershipOrigin): void {
    if (!Number.isInteger(tabId) || tabId < 0) return
    this.ownedTabs.set(tabId, origin)
  }

  /**
   * Whether one tab belongs to this connection.
   * @param tabId - Chrome tab id.
   * @returns true when a claim still covers the tab.
   */
  ownsTab(tabId: number): boolean {
    return this.ownedTabs.has(tabId)
  }

  /** Owned tab ids with their claiming decision, for diagnostics and cleanup. */
  ownedTabOrigins(): Array<{ tabId: number; origin: TabOwnershipOrigin }> {
    return [...this.ownedTabs.entries()].map(([tabId, origin]) => ({ tabId, origin }))
  }

  /**
   * Drop every ownership claim.
   *
   * Called when the connection or its session ends; the affinity binding keeps
   * its own lifecycle and is cleared separately.
   */
  clearOwnedTabs(): void {
    for (const tabId of [...this.ownedTabs.keys()]) this.releaseOwnership(tabId)
    this.ownedTabs.clear()
  }

  /** Drop one claim and notify the owner that the tab is no longer ours. */
  private releaseOwnership(tabId: number): boolean {
    if (!this.ownedTabs.delete(tabId)) return false
    try {
      this.onOwnershipReleased?.(tabId)
    } catch {
      // A cleanup callback must not break the affinity state machine.
    }
    return true
  }

  /** Remove stale state when Chrome closes a tracked tab. */
  removeTab(tabId: number): boolean {
    const ownershipRemoved = this.releaseOwnership(tabId)
    let sessionRemoved = false
    for (const [sid, sTab] of this.sessionTabs.entries()) {
      if (sTab.tabId === tabId) {
        this.sessionTabs.delete(sid)
        if (this.focusedSessionId === sid) this.focusedSessionId = null
        sessionRemoved = true
      }
    }
    if (this.controlled?.tabId !== tabId && this.active?.tabId !== tabId) {
      if (sessionRemoved) this.revision += 1
      return sessionRemoved || ownershipRemoved
    }
    const previousActive = this.active
    const previousControlled = this.controlled
    if (this.controlled?.tabId === tabId) {
      this.controlled = null
      this.hasBound = true
      this.lost = true
    }
    if (this.active?.tabId === tabId) this.active = null
    return this.bumpIfChanged(previousActive, previousControlled) || sessionRemoved || ownershipRemoved
  }

  /** Transfer tracked identity when Chrome replaces a tab without a user switch. */
  replaceTab(removedTabId: number, addedTabId: number): boolean {
    if (removedTabId === addedTabId) return false
    const origin = this.ownedTabs.get(removedTabId)
    if (origin !== undefined) {
      this.releaseOwnership(removedTabId)
      this.claimTab(addedTabId, origin)
    }
    let sessionReplaced = false
    for (const [sid, sTab] of this.sessionTabs.entries()) {
      if (sTab.tabId === removedTabId) {
        this.sessionTabs.set(sid, { ...sTab, tabId: addedTabId })
        sessionReplaced = true
      }
    }
    if (this.controlled?.tabId !== removedTabId && this.active?.tabId !== removedTabId) {
      if (sessionReplaced) this.revision += 1
      return sessionReplaced
    }
    const previousActive = this.active
    const previousControlled = this.controlled
    if (this.controlled?.tabId === removedTabId) {
      this.controlled = { ...this.controlled, tabId: addedTabId }
    }
    if (this.active?.tabId === removedTabId) {
      this.active = { ...this.active, tabId: addedTabId }
    }
    return this.bumpIfChanged(previousActive, previousControlled) || sessionReplaced
  }

  /**
   * Move control to the active tab on the user's explicit request.
   *
   * Applies only while the revision still describes what the panel showed and
   * the active page is followable; a refusal changes nothing.
   * @param revision - state revision the panel decided on.
   * @param sessionId - session whose binding follows, when the panel has one.
   * @returns the outcome; only `followed` changed the binding.
   */
  follow(revision: number, sessionId?: string): TabFollowOutcome {
    if (revision !== this.revision) return 'stale'
    const status = this.status()
    if (this.active === null || (status !== 'background' && status !== 'lost')) return 'unavailable'
    if (!isFollowableUrl(this.active.url)) return 'not-followable'
    this.controlled = { ...this.active }
    this.hasBound = true
    this.lost = false
    this.claimTab(this.active.tabId, 'followed')
    if (sessionId !== undefined && sessionId.trim() !== '') {
      this.sessionTabs.set(sessionId, { ...this.active })
    }
    this.revision += 1
    return 'followed'
  }

  /** Resolve whether a tool may run and, if so, which tab owns it. */
  resolveTarget(sessionId?: string): TabTargetResolution {
    if (sessionId !== undefined) {
      const tab = this.sessionTabs.get(sessionId)
      return tab === undefined ? { kind: 'lost' } : { kind: 'target', tab: { ...tab } }
    }
    switch (this.status()) {
      case 'unbound': return { kind: 'initial' }
      case 'lost': return { kind: 'lost' }
      case 'following':
      case 'background':
        return { kind: 'target', tab: { ...this.controlled! } }
    }
  }

  tracks(tabId: number): boolean {
    if (this.controlled?.tabId === tabId || this.active?.tabId === tabId) return true
    for (const tab of this.sessionTabs.values()) {
      if (tab.tabId === tabId) return true
    }
    return false
  }

  /** Final dispatch guard for async calls that began before a tab switch. */
  allowsTarget(tabId: number, sessionId?: string): boolean {
    if (sessionId !== undefined) {
      return this.sessionTabs.get(sessionId)?.tabId === tabId
    }
    const resolution = this.resolveTarget()
    return resolution.kind === 'target' && resolution.tab.tabId === tabId
  }

  private status(): TabAffinityStatus {
    if (this.controlled === null) return this.lost ? 'lost' : 'unbound'
    return this.active?.tabId === this.controlled.tabId ? 'following' : 'background'
  }

  private bumpIfChanged(
    previousActive: AffinityTab | null,
    previousControlled: AffinityTab | null,
  ): boolean {
    const changed = !sameTab(previousActive, this.active)
      || !sameTab(previousControlled, this.controlled)
    if (changed) this.revision += 1
    return changed
  }
}

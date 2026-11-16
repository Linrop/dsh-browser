/**
 * Which page the next idle prompt acts on.
 *
 * The background owns the binding; this pure helper only decides what the
 * composer chip shows and whether sending must first rebind the session to the
 * active tab.
 *
 * @module
 */

import { isFollowableUrl, type AffinityTab, type TabAffinityState } from '../background/tab-affinity.ts'

/** The composer's view of the next prompt's page. */
export interface TabTarget {
  /** Page the next prompt acts on, or null when the panel has none to show. */
  tab: AffinityTab | null
  /** True when `tab` is the page the user is looking at. */
  onActiveTab: boolean
  /** True when the user can switch between the active and the controlled page. */
  toggleable: boolean
  /** True when sending must first bind the session to the active tab. */
  rebind: boolean
  /** True when the controlled page is gone and the active page cannot replace it. */
  blocked: boolean
}

const NO_TARGET: TabTarget = { tab: null, onActiveTab: false, toggleable: false, rebind: false, blocked: false }

/**
 * Resolve the next prompt's page from the affinity state.
 * @param state - latest state from the background, or null before the first one.
 * @param keepControlled - the user chose the controlled page over the active one.
 * @returns the page to show and what sending has to do first.
 */
export function resolveTabTarget(state: TabAffinityState | null, keepControlled: boolean): TabTarget {
  if (state === null) return NO_TARGET
  const { active, controlled } = state
  const followable = active !== null && isFollowableUrl(active.url)
  if (controlled === null) {
    // Before the first binding the background binds on its own.
    if (state.status !== 'lost') return followable ? { ...NO_TARGET, tab: active, onActiveTab: true } : NO_TARGET
    return followable
      ? { ...NO_TARGET, tab: active, onActiveTab: true, rebind: true }
      : { ...NO_TARGET, blocked: true }
  }
  if (active?.tabId === controlled.tabId) return { ...NO_TARGET, tab: controlled, onActiveTab: true }
  if (!followable) return { ...NO_TARGET, tab: controlled }
  return keepControlled
    ? { ...NO_TARGET, tab: controlled, toggleable: true }
    : { ...NO_TARGET, tab: active, onActiveTab: true, toggleable: true, rebind: true }
}

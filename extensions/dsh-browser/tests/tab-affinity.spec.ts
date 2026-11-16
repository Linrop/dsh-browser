// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  TabAffinityController,
  isFollowableUrl,
  isTabAffinityDecision,
  type AffinityTab,
} from '../src/background/tab-affinity.ts'

function tab(tabId: number, title = `Tab ${tabId}`): AffinityTab {
  return { tabId, windowId: 1, title, url: `https://example.com/${tabId}` }
}

describe('TabAffinityController', () => {
  it('binds the first tool target and follows metadata updates in place', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    expect(affinity.resolveTarget()).toEqual({ kind: 'initial' })

    expect(affinity.bindInitial(tab(1))).toBe(true)
    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { tabId: 1 } })

    affinity.observeTab(tab(1, 'Updated title'))
    expect(affinity.resolveTarget()).toMatchObject({ kind: 'target', tab: { tabId: 1, title: 'Updated title' } })
  })

  it('keeps operating the bound tab through any number of manual switches', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))

    affinity.observeActive(tab(2))
    expect(affinity.snapshot()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 2 } })
    expect(affinity.resolveTarget()).toMatchObject({ kind: 'target', tab: { tabId: 1 } })
    expect(affinity.allowsTarget(1)).toBe(true)

    affinity.observeActive(tab(3))
    expect(affinity.snapshot()).toMatchObject({ status: 'background', controlled: { tabId: 1 }, active: { tabId: 3 } })
    expect(affinity.resolveTarget()).toMatchObject({ kind: 'target', tab: { tabId: 1 } })
  })

  it('follows the active tab only on a decision made against the current revision', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1), 'session-1')
    affinity.observeActive(tab(2))
    const shown = affinity.snapshot()

    expect(affinity.follow(shown.revision - 1, 'session-1')).toBe('stale')
    expect(affinity.resolveTarget('session-1')).toMatchObject({ kind: 'target', tab: { tabId: 1 } })

    expect(affinity.follow(shown.revision, 'session-1')).toBe('followed')
    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
    expect(affinity.resolveTarget('session-1')).toMatchObject({ kind: 'target', tab: { tabId: 2 } })
    expect(affinity.ownedTabOrigins()).toContainEqual({ tabId: 2, origin: 'followed' })
  })

  it('has nothing to follow while the controlled tab is the active one', () => {
    const affinity = new TabAffinityController()
    expect(affinity.follow(affinity.snapshot().revision)).toBe('unavailable')
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    expect(affinity.follow(affinity.snapshot().revision)).toBe('unavailable')
    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { tabId: 1 } })
  })

  it.each([
    'chrome://settings/',
    'chrome-extension://abcdefghijklmnop/panel.html',
    'about:blank',
    '',
  ])('refuses to follow the non-followable page %j', (url) => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1), 'session-1')
    affinity.observeActive({ ...tab(2), url })
    const before = affinity.snapshot()

    expect(affinity.follow(before.revision, 'session-1')).toBe('not-followable')
    expect(affinity.snapshot()).toEqual(before)
    expect(affinity.resolveTarget('session-1')).toMatchObject({ kind: 'target', tab: { tabId: 1 } })
    expect(affinity.ownsTab(2)).toBe(false)

    affinity.removeTab(1)
    expect(affinity.follow(affinity.snapshot().revision, 'session-1')).toBe('not-followable')
    expect(affinity.snapshot()).toMatchObject({ status: 'lost', controlled: null })
  })

  it('supports explicit rebindActive when starting new chat', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    affinity.observeActive(tab(2))

    expect(affinity.rebindActive(tab(2))).toBe(true)
    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { tabId: 2 }, active: { tabId: 2 } })
    expect(affinity.resolveTarget()).toMatchObject({ kind: 'target', tab: { tabId: 2 } })
  })

  it('rebinds control to a listed background tab without changing the active tab', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1), 'session-1')

    expect(affinity.rebindControlled(tab(2), 'session-1')).toBe(true)
    expect(affinity.snapshot()).toMatchObject({
      status: 'background',
      controlled: { tabId: 2 },
      active: { tabId: 1 },
    })
    expect(affinity.resolveTarget('session-1')).toMatchObject({ kind: 'target', tab: { tabId: 2 } })

    affinity.observeActive(tab(3))
    expect(affinity.snapshot()).toMatchObject({ status: 'background', controlled: { tabId: 2 } })
  })

  it('does not silently rebind after the controlled tab closes', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    affinity.observeActive(tab(2))

    expect(affinity.removeTab(1)).toBe(true)
    expect(affinity.snapshot()).toMatchObject({ status: 'lost', controlled: null, active: { tabId: 2 } })
    expect(affinity.resolveTarget()).toEqual({ kind: 'lost' })
    expect(affinity.bindInitial(tab(2))).toBe(false)

    const lost = affinity.snapshot()
    expect(affinity.follow(lost.revision)).toBe('followed')
    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { tabId: 2 } })
  })

  it('preserves a following tab when Chrome replaces its identity', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    const before = affinity.snapshot()

    expect(affinity.replaceTab(1, 9)).toBe(true)
    expect(affinity.snapshot()).toMatchObject({
      revision: before.revision + 1,
      status: 'following',
      controlled: { tabId: 9 },
      active: { tabId: 9 },
    })
    expect(affinity.tracks(1)).toBe(false)
    expect(affinity.allowsTarget(9)).toBe(true)

    affinity.observeTab(tab(9, 'Replacement metadata'))
    expect(affinity.snapshot()).toMatchObject({
      controlled: { tabId: 9, title: 'Replacement metadata' },
      active: { tabId: 9, title: 'Replacement metadata' },
    })
  })

  it('preserves background affinity when either tracked tab is replaced', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    affinity.observeActive(tab(2))

    expect(affinity.replaceTab(1, 10)).toBe(true)
    expect(affinity.snapshot()).toMatchObject({
      status: 'background',
      controlled: { tabId: 10 },
      active: { tabId: 2 },
    })

    expect(affinity.replaceTab(2, 20)).toBe(true)
    expect(affinity.snapshot()).toMatchObject({
      status: 'background',
      controlled: { tabId: 10 },
      active: { tabId: 20 },
    })
    expect(affinity.allowsTarget(10)).toBe(true)
    expect(affinity.replaceTab(999, 30)).toBe(false)
  })

  it('is following again once the user returns to the controlled tab', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    affinity.bindInitial(tab(1))
    affinity.observeActive(tab(2))
    affinity.observeActive(tab(1, 'Tab 1 again'))

    expect(affinity.snapshot()).toMatchObject({ status: 'following', controlled: { title: 'Tab 1 again' } })
  })

  it('rehydrates controlled and lost states without allowing a fresh automatic bind', () => {
    const restored = new TabAffinityController()
    expect(restored.restoreControlled(tab(4))).toBe(true)
    restored.observeActive(tab(5))
    expect(restored.snapshot()).toMatchObject({ status: 'background', controlled: { tabId: 4 }, active: { tabId: 5 } })
    expect(restored.resolveTarget()).toMatchObject({ kind: 'target', tab: { tabId: 4 } })

    const lost = new TabAffinityController()
    expect(lost.restoreLost()).toBe(true)
    lost.observeActive(tab(5))
    expect(lost.resolveTarget()).toEqual({ kind: 'lost' })
    expect(lost.bindInitial(tab(5))).toBe(false)
  })

  it('supports independent per-session tab affinity for concurrent sessions', () => {
    const affinity = new TabAffinityController()
    affinity.observeActive(tab(1))
    expect(affinity.bindInitial(tab(1), 'session-1')).toBe(true)

    affinity.observeActive(tab(2))
    expect(affinity.rebindActive(tab(2), 'session-2')).toBe(true)

    expect(affinity.resolveTarget('session-1')).toEqual({ kind: 'target', tab: tab(1) })
    expect(affinity.resolveTarget('session-2')).toEqual({ kind: 'target', tab: tab(2) })

    expect(affinity.allowsTarget(1, 'session-1')).toBe(true)
    expect(affinity.allowsTarget(2, 'session-1')).toBe(false)
    expect(affinity.allowsTarget(2, 'session-2')).toBe(true)
    expect(affinity.allowsTarget(1, 'session-2')).toBe(false)

    expect(affinity.focusSession('session-1')).toBe(true)
    expect(affinity.snapshot()).toMatchObject({ controlled: { tabId: 1 } })
    expect(affinity.focusSession('session-2')).toBe(true)
    expect(affinity.snapshot()).toMatchObject({ controlled: { tabId: 2 } })

    const sessionMap = affinity.sessionMap()
    expect(sessionMap['session-1']).toEqual(tab(1))
    expect(sessionMap['session-2']).toEqual(tab(2))

    const restoredAffinity = new TabAffinityController()
    restoredAffinity.restoreSessionTabs(sessionMap)
    expect(restoredAffinity.resolveTarget('session-1')).toEqual({ kind: 'target', tab: tab(1) })
    expect(restoredAffinity.resolveTarget('session-2')).toEqual({ kind: 'target', tab: tab(2) })
    expect(restoredAffinity.resolveTarget('session-missing')).toEqual({ kind: 'lost' })
    expect(restoredAffinity.allowsTarget(2, 'session-missing')).toBe(false)
  })
})

describe('ownership release notices', () => {
  it('reports a tab whose claim is dropped by removeTab or replaceTab', () => {
    const affinity = new TabAffinityController()
    const released: number[] = []
    affinity.onOwnershipReleased = (tabId) => { released.push(tabId) }
    affinity.claimTab(4, 'opened')
    affinity.claimTab(5, 'opened')

    expect(affinity.removeTab(4)).toBe(true)
    expect(released).toEqual([4])

    affinity.replaceTab(5, 6)
    expect(released).toEqual([4, 5])
    expect(affinity.ownsTab(6)).toBe(true)
    expect(affinity.ownsTab(5)).toBe(false)
  })

  it('reports every claim dropped with the connection', () => {
    const affinity = new TabAffinityController()
    const released: number[] = []
    affinity.onOwnershipReleased = (tabId) => { released.push(tabId) }
    affinity.claimTab(7, 'bound')
    affinity.claimTab(8, 'followed')
    affinity.clearOwnedTabs()
    expect(released.sort((left, right) => left - right)).toEqual([7, 8])
    expect(affinity.ownsTab(7)).toBe(false)
  })

  it('keeps the state machine usable when a release callback throws', () => {
    const affinity = new TabAffinityController()
    affinity.onOwnershipReleased = () => { throw new Error('cleanup failed') }
    affinity.claimTab(9, 'opened')
    expect(() => affinity.clearOwnedTabs()).not.toThrow()
    expect(affinity.ownsTab(9)).toBe(false)
  })
})

describe('followable pages', () => {
  it.each([
    'https://example.com/a?b#c',
    'http://localhost:3000/',
    'file:///Users/me/notes.html',
  ])('accepts %s', (url) => {
    expect(isFollowableUrl(url)).toBe(true)
  })

  it.each([
    '',
    'not a url',
    'about:blank',
    'chrome://newtab/',
    'chrome-extension://abcdefghijklmnop/panel.html',
    'moz-extension://0b1c/panel.html',
    'edge://settings/',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.com/',
    'javascript:alert(1)',
    'data:text/html,hi',
    'blob:https://example.com/0b1c',
  ])('rejects %j', (url) => {
    expect(isFollowableUrl(url)).toBe(false)
  })

  it('accepts follow as the only panel decision', () => {
    expect(isTabAffinityDecision('follow')).toBe(true)
    for (const retired of ['keep', 'keep-always', 'ask-again', undefined]) {
      expect(isTabAffinityDecision(retired)).toBe(false)
    }
  })
})

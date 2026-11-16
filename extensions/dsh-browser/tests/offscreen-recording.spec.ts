// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type RuntimeListener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => unknown

/** Encoder worker double: replies to every request with fixed GIF bytes, or an error. */
class FakeWorker extends EventTarget {
  static fail: string | null = null

  postMessage(request: { id: number }): void {
    queueMicrotask(() => {
      const data = FakeWorker.fail === null
        ? { id: request.id, ok: true, bytes: Uint8Array.of(0x47, 0x49, 0x46).buffer }
        : { id: request.id, ok: false, error: FakeWorker.fail }
      this.dispatchEvent(new MessageEvent('message', { data }))
    })
  }
}

describe('offscreen recording encoder', () => {
  let listener: RuntimeListener
  let sendMessage: ReturnType<typeof vi.fn>
  let createObjectURL: ReturnType<typeof vi.fn>
  let revokeObjectURL: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    FakeWorker.fail = null
    sendMessage = vi.fn(async () => ({ ok: true }))
    // An offscreen document only has `chrome.runtime`; any other extension API
    // access would throw here exactly as it does in the browser.
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        onMessage: { addListener: (added: RuntimeListener) => { listener = added } },
      },
    })
    vi.stubGlobal('Worker', FakeWorker)
    let created = 0
    createObjectURL = vi.fn(() => { created += 1; return `blob:chrome-extension://test/gif-${created}` })
    revokeObjectURL = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL as never)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL as never)
    vi.useFakeTimers()
    await import('../src/offscreen/index.ts')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  /** Deliver one runtime message and resolve with the asynchronous reply. */
  function request(message: unknown): Promise<unknown> {
    return new Promise((resolve) => {
      const keepsChannelOpen = listener(message, {}, resolve)
      if (keepsChannelOpen !== true) queueMicrotask(() => resolve(undefined))
    })
  }

  it('replies with a blob URL and file name and leaves the download to the service worker', async () => {
    const reply = await request({
      type: 'DSH_OFFSCREEN_GIF',
      frames: [{ base64: 'QUJD', delayMs: 100 }],
    }) as { ok: boolean; url?: string; filename?: string }

    expect(reply).toEqual({
      ok: true,
      url: 'blob:chrome-extension://test/gif-1',
      filename: expect.stringMatching(/^dsh-recording-.*\.gif$/),
    })
    const blob = createObjectURL.mock.calls[0]![0] as Blob
    expect(blob.type).toBe('image/gif')
    expect(blob.size).toBe(3)
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('revokes a blob URL once when the service worker releases it', async () => {
    const reply = await request({
      type: 'DSH_OFFSCREEN_GIF',
      frames: [{ base64: 'QUJD', delayMs: 100 }],
    }) as { url: string }

    expect(await request({ type: 'DSH_OFFSCREEN_GIF_REVOKE', url: reply.url })).toEqual({ ok: true, revoked: true })
    expect(revokeObjectURL).toHaveBeenCalledWith(reply.url)

    expect(await request({ type: 'DSH_OFFSCREEN_GIF_REVOKE', url: reply.url })).toEqual({ ok: true, revoked: false })
    expect(await request({ type: 'DSH_OFFSCREEN_GIF_REVOKE', url: 'blob:unknown' })).toEqual({ ok: true, revoked: false })
    expect(revokeObjectURL).toHaveBeenCalledOnce()
  })

  it('returns an encoder failure without creating a blob URL', async () => {
    FakeWorker.fail = 'This browser cannot decode recorded frames'

    expect(await request({
      type: 'DSH_OFFSCREEN_GIF',
      frames: [{ base64: 'QUJD', delayMs: 100 }],
    })).toEqual({ ok: false, error: 'This browser cannot decode recorded frames' })
    expect(await request({ type: 'DSH_OFFSCREEN_GIF', frames: [] })).toEqual({ ok: false, error: 'No frames were captured' })
    expect(createObjectURL).not.toHaveBeenCalled()
  })
})

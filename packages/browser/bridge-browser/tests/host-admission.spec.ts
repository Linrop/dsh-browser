import { describe, expect, it } from 'vitest'
import { isLocalExtensionRequest, type AdmissionRequest } from '../src/host-admission.ts'

const PATHS = ['/ext/bridge', '/ext/bridge-config']

function request(overrides: {
  path?: string
  host?: string
  origin?: string
  remoteAddress?: string
} = {}): AdmissionRequest {
  const headers: Record<string, string> = { host: overrides.host ?? '127.0.0.1:3080' }
  if (overrides.origin !== undefined) headers.origin = overrides.origin
  return {
    headers,
    url: new URL(overrides.path ?? '/ext/bridge', 'http://x'),
    socket: { remoteAddress: overrides.remoteAddress ?? '127.0.0.1' },
  }
}

describe('isLocalExtensionRequest', () => {
  it('admits a loopback extension WebSocket', () => {
    expect(isLocalExtensionRequest(request({ origin: 'chrome-extension://abcdefgh' }), PATHS)).toBe(true)
  })

  it('admits a loopback discovery fetch without an Origin', () => {
    expect(isLocalExtensionRequest(request({ path: '/ext/bridge-config' }), PATHS)).toBe(true)
    expect(isLocalExtensionRequest(request({ host: 'localhost:3080' }), PATHS)).toBe(true)
    expect(isLocalExtensionRequest(request({ host: '[::1]:3080', remoteAddress: '::1' }), PATHS)).toBe(true)
  })

  it('leaves web page origins to the Host', () => {
    expect(isLocalExtensionRequest(request({ origin: 'https://evil.example' }), PATHS)).toBe(false)
    expect(isLocalExtensionRequest(request({ origin: 'null' }), PATHS)).toBe(false)
    expect(isLocalExtensionRequest(request({ origin: 'moz-extension://uuid' }), PATHS)).toBe(false)
  })

  it('leaves non-loopback peers and rebound Host names to the Host', () => {
    expect(isLocalExtensionRequest(request({ remoteAddress: '100.81.0.9' }), PATHS)).toBe(false)
    expect(isLocalExtensionRequest(request({ host: 'evil.example:3080' }), PATHS)).toBe(false)
    expect(isLocalExtensionRequest(request({ host: 'bad host' }), PATHS)).toBe(false)
  })

  it('leaves other routes to the Host', () => {
    expect(isLocalExtensionRequest(request({ path: '/api/remote.mux', origin: 'chrome-extension://abcdefgh' }), PATHS)).toBe(false)
  })
})

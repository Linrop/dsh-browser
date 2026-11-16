/**
 * Host admission for the bridge routes on dsh >= 0.2.2-rc.2.
 *
 * Since that release the Host WebServer admits a request through the
 * `webserver/authorize` bail event, and the Connection listener refuses any
 * request whose `Origin` is not the Host's own authority, including on
 * `auth: 'anonymous'` routes. A Chrome extension's WebSocket always carries
 * `Origin: chrome-extension://<id>`, so the side panel can never pass that
 * check. This module admits exactly the requests the bridge's zero-config
 * mode accepts, and leaves every other request to the Host's own decision.
 *
 * The types are declared locally because the package still compiles against
 * the 0.2.1 Host typings, which predate route admission.
 */
import type { Context } from '@deepseek-ai/cordis'
import { isLoopbackAddress } from './server.ts'

/** Route field that opts out of Host authentication (ignored by older Hosts). */
export interface AnonymousRoute {
  auth: 'anonymous'
}

/** The fields of the Host's `WebAuthRequest` this module reads. */
export interface AdmissionRequest {
  readonly headers: Record<string, string | string[] | undefined>
  readonly url: URL
  readonly socket?: { readonly remoteAddress?: string | undefined }
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Decide whether a request is a local extension request to a bridge route.
 * @param request - the request the Host is admitting.
 * @param paths - the bridge route pathnames.
 * @returns true when the path is a bridge route, the TCP peer and the `Host`
 * header are both loopback (the `Host` check keeps the DNS-rebinding defense),
 * and the `Origin` is absent or a `chrome-extension://` origin, which web
 * pages cannot present.
 */
export function isLocalExtensionRequest(request: AdmissionRequest, paths: readonly string[]): boolean {
  if (!paths.includes(request.url.pathname)) return false
  if (!isLoopbackAddress(request.socket?.remoteAddress)) return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  let hostname: string
  try {
    hostname = new URL(`http://${host}`).hostname
  } catch {
    return false
  }
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return false
  const origin = request.headers.origin
  return origin === undefined || (typeof origin === 'string' && origin.startsWith('chrome-extension://'))
}

/**
 * Admit local extension requests to the bridge routes ahead of the Host's
 * own `webserver/authorize` listeners. Other requests get no decision here.
 * @param ctx - the plugin context that owns the listener.
 * @param paths - the bridge route pathnames.
 * @returns the disposer removing the listener.
 */
export function admitLocalExtension(ctx: Context, paths: readonly string[]): () => void {
  const listener = (request: AdmissionRequest): { kind: 'allow' } | undefined =>
    isLocalExtensionRequest(request, paths) ? { kind: 'allow' } : undefined
  // The event name is absent from the 0.2.1 `Events` map this package compiles against.
  const on = ctx.on.bind(ctx) as (name: string, callback: typeof listener, prepend: boolean) => () => void
  return on('webserver/authorize', listener, true)
}

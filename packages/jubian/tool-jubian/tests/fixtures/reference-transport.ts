/** Local workbench entry for upload fixtures. */
export const FRONTEND_HTML = '<html><script src="/static/js/app.abc123.js"></script></html>'
const APP_JS = 'var modules={{"6c3d":function(e,t,n){var o=(t.default,"AKIDEXAMPLE");'
  + 'var s="SECRETEXAMPLE";var r="cn-beijing";var u="jubian-aigc";'
  + 'var l="tos-cn-beijing.volces.com";return 1}},"6ea0":function(){return 1}}'

interface Recorded {
  url: string
  method: string
  headers: Record<string, string>
  body: Uint8Array
}

/** One stubbed request, in the shape this transport is actually called with. */
interface StubRequest {
  method?: string
  headers?: Record<string, string>
  body?: unknown
}

/** Serve fixture workbench scripts and capture object writes offline.
 * @param options - Responses to simulate.
 * @returns In-memory fetch transport and recorded requests. */
export function transport(options: { status?: number; failBundle?: boolean; failScript?: boolean } = {}): {
  fetch: typeof fetch
  uploads: Recorded[]
  bundleLoads: number
} {
  const uploads: Recorded[] = []
  const state = { bundleLoads: 0 }
  const stub = async (url: string | URL, init?: StubRequest): Promise<Response> => {
    const target = url.toString()
    if (target === 'https://web.jubianai.net/') {
      state.bundleLoads += 1
      if (options.failBundle === true) return new Response('missing', { status: 500 })
      return new Response(FRONTEND_HTML, { status: 200 })
    }
    if (target.endsWith('/static/js/app.abc123.js')) {
      state.bundleLoads += 1
      if (options.failScript) return new Response('missing script', { status: 503 })
      return new Response(APP_JS, { status: 200 })
    }
    const body = init?.body
    uploads.push({ url: target, method: init?.method ?? 'GET', headers: { ...init?.headers },
      body: body instanceof Uint8Array ? body : new Uint8Array() })
    return new Response(null, { status: options.status ?? 200 })
  }
  return { fetch: stub as typeof fetch, uploads, get bundleLoads() { return state.bundleLoads } }
}

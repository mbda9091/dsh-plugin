/**
 * Prove the real Connection route accepts the browser cookie and immediately
 * emits the SSE `sync` frame. This is not a browser notification test; it is the
 * transport/authentication half that L4 can exercise without a browser.
 *
 * @param pageUrl - authenticated page URL (no launch token required).
 * @param cookie - cookie header from {@link fetchAuthorizedPage}.
 * @returns a short assertion detail.
 */
export async function checkSse(pageUrl: string, cookie: string, parent?: AbortSignal): Promise<string> {
  const endpoint = new URL('api/notify-web/events', pageUrl)
  endpoint.searchParams.set('protocol', '4')
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const anonymous = await fetch(endpoint, {
      signal,
      headers: { accept: 'text/event-stream' },
    })
    await anonymous.text()
    if (anonymous.status !== 401 && anonymous.status !== 403) {
      throw new Error(`unauthenticated GET ${endpoint.pathname} returned ${anonymous.status}, expected 401/403`)
    }
    const response = await fetch(endpoint, {
      signal,
      headers: {
        accept: 'text/event-stream',
        ...cookie === '' ? {} : { cookie },
      },
    })
    if (response.status !== 200) throw new Error(`GET ${endpoint.pathname} returned ${response.status}, expected 200`)
    if (!/\btext\/event-stream\b/.test(response.headers.get('content-type') ?? '')) {
      throw new Error(`GET ${endpoint.pathname} returned ${JSON.stringify(response.headers.get('content-type'))}, expected text/event-stream`)
    }
    if (response.body === null) throw new Error('notify-web SSE route returned no body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    for (let chunk = 0; chunk < 10 && !text.includes('event: sync'); chunk += 1) {
      const { done, value } = await reader.read()
      if (done || value === undefined) break
      text += decoder.decode(value, { stream: true })
    }
    if (!text.includes('event: sync')) throw new Error(`notify-web SSE first frame is not sync: ${JSON.stringify(text.slice(0, 120))}`)
    await reader.cancel()
    return 'authenticated SSE route emitted sync'
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

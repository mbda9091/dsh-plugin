import { fetchPage } from '../../../../scripts/.build/shared/exec.js'

export async function fetchHtml(url: string): Promise<string> {
  const { status, html } = await fetchPage(url)
  if (status !== 200) throw new Error(`GET ${url} returned ${status}, expected 200`)
  return html
}

/**
 * Exchange the one-time launch token for the browser auth cookie and return the
 * authenticated page plus the cookie needed by a follow-up API request.
 *
 * @param url - launch URL printed by `dsh web`.
 * @returns the page body, authorized page URL, and cookie header.
 */
export async function fetchAuthorizedPage(url: string): Promise<{ html: string; pageUrl: string; cookie: string }> {
  const signal = AbortSignal.timeout(10_000)
  const first = await fetch(url, { redirect: 'manual', signal })
  if (first.status < 300 || first.status >= 400) {
    const html = await first.text()
    if (first.status !== 200) throw new Error(`GET ${url} returned ${first.status}, expected 200 or a redirect`)
    return { html, pageUrl: url, cookie: '' }
  }
  const location = first.headers.get('location')
  const getSetCookie = first.headers.getSetCookie
  const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(first.headers) : []
  const cookie = cookies.map((entry) => entry.split(';')[0] ?? '').filter((entry) => entry !== '').join('; ')
  await first.text()
  const pageUrl = location === null ? url : new URL(location, url).href
  const second = await fetch(pageUrl, { headers: cookie === '' ? undefined : { cookie }, signal })
  if (second.status !== 200) throw new Error(`GET ${pageUrl} returned ${second.status}, expected 200`)
  return { html: await second.text(), pageUrl, cookie }
}


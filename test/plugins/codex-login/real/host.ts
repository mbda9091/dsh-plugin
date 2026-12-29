import { isRecord } from '../../../../tool/.build/shared/json.js'

/** Read-only native-service probe: never initiates account authorization. */
export async function check(pageUrl: string, cookie: string, signal: AbortSignal): Promise<void> {
  const usageUrl = new URL('api/codex-login/usage', pageUrl)
  const usageDenied = await fetch(usageUrl, { headers: { origin: usageUrl.origin }, signal })
  if (![401, 403].includes(usageDenied.status)) throw new Error('Codex usage accepted an unauthenticated request')
  const usage = await fetch(usageUrl, { headers: { cookie, origin: usageUrl.origin }, signal })
  const quota: unknown = await usage.json()
  if (usage.status !== 200 || usage.headers.get('cache-control') !== 'no-store' || !isRecord(quota)
    || !['signed-out', 'unsupported'].includes(String(quota.state)) || quota.weekly !== undefined) {
    throw new Error('Codex unauthenticated-account usage probe failed')
  }
  const url = new URL('api/codex-login/status', pageUrl)
  const denied = await fetch(url, { headers: { origin: url.origin }, signal })
  if (![401, 403].includes(denied.status)) throw new Error('Codex route accepted an unauthenticated request')
  const response = await fetch(url, { headers: { cookie, origin: url.origin }, signal })
  const status: unknown = await response.json()
  if (response.status !== 200 || !isRecord(status) || status.credential !== 'absent'
    || !['route-missing', 'ready'].includes(String(status.environment))) throw new Error('Codex native status probe failed')
  if (response.headers.get('cache-control') !== 'no-store') throw new Error('Codex status must disable caching')
  if (typeof status.epoch !== 'string' || (status.plusOwned === true) !== (status.environment === 'ready')) {
    throw new Error('Codex Plus ownership disagrees with the native route')
  }
  for (const operation of ['fast-state', 'fast-set']) {
    const endpoint = new URL(`api/codex-login/${operation}`, pageUrl)
    const headers = { origin: endpoint.origin, 'content-type': 'application/json' }
    const body = JSON.stringify({ epoch: status.epoch, sessionId: 'missing-session',
      ...operation === 'fast-set' ? { revision: 0, enabled: true } : {} })
    const options = { method: 'POST', headers, body, signal }
    const anonymous = await fetch(endpoint, options)
    if (![401, 403].includes(anonymous.status)) throw new Error(`${operation} accepted an anonymous request`)
    const missing = await fetch(endpoint, { ...options, headers: { ...headers, cookie } })
    if (missing.status !== 404 || missing.headers.get('cache-control') !== 'no-store') {
      throw new Error(`${operation} did not reject a missing root with a non-cacheable 404`)
    }
  }
}

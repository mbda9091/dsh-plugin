import { isRecord } from '../../../../scripts/.build/shared/json.js'

export async function check(pageUrl: string, cookie: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(new URL('api/compaction-count-fixture', pageUrl), {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, signal,
    body: JSON.stringify({ action: 'host-projection' }),
  })
  const data: unknown = await response.json()
  if (!response.ok || !isRecord(data) || data.live !== true || data.projection !== 0 ||
    typeof data.asOfSeq !== 'number' || data.projectionSeq !== data.asOfSeq) throw new Error(`invalid initial compaction projection: ${JSON.stringify(data)}`)
}

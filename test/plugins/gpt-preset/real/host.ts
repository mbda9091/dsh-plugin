import assert from 'node:assert/strict'
import { lifecycle } from './lifecycle.js'

export function prepare() {
  return { fixtures: ['test/plugins/gpt-preset/fixtures/contract'], patch: [] }
}

export async function check(pageUrl: string, cookie: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(new URL('api/gpt-preset-contract', pageUrl), {
    method: 'POST', headers: { cookie }, signal,
  })
  const result: unknown = await response.json()
  if (!response.ok) {
    const { checks, error } = result as { checks?: string[]; error?: string }
    assert.fail(`GPT preset contract HTTP ${response.status} after ${checks?.join(',') || 'startup'}: ${error?.split('\n')[0] ?? 'unexpected response'}`)
  }
  assert.deepEqual(result, {
    status: 'passed',
    checks: ['roster', 'standard-parity', 'selection', 'plan-isolation', 'engine-config',
      'pressure', 'local-model', 'manual-compaction', 'resume', 'fork'],
  })
  await lifecycle(signal)
}

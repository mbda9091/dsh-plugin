// Paid memory checks share the same opt-in, isolation and reporting lifecycle.
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionStore } from '@deepseek-ai/dsh-session-store'

export async function runMemory(stage, name, loadCase) {
  if (!process.argv.includes('--live')) throw new Error('Pass --live for paid synthetic Hindsight extraction')
  const { exercise } = await loadCase()
  const { MemorySessionData } = await import('../../../../test/fixtures/session-data.ts')
  const env = parseEnv(readFileSync('plugins/role-agent/deploy/hindsight/.env', 'utf8'))
  const key = env.ROLE_HINDSIGHT_API_KEY
  if (!key) throw new Error('Missing Hindsight API key')
  const endpoint = `http://127.0.0.1:${env.HINDSIGHT_API_PORT || 8888}`
  const base = resolve('.tmp', stage)
  mkdirSync(base, { recursive: true })
  const run = mkdtempSync(join(base, `${name}-`))
  const bank = `role-${stage}-${randomUUID()}`
  const banks = [bank]
  const report = { version: 1, startedAt: new Date().toISOString(), bank, checks: {}, queries: [], cleanup: false }
  const api = async (id, path, method = 'GET', signal = AbortSignal.timeout(120_000)) => {
    const r = await fetch(`${endpoint}/v1/default/banks/${id}${path}`, { method, signal, headers: { authorization: `Bearer ${key}` } })
    if (!r.ok) { await r.body?.cancel(); throw new Error(`Hindsight HTTP ${r.status}`) }
    const text = await r.text()
    return text ? JSON.parse(text) : {}
  }
  const ctx = new Context(), storage = new Storage(ctx), disk = new JsonStorageBackend(join(run, 'domain'))
  storage.backend.register('json', disk)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  new SessionStore(ctx)
  const data = await new MemorySessionData(ctx).create(SessionId(randomUUID()), { cwd: run })
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  const detach = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  const off = ctx.on('session/event', (s, e) => appendFileSync(join(run, `${s.id}.jsonl`), JSON.stringify(e) + '\n'), { global: true })
  const read = async (id, start, length) => readFileSync(join(run, `${id}.jsonl`), 'utf8').trim().split('\n').map(s => JSON.parse(s)).slice(start, start + length)
  try {
    await exercise({ run, bank, banks, report, api, key, endpoint, model: env.HINDSIGHT_LLM_MODEL || 'deepseek-flash', facility, session, read })
  } catch (error) {
    report.error = error instanceof Error ? error.message.replaceAll(key, '[redacted]') : 'unknown error'
  } finally {
    off(); detach()
    const results = await Promise.allSettled([data.close(), disk.close(), ...banks.map(id => api(id, '', 'DELETE'))])
    report.cleanup = results.every(result => result.status === 'fulfilled')
    report.finishedAt = new Date().toISOString()
    const path = join(run, 'report.json')
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ report: path, checks: report.checks, summary: report.summary, error: report.error, cleanup: report.cleanup }))
  }
  if (report.error || (name === 'memory' && !report.summary?.passedThreshold) || !report.cleanup) process.exitCode = 1
}

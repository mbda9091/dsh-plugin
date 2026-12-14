import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { apply, initial, type RoleRuntime, type RoleTable } from '@mbda9091/role-agent'

const tools = ['role_correct', 'role_note_feedback', 'role_read_sources', 'role_recall']
const role = 'role-lan'
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
function actor(id: string, header = {}, composed = role) {
  return { ctx: { composed }, session: { id, seq: 1, header, preset: role } } as unknown as Agent
}
type Prompt = { name: string; text: string | ((arg: { agent?: Agent }) => string) }
function fixture(...agents: Agent[]) {
  let record = initial('lan', role)
  let runtime: RoleRuntime
  let registry: AgentToolRegistry
  let beforeWrite = async () => {}
  let beforeRead = async () => {}
  const reads: string[] = []
  const table: RoleTable = {
    get: () => record,
    put: async (_, value) => { record = value },
    update: async (_, fn) => { await beforeWrite(); return record = fn(record) },
  }
  const prompts = new Map<string, Prompt>()
  const section = (item: Prompt) => { prompts.set(item.name, item); return () => prompts.delete(item.name) }
  const effects = new Set<() => void | Promise<void>>()
  const listeners = new Map<string, (...args: unknown[]) => void | Promise<void>>()
  const warnings: string[] = []
  const ctx = {
    get: () => ({ startedBundles: ['@deepseek-ai/dsh-web-app'] }),
    logger: { warn: (msg: string) => warnings.push(msg) },
    agents: { list: () => [...agents] },
    agentPresets: { composedPreset: (c: { composed: string }) => c.composed, presetForSession: (s: { preset: string }) => s.preset },
    storageDomain: { open: async () => ({ table: () => table, close: () => {} }) },
    sessions: { get: () => undefined },
    sessionPersistence: { open: async (id: string) => ({
      read: async () => { reads.push(id); await beforeRead(); return { events: [] } }, close: () => {},
    }) },
    provide: (_: string, value: RoleRuntime) => { runtime = value },
    effect: (init: () => () => void) => {
      const dispose = init(); effects.add(dispose)
      return () => { if (effects.delete(dispose)) dispose() }
    },
    on: (key: string, fn: (...args: unknown[]) => void | Promise<void>) => listeners.set(key, fn),
    systemPrompt: { getSectionOrder: () => 1, context: section, section },
    tools: { include: (r: AgentToolRegistry) => { registry = r; return () => {} } },
  } as unknown as Context
  return {
    start: async () => { await apply(ctx); return runtime.mount(ctx) },
    close: async () => { for (const dispose of [...effects].reverse()) await dispose() },
    write: (fn: typeof beforeWrite) => { beforeWrite = fn },
    read: (fn: typeof beforeRead) => { beforeRead = fn },
    get bindings() { return record.bindings },
    get registry() { return registry },
    reads, warnings,
    retry: () => runtime.retry(),
    create: async (agent: Agent) => { agents.push(agent); await listeners.get('agent/created')!({ agent }) },
    dispose: (agent: Agent) => { agents.splice(agents.indexOf(agent), 1); listeners.get('agent/disposed')!({ agent }) },
    select: (agent: Agent, preset: string, seq: number) => {
      Object.assign(agent.session, { preset, seq })
      listeners.get('session/event')!(agent.session, { type: 'agent-preset/selected', data: { agentPreset: preset } })
    },
    prompt: (name: string) => {
      const text = prompts.get(name)!.text
      assert.equal(typeof text, 'function')
      return (agent?: Agent) => typeof text === 'function' ? text(agent ? { agent } : {}) : text
    },
    names: (agent?: Agent) => registry.getAll(agent).map(t => t.name).sort(),
  }
}
function cachedCall(registry: AgentToolRegistry, name = 'role_recall') {
  const tool = registry.get(name)!
  return async (agent?: Agent) => tool.execute({}, { agent } as Parameters<typeof tool.execute>[1])
}

it('admits only persistently bound role Agents, never unscoped catalog calls or removed scopes', async t => {
  const live = actor('live')
  const others = [actor('sub', { origin: 'subagent' }), actor('seed', { isSeeded: true }), actor('other', {}, 'standard')]
  const f = fixture(live, ...others)
  const release = await f.start(); t.after(f.close)
  assert.deepEqual(f.names(), tools)
  assert.deepEqual(f.names(live), tools)
  assert.deepEqual(f.bindings, { live: 1 })
  const persona = f.prompt('deployment:persona-prefix'), state = f.prompt('role-agent:state')
  assert.ok(persona(live)); assert.ok(state(live))
  for (const agent of [...others, undefined]) {
    if (agent) assert.deepEqual(f.names(agent), [])
    assert.equal(persona(agent), ''); assert.equal(state(agent), '')
    for (const name of tools) await assert.rejects(cachedCall(f.registry, name)(agent), /outside bound/)
  }
  const call = cachedCall(f.registry)
  release()
  assert.deepEqual(f.names(), [])
  await assert.rejects(call(live), /outside bound/)
  assert.equal(persona(live), ''); assert.equal(state(live), '')
})

it('waits for storage, rejects a late bind across switches and keeps disposed Agents hidden', async t => {
  const f = fixture(); await f.start(); t.after(f.close)
  const live = actor('live'), entered = deferred(), gate = deferred()
  f.write(async () => { entered.resolve(); await gate.promise })
  const creating = f.create(live); await entered.promise
  assert.deepEqual(f.names(live), [])
  f.select(live, 'standard', 2); f.select(live, role, 5)
  gate.resolve(); await creating; await f.retry()
  assert.deepEqual(f.bindings, { live: 5 }); assert.deepEqual(f.names(live), tools)
  f.dispose(live)
  assert.deepEqual(f.names(live), []); assert.deepEqual(f.bindings, { live: 5 })
  const replacement = actor('live'); await f.create(replacement)
  assert.deepEqual(f.names(replacement), tools); assert.deepEqual(f.names(live), [])
  assert.deepEqual(f.bindings, { live: 5 })
})

it('denies failed binding and retries a failed revocation before any durable replay', async t => {
  const f = fixture(); await f.start(); t.after(f.close)
  const live = actor('live'); const fail = async () => { throw new Error('synthetic storage failure') }
  f.write(fail); await assert.rejects(f.create(live), /synthetic/)
  assert.deepEqual(f.names(live), []); assert.equal(f.prompt('role-agent:state')(live), '')
  f.write(async () => {}); await f.retry()
  assert.deepEqual(f.names(live), tools); assert.deepEqual(f.reads, ['live'])
  f.write(fail); f.select(live, 'standard', 2)
  assert.deepEqual(f.names(live), [])
  await assert.rejects(f.retry(), /synthetic/)
  assert.deepEqual(f.bindings, { live: 1 }); assert.deepEqual(f.reads, ['live'])
  assert.ok(f.warnings.some(msg => msg.includes('access denied')))
  f.dispose(live); f.write(async () => {}); await f.retry()
  assert.deepEqual(f.bindings, {}); assert.deepEqual(f.reads, ['live'])
})

it('serializes in-flight replay with revocation while denying cached calls immediately', async t => {
  const f = fixture(); await f.start(); t.after(f.close)
  const live = actor('live'); await f.create(live)
  const entered = deferred(), gate = deferred()
  f.read(async () => { entered.resolve(); await gate.promise })
  const replay = f.retry(); await entered.promise
  const call = cachedCall(f.registry); f.select(live, 'standard', 2)
  await assert.rejects(call(live), /outside bound/)
  assert.deepEqual(f.names(live), []); assert.deepEqual(f.bindings, { live: 1 })
  gate.resolve(); await replay; await f.retry()
  assert.deepEqual(f.bindings, {})
})

for (const lifecycle of ['dispose', 'unload']) it(`never publishes a late bind after ${lifecycle}`, async () => {
  const f = fixture(); await f.start()
  const live = actor('live'), entered = deferred(), gate = deferred()
  f.write(async () => { entered.resolve(); await gate.promise })
  const creating = f.create(live); await entered.promise
  if (lifecycle === 'dispose') f.dispose(live)
  const closing = lifecycle === 'unload' ? f.close() : undefined
  gate.resolve(); await creating; await closing
  assert.deepEqual(f.names(live), [])
  if (!closing) await f.close()
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConsoleDiagnosticQueue, classifySidebarConsole } from '../real/console-diagnostics.js'

const location = 'http://127.0.0.1/plugins/??@deepseek-ai/dsh-client-ui-sidebar-right/client.js&rev=x'
const detail = (message: string, stack = 'at sidebar') => Promise.resolve({ message, stack, name: 'Error' })

describe('L3 notify-web console diagnostics', () => {
  it('keeps the exact Chromium released string as a known diagnostic', async () => {
    const result = await classifySidebarConsole({
      location,
      text: 'Sidebar Session opening failed: Error: Session reference "S" is released',
      firefox: false,
    })
    assert.equal(result.kind, 'known')
    if (result.kind === 'known') assert.equal(result.message, 'Session reference "S" is released')
  })

  it('accepts the exact Chromium released prefix with trailing diagnostic text', async () => {
    const result = await classifySidebarConsole({
      location,
      text: 'Sidebar Session opening failed: Error: Session reference "S" is released\n    at history.open',
      firefox: false,
    })
    assert.equal(result.kind, 'known')
    if (result.kind === 'known') assert.equal(result.message, 'Session reference "S" is released')
    const other = await classifySidebarConsole({
      location,
      text: 'Sidebar Session opening failed: Error: Session reference "S" is not released',
      firefox: false,
    })
    assert.equal(other.kind, 'error')
  })

  it('accepts Firefox generic text only when the real Error.message is exactly released', async () => {
    const result = await classifySidebarConsole({
      location,
      text: 'Sidebar Session opening failed: Error',
      firefox: true,
      errorDetail: () => detail('Session reference "S" is released'),
    })
    assert.deepEqual(result, {
      kind: 'known',
      location,
      text: 'Sidebar Session opening failed: Error',
      message: 'Session reference "S" is released',
      stack: 'at sidebar',
    })
  })

  it('rejects Firefox same-prefix non-released detail through the error gate', async () => {
    const result = await classifySidebarConsole({
      location,
      text: 'Sidebar Session opening failed: Error',
      firefox: true,
      errorDetail: () => detail('unexpected history-open failure'),
    })
    assert.equal(result.kind, 'error')
  })

  it('rejects missing, malformed, and failed Firefox detail without losing the error', async () => {
    const base = { location, text: 'Sidebar Session opening failed: Error', firefox: true }
    for (const errorDetail of [
      undefined,
      () => Promise.resolve(undefined),
      () => Promise.resolve({ noMessage: true }),
      () => Promise.reject(new Error('console args unavailable')),
      () => Promise.resolve({ message: 'Session reference "S" is released (retry)' }),
    ]) {
      const result = await classifySidebarConsole({ ...base, ...(errorDetail === undefined ? {} : { errorDetail }) })
      assert.equal(result.kind, 'error')
      if (result.kind === 'error') assert.match(result.entry, /Sidebar Session opening failed: Error/)
    }
  })

  it('does not generalize a generic prefix for Chromium or non-sidebar sources', async () => {
    for (const facts of [
      { location, text: 'Sidebar Session opening failed: Error', firefox: false },
      { location: 'http://127.0.0.1/other.js', text: 'Sidebar Session opening failed: Error', firefox: true, errorDetail: () => detail('Session reference "S" is released') },
    ]) {
      assert.equal((await classifySidebarConsole(facts)).kind, 'error')
    }
  })

  it('drains asynchronous console classifications before the final gate', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof classifySidebarConsole>>) => void
    const pending = new Promise<Awaited<ReturnType<typeof classifySidebarConsole>>>(done => { resolve = done })
    const queue = new ConsoleDiagnosticQueue()
    queue.collect(pending)
    assert.deepEqual(queue.errors, [])
    assert.deepEqual(queue.known, [])
    resolve({ kind: 'known', location, text: 'generic', message: 'Session reference "S" is released' })
    await queue.drain()
    assert.equal(queue.known.length, 1)
    assert.deepEqual(queue.errors, [])
  })

  it('keeps close-late known evidence while a late unknown error blocks the gate', async () => {
    const queue = new ConsoleDiagnosticQueue()
    queue.collect(Promise.resolve({
      kind: 'known', location, text: 'generic', message: 'Session reference "before-close" is released',
    }))
    await queue.drain()
    // Simulate teardown emitting both a real known diagnostic and an unknown
    // error after the pre-close drain.
    queue.collect(Promise.resolve({
      kind: 'known', location, text: 'generic', message: 'Session reference "after-close" is released',
    }))
    queue.collect(Promise.resolve({ kind: 'error', entry: 'console: unknown close error' }))
    await queue.drain()
    assert.deepEqual(queue.known.map(entry => typeof entry === 'string' ? entry : entry.message), [
      'Session reference "before-close" is released',
      'Session reference "after-close" is released',
    ])
    assert.deepEqual(queue.errors, ['console: unknown close error'])
  })

  it('routes a rejected classification into the error gate', async () => {
    const queue = new ConsoleDiagnosticQueue()
    queue.collect(Promise.reject(new Error('classification crash')))
    await queue.drain()
    assert.match(queue.errors[0] ?? '', /classification failed: Error: classification crash/)
  })
})

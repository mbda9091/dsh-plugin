import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  browserCheck, browserFailure, browserFailureLine, readBrowserFailure, setupFailure,
} from '../../../tool/.build/test/harness/browser-failure.js'

it('V5: only a scoped assertion can identify a failed browser check', async () => {
  const passed: string[] = []
  await browserCheck(passed, 'first', async () => {})
  const detail = async (body: () => Promise<void>) => {
    const failure = await browserCheck(passed, 'second', body).catch(error => browserFailure('body', error))
    assert.ok(failure)
    return readBrowserFailure(browserFailureLine(failure))
  }
  const assertion = new assert.AssertionError({ actual: 'secret', expected: 'sensitive', operator: 'strictEqual' })
  assertion.stack = `${assertion.name}: ${assertion.message}\n    at file:///private/path/test/plugins/demo/real/probe.js:42:9`
  assert.deepEqual(await detail(async () => { throw assertion }), {
    phase: 'assertion', id: 'second', message: 'AssertionError at test/plugins/demo/real/probe.js:42:9',
  })
  const setup = await detail(async () => setupFailure(assertion))
  assert.equal(setup?.phase, 'setup')
  assert.equal(setup?.id, undefined)
  const nested = await detail(async () => { throw browserFailure('close', new Error(), browserFailure('body', assertion)) })
  assert.equal(nested?.id, 'second')
  assert.equal(nested?.teardown, 'close: Error')
  assert.equal((await detail(async () => { throw browserFailure('close', assertion) }))?.id, undefined)
  const timeout = Object.assign(new Error('access_token=secret'), { name: 'TimeoutError' })
  assert.deepEqual(await detail(async () => { throw timeout }), { phase: 'body', message: 'TimeoutError' })
  const fake = Object.assign(new Error('not an assertion'), { name: 'AssertionError', code: 'ERR_ASSERTION' })
  assert.equal((await detail(async () => { throw fake }))?.id, undefined)
  assert.deepEqual(passed, ['first'])
})

it('V6: teardown preserves the first browser failure and never assigns an unfinished check', () => {
  const primary = browserFailure('deadline', new Error('token=secret'))
  const combined = browserFailure('close', new TypeError('close failed'), primary)
  const line = browserFailureLine(browserFailure('results', new Error('late result'), combined))
  assert.deepEqual(readBrowserFailure(`worker warning\n${line}\nstack`), {
    phase: 'deadline', message: 'Error', teardown: 'close: TypeError',
  })
  for (const phase of ['launch', 'close', 'console', 'evidence', 'results'] as const) {
    const record = browserFailureLine(browserFailure(phase, new Error('https://example.org?token=secret')))
    assert.deepEqual(readBrowserFailure(record), { phase, message: 'Error' })
  }
})

it('V5: reject malformed, ambiguous and untrusted stderr instead of guessing from progress', () => {
  const line = browserFailureLine(browserFailure('body', new Error('test')))
  for (const invalid of ['', 'browser-time 1 5 context second', `prefix ${line}`, `${line}\n${line}`,
    `${line}\nbrowser-failure-v1 {`, line.slice(0, -1), line.replace('body', 'unknown'),
    line.replace('Error', 'Error at ../../some/file.js:1:1'), line.replace('Error', 'Bearer secret'),
    line.replace('}', ',"id":"second"}'), line.replace('}', ',"phase":"assertion"}'),
    line.replace('}', ',"teardown":"close: secret"}'), line.replace('}', ',"extra":true}')]) {
    assert.equal(readBrowserFailure(invalid), undefined)
  }
})

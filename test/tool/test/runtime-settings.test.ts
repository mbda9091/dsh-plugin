import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs, { readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { runtimeSettings } from '../../../scripts/.build/shared/config.js'
import { loadCommandContext } from '../../../scripts/.build/command-context.js'
import { runtimeFixture } from '../dev/runtime-fixture.js'
import { removeDir } from '../../../scripts/.build/test/harness/tmp.js'

it('L1 runtime settings: flags override environment without mutating it; unrelated inputs are ignored', () => {
  const env = { DSH_PNPM: 'env-pnpm', DSH_E2E_BROWSER: 'firefox', CHROME_PATH: 'env-chrome', DSH_CLI: 'retired-cli' }
  const before = { ...env }
  const settings = runtimeSettings({ pnpmScript: 'flag-pnpm', browser: 'default', openBrowser: false, startupTimeoutMs: 777, testBrowser: 'chromium', testBrowserPath: 'flag-browser', testTimeoutMs: 1234 }, env, true)
  assert.equal(settings.tools.pnpmScript, resolve('flag-pnpm'))
  assert.deepEqual(settings.web, { browser: 'default', browserPath: null, openBrowser: false, startupTimeoutMs: 777 })
  assert.deepEqual(settings.test, { browser: 'chromium', browserPath: resolve('flag-browser'), timeoutMs: 1234 })
  assert.deepEqual(runtimeSettings({}, env, true).test, { browser: 'firefox', browserPath: resolve('env-chrome'), timeoutMs: 120000 })
  assert.deepEqual(runtimeSettings({}, env, false).test, { browser: 'chrome', browserPath: null, timeoutMs: 120000 })
  assert.equal(runtimeSettings({ testBrowser: 'chrome' }, env, true).test.browser, 'chrome')
  assert.deepEqual(env, before)
})

it('L1 runtime settings: invalid paths, browsers and timeouts fail before use', () => {
  for (const options of [
    { pnpmScript: ' ' }, { browserPath: '\n' }, { testBrowserPath: 'bad\0path' },
    { browser: 'invalid' }, { testBrowser: 'invalid' },
    ...[0, -1, NaN, Infinity, 1.5, 2147483648].flatMap(value => [{ startupTimeoutMs: value }, { testTimeoutMs: value }]),
  ]) assert.throws(() => runtimeSettings(options, {}, true))
})

it('L1 runtime settings: malformed legacy files and maintenance sentinels are never configuration inputs', (t) => {
  const f = runtimeFixture()
  try {
    const sentinels = [f.paths.local, f.paths.local + '.bak', f.paths.local + '.pending.json']
    for (const path of sentinels) writeFileSync(path, '{ invalid legacy sentinel, never parse or migrate')
    const before = sentinels.map(path => readFileSync(path, 'utf8'))
    const reading = t.mock.method(fs, 'readFileSync', () => { throw new Error('runtime settings must not read disk configuration') })
    syncBuiltinESMExports()
    try {
      const context = loadCommandContext({ testBrowser: 'firefox' }, f.root, f.env, 'test')
      assert.equal(context.config.test.browser, 'firefox')
      assert.equal(context.config.test.timeoutMs, 120000)
    } finally { reading.mock.restore(); syncBuiltinESMExports() }
    assert.deepEqual(sentinels.map(path => readFileSync(path, 'utf8')), before)
  } finally { removeDir(f.root) }
})

/**
 * A4: generate a real persisted compaction before the plugin exists, then
 * install the plugin, stop and restart the Host in the same disposable home,
 * and prove the projection is rebuilt from the existing Session log.
 *
 * Run after `test/tsconfig.runtime.json` has been compiled:
 *   node test/.runtime/plugins/compaction-count/l4/persistence.js
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadCommandContext, checkTestBrowser } from '../../../../../scripts/.build/core/command-context.js'
import { repoRoot } from '../../../../../scripts/.build/core/repo.js'
import { runIsolatedTest } from '../../../common/harness/test-run.js'
import { ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../../../common/harness/web.js'
import type { TestRun } from '../../../common/harness/test-run.js'
import type { Browser, Page } from 'playwright-core'
import {
  assertCompactionEvidence,
  compactionTransactions,
  collectBrowserErrors,
  createFixtureSession,
  fixtureCall,
  launchBrowser,
  openPage,
  openSession,
  savePageEvidence,
  waitCount,
  writeJson,
} from '../l5/support.js'
import type { FixtureEvidence } from '../l5/support.js'

const settings = loadCommandContext({ testBrowser: 'chromium' }, undefined, process.env, 'test')
const timeoutMs = 180_000
const fixtureDirectory = join(repoRoot, 'test/fixtures/plugins/compaction-count/contract')
const pluginDirectory = join(repoRoot, 'plugins/compaction-count')
const options = { keep: true, timeoutMs }

async function withPage(
  run: TestRun,
  browser: Browser,
  label: string,
  action: (page: Page, errors: string[]) => Promise<FixtureEvidence | void>,
): Promise<{ detail: string; evidence?: FixtureEvidence }> {
  let captured: FixtureEvidence | undefined
  const detail = await serveAndCheck(run, label, async (url, stderr) => {
    if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`fixture activation failed: ${stderr}`)
    const context = await browser.newContext({
      locale: 'en-US',
      colorScheme: 'light',
      viewport: { width: 1440, height: 1000 },
    })
    const errors: string[] = []
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.setDefaultNavigationTimeout(30_000)
    collectBrowserErrors(page, errors)
    try {
      await openPage(page, url, true)
      captured = await action(page, errors) ?? undefined
      assert.deepEqual(errors, [], `unexpected console/page errors during ${label}`)
      return captured === undefined ? 'phase complete' : JSON.stringify({ sessionId: captured.sessionId, projection: captured.projection })
    } finally {
      await context.close()
    }
  })
  return { detail, ...(captured === undefined ? {} : { evidence: captured }) }
}

const code = await runIsolatedTest('l4-compaction-count', settings, options, async run => {
  let browser: Browser | undefined
  let sessionId: string | undefined
  const evidencePath = join(run.runDir, 'a4-evidence')

  try {
    await run.step('prerequisites', async () => {
      checkTestBrowser(settings)
      ensurePnpmShim(run)
      mkdirSync(join(run.runDir, 'workspace'), { recursive: true })
      run.webPatch = join(run.runDir, 'workspace.patch.yml')
      writeFileSync(run.webPatch, JSON.stringify([{
        id: 'workspace-controller',
        config: { documentsDirectory: join(run.runDir, 'workspace/documents') },
      }]))
      await initProfile(run, 'profile-init', run.home)
      await runDsh(run, 'install-fixture', ['plugin', '--profile', 'web', 'add', fixtureDirectory], run.home)
      return 'isolated home, Chromium and fixture installed'
    })

    browser = await launchBrowser()
    mkdirSync(evidencePath, { recursive: true })

    await run.step('phase-1-compact-before-plugin', async () => {
      const phase = await withPage(run, browser!, 'phase-1', async page => {
        const createdId = await createFixtureSession(page, 'manual')
        sessionId = createdId
        await fixtureCall(page, 'select', { sessionId: createdId })
        const created = await fixtureCall<FixtureEvidence>(page, 'inspect', { sessionId: createdId })
        assert.equal(created.projection, undefined)
        await openSession(page, createdId)
        for (let index = 1; index <= 3; index += 1) {
          if (index === 1) {
            await fixtureCall<FixtureEvidence>(page, 'turn', {
              sessionId: createdId,
              text: `A4 phase one turn ${index}. ${'Synthetic pressure padding. '.repeat(6)}`,
            })
            continue
          }
          await fixtureCall<FixtureEvidence>(page, 'turn', {
            sessionId: createdId,
            text: `A4 phase one turn ${index}. ${'Synthetic pressure padding. '.repeat(6)}`,
          })
        }
        const compacted = await fixtureCall<FixtureEvidence>(page, 'compact', { sessionId: createdId })
        assert.equal(compacted.command?.kind, 'success')
        assert.equal(compactionTransactions(compacted.events).length, 1)
        assert.equal(compacted.projection, undefined, 'plugin projection must be absent before installation')
        await savePageEvidence(page, evidencePath, 'phase-1')
        writeJson(join(evidencePath, 'phase-1.json'), compacted)
        return compacted
      })
      assert.ok(phase.evidence)
      assert.ok(sessionId)
      return `session ${sessionId} persisted with one real compaction`
    })

    await run.step('install-owner', async () => {
      await runDsh(run, 'install-owner', ['plugin', '--profile', 'web', 'add', pluginDirectory], run.home)
      const profile = JSON.parse(readFileSync(join(run.home, 'profiles/web/package.json'), 'utf8'))
      const bundles = profile.dsh.profile.bundles.filter((name: string) => name.startsWith('@mbda9091/'))
      assert.deepEqual(bundles.sort(), ['@mbda9091/compaction-count', '@mbda9091/compaction-count-fixture'])
      return JSON.stringify(bundles)
    })

    await run.step('phase-2-projection-one-then-two', async () => {
      assert.ok(sessionId)
      const result = await withPage(run, browser!, 'phase-2', async page => {
        await openSession(page, sessionId!)
        await waitCount(page, 1, sessionId)
        const restored = await fixtureCall<FixtureEvidence>(page, 'inspect', { sessionId: sessionId! })
        assertCompactionEvidence(restored, 1, 0)
        await fixtureCall(page, 'select', { sessionId: sessionId! })
        await fixtureCall<FixtureEvidence>(page, 'turn', {
          sessionId: sessionId!,
          text: `A4 phase two new turn. ${'Synthetic pressure padding. '.repeat(6)}`,
        })
        const next = await fixtureCall<FixtureEvidence>(page, 'compact', { sessionId: sessionId! })
        writeJson(join(evidencePath, 'phase-2-attempt.json'), next)
        assert.equal(next.command?.kind, 'success', JSON.stringify(next.command))
        assertCompactionEvidence(next, 2, 0)
        await waitCount(page, 2, sessionId)
        await savePageEvidence(page, evidencePath, 'phase-2')
        writeJson(join(evidencePath, 'phase-2.json'), { restored, next })
        return next
      })
      assert.ok(result.evidence)
      return `restored projection 1 and compacted to ${String(result.evidence.projection)}`
    })

    await run.step('phase-3-restart-projection-two', async () => {
      assert.ok(sessionId)
      const result = await withPage(run, browser!, 'phase-3', async page => {
        await openSession(page, sessionId!)
        await waitCount(page, 2, sessionId)
        const restored = await fixtureCall<FixtureEvidence>(page, 'inspect', { sessionId: sessionId! })
        assertCompactionEvidence(restored, 2, 0)
        await savePageEvidence(page, evidencePath, 'phase-3')
        writeJson(join(evidencePath, 'phase-3.json'), restored)
        return restored
      })
      assert.ok(result.evidence)
      writeJson(join(evidencePath, 'summary.json'), {
        sessionId,
        home: run.home,
        phases: ['one real compaction before plugin', 'projection 1 then 2 after install', 'projection 2 after process restart'],
      })
      return `existing Session ${sessionId} rebuilt as 2 after restart`
    })
  } finally {
    await browser?.close()
  }
})

console.log(`A4 evidence: ${join(settings.root, '.tmp/l4-compaction-count')}`)
process.exitCode = code

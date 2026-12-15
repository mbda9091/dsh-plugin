import { workspaceDshVersion } from '../../harness/dsh-version.js'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { environmentCase, environmentTest as it, sourceRoot } from '../../harness/environment.js'
import type { fixture } from '../../harness/environment.js'
import { prepareIsolation } from '../../harness/isolation.js'
import { runPackageTask } from '../../../../../scripts/.build/core/package-task.js'
import { requirePlugin } from '../../../../../scripts/.build/core/plugins.js'
import { prepareArtifacts } from "../../../../../scripts/.build/commands/pack.js"
import { runL4 } from "../../../../../scripts/.build/commands/l4.js"
import { runVerifyArtifacts } from "../../../../../scripts/.build/commands/verify-artifacts.js"
import { loadCommandContext } from "../../../../../scripts/.build/core/command-context.js"
import { loadArtifacts } from "../../../../../scripts/.build/core/artifacts.js"
import { readVerification, validateVerification, verificationPath, validateArtifactReport } from "../../../../../scripts/.build/core/verification-contract.js"
import { resolveTarget } from "../../../../../scripts/.build/core/targets.js"
import type { TestReport } from '../../../../../scripts/.build/core/test-contract.js'
import type { ScopedVerification } from '../../../../../scripts/.build/core/verification-contract.js'
import { readL5Suites } from '../../../../../scripts/.build/core/l5-contract.js'
import { failureSummary } from '../../harness/failure.js'
import { artifactPrerequisites, installArtifacts, checkArtifactInstallations } from "../../../../.runtime/common/harness/artifact-install.js"
import { runIsolatedTest } from "../../../../.runtime/common/harness/test-run.js"
import { initProfile } from "../../../../.runtime/common/harness/web.js"
import { beginBuild, completeBuild } from "../../../../../scripts/.build/core/build-record.js"

let built: Promise<number> | undefined
async function prepare(f: ReturnType<typeof fixture>) {
  prepareIsolation(f, true)
  built ??= runPackageTask(requirePlugin(sourceRoot, 'notify-web'), 'build', loadCommandContext({ pnpmScript: process.env.DSH_ENV_TEST_PNPM }, sourceRoot, { ...process.env }, 'test'))
  assert.equal(await built, 0)
  for (const path of ['package.json', 'lib', 'locale', 'icon.svg', 'cordis.patch.yml', 'profile.defaults.patch.yml', 'README.md']) cpSync(join(sourceRoot, 'plugins', 'notify-web', path), join(f.root, 'plugins', 'notify-web', path), { recursive: true })
  const settings = loadCommandContext({
    testBrowser: process.env.DSH_ENV_TEST_BROWSER || process.env.DSH_E2E_BROWSER || 'chrome',
    testBrowserPath: process.env.DSH_ENV_TEST_BROWSER_PATH || process.env.CHROME_PATH,
    testTimeoutMs: 120_000,
  }, f.root, { ...process.env, DSH_PNPM: process.env.DSH_ENV_TEST_PNPM }, 'test')
  // These inputs were compiled above, then copied into a separate fixture.
  for (const name of ['typescript', 'esbuild']) {
    mkdirSync(join(f.root, 'node_modules', name), { recursive: true })
    writeFileSync(join(f.root, 'node_modules', name, 'package.json'), readFileSync(join(sourceRoot, 'node_modules', name, 'package.json')))
  }
  completeBuild(f.root, beginBuild(f.root))
  const set = await prepareArtifacts({ skipBuild: true, bindSource: true }, settings)
  assert.ok(typeof set !== 'number')
  return { settings, manifest: set.path, set }
}

it('ART-01 fixed real tarball installs identical bytes with no source lib fallback or repack', { timeout: 240_000 }, () => environmentCase('ART-01', async f => {
  const { settings, set } = await prepare(f), started = new Date().toISOString()
  rmSync(join(f.root, 'plugins/notify-web/lib'), { recursive: true })
  let report: TestReport | undefined
  assert.equal(await runL4({ keep: false, skipTarball: false, artifacts: set }, settings, r => { report = r }), 0)
  validateArtifactReport(report, 'l4', set, started)
  assert.equal(existsSync(join(f.root, 'plugins/notify-web/lib')), false)
  writeFileSync(join(process.env.DSH_ENV_TEST_RUN!, 'ART-01-details.json'), JSON.stringify({ manifest: set.manifest, report }, null, 2))
}, false))

it('ART-02-real replaced same-version bytes fail before any profile creation', { timeout: 120_000 }, () => environmentCase('ART-02-real', async f => {
  const { settings, set, manifest } = await prepare(f), item = set.manifest.packages[0]!
  writeFileSync(join(dirname(manifest), item.path), 'replacement')
  await assert.rejects(runVerifyArtifacts({ manifest, keep: false, suites: ['notify-web'] }, settings), /hash changed/)
  assert.equal(existsSync(join(f.root, '.tmp/l4')), false)
  assert.equal(existsSync(join(f.root, '.tmp/l5')), false)
}, false))

// A single process-local acceptance per worker. Consume all fixture files before its owner cleans up.
let accepted: ReturnType<typeof acceptNotify> | undefined
async function acceptNotify(f: ReturnType<typeof fixture>) {
  const { settings, set, manifest } = await prepare(f)
  const target = resolveTarget({ surface: 'web' })
  const path = verificationPath(set, target.platform)
  const code = await runVerifyArtifacts({ manifest, keep: false, suites: ['notify-web'] }, settings)
  if (code !== 0) {
    const { functions } = JSON.parse(readFileSync(path, 'utf8')) as ScopedVerification
    const report = functions.l5?.suites.find(s => !s.report.ok)?.report ?? functions.l4
    const step = report?.steps.find(s => !s.ok)
    const checks = step?.name === 'baseline' || step?.name === 'fixture' ? readL5Suites()['notify-web']![step.name] : []
    assert.fail(`notify-web verification exited ${code}: ${step ? `${report!.kind} ${failureSummary(step, checks)}` : 'no failed step recorded'}`)
  }
  const record = readVerification(set, target, workspaceDshVersion, ['@mbda9091/notify-web'])
  for (const [scope, host] of [[{ ...target, surface: 'desktop' as const }, workspaceDshVersion], [{ ...target, platform: target.platform === 'windows' ? 'mac' as const : 'windows' as const }, workspaceDshVersion], [target, '0.2.2']] as const) assert.throws(() => validateVerification(set, record, scope, host, ['@mbda9091/notify-web']))
  rmSync(join(f.root, '.tmp'), { recursive: true })
  assert.ok(existsSync(path)); readVerification(set, target, workspaceDshVersion, ['@mbda9091/notify-web'])
  return { manifest: set.manifest, record }
}

it('ART-04-real real Web acceptance explicitly refuses desktop other platform and untested host', { timeout: 360_000 }, () => environmentCase('ART-04-real', async f => {
  const { record } = await (accepted ??= acceptNotify(f))
  assert.equal(record.status, 'passed')
  writeFileSync(join(process.env.DSH_ENV_TEST_RUN!, 'ART-04-real-details.json'), JSON.stringify({ batch: record.batch, manifestSha256: record.manifestSha256 }))
}, false))

it('ART-05-real competing packs serialize unique batches and replacement during real consumption fails', { timeout: 240_000 }, () => environmentCase('ART-05-real', async f => {
  const { settings } = await prepare(f)
  const results = await Promise.allSettled([prepareArtifacts({ skipBuild: true }, settings), prepareArtifacts({ skipBuild: true }, settings)])
  assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected')
  const published = results[0].value
  assert.ok(typeof published !== 'number')
  const set = loadArtifacts(f.root, published.path), item = set.manifest.packages[0]!
  const code = await runIsolatedTest('art-mutation', settings, { keep: false, timeoutMs: 120000 }, async c => {
    await c.step('contracts', async () => artifactPrerequisites(c, set))
    await c.step('profile', () => initProfile(c, 'init', c.home))
    await c.step('install', () => installArtifacts(c, set))
    await c.step('mutation', async () => {
      // Mutate after the actual consumer read, before its final content check.
      writeFileSync(join(c.runDir, 'inputs', item.path), 'changed during consumption')
      checkArtifactInstallations(c, set); return 'must not pass'
    })
  })
  assert.equal(code, 1)
  const report = JSON.parse(readFileSync(join(f.root, '.tmp/art-mutation/last-report.json'), 'utf8'))
  assert.equal(report.steps.at(-1).name, 'mutation'); assert.equal(report.steps.at(-1).ok, false)
  assert.match(report.steps.at(-1).detail, /changed during consumption/)
}, false))

it('ART-06 actual notify-web package contracts L4 L5 and durable evidence share the same hashes', { timeout: 360_000 }, () => environmentCase('ART-06', async f => {
  const { manifest, record } = await (accepted ??= acceptNotify(f))
  assert.equal(record.functions.l4?.ok, true); assert.equal(record.functions.l5?.ok, true)
  assert.equal(record.environment.length, 2)
  writeFileSync(join(process.env.DSH_ENV_TEST_RUN!, 'ART-06-details.json'), JSON.stringify({ manifest, record }, null, 2))
}, false))

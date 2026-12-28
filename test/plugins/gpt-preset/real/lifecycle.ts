import assert from 'node:assert/strict'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { configuredDsh, loadCommandContext } from '../../../../tool/.build/command-context.js'
import { checkInstalledPackage, readPackage, type PackageContent } from '../../../../tool/.build/pack/artifact-package.js'
import { repoRoot } from '../../../../tool/.build/shared/root.js'
import { safeConfigPath } from '../../../../tool/.build/shared/fs-safety.js'
import { fixedBundleHarness } from '../../../../tool/.build/test/harness/fixed-bundles.js'
import { ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../../../../tool/.build/test/harness/web.js'
import { fetchAuthorizedPage } from '../../../../tool/.build/test/host/http.js'
import type { WebHarness } from '../../../../tool/.build/test/test-contract.js'
import { tarball } from '../../../tool/pack/artifacts.js'

// Recreate the old policy, not a byte-for-byte copy of a historical release.
function legacy(current: PackageContent) {
  const files = Object.fromEntries(current.files)
  const manifest = JSON.parse(files['package.json']!.toString())
  manifest.version = '0.1.0'
  files['package.json'] = Buffer.from(JSON.stringify(manifest))
  const patch = 'lib/cordis.patch.yml', yaml = files[patch]!.toString()
  const currentPolicy = /^( +)thresholdRatio: 0\.9\r?\n\1headroomTokens: 4096\r?\n\1maxTokens: 32768$/gm
  assert.equal(yaml.match(currentPolicy)?.length, 1, 'review historical Astra fixture after policy change')
  files[patch] = Buffer.from(yaml.replace(currentPolicy, '$1thresholdRatio: 0.8\n$1headroomTokens: 16384'))
  return tarball(files)
}

export async function lifecycle(signal: AbortSignal) {
  // Host probes run from <work>/compiled/test/plugins/<id>/real. Keep every
  // process and input under this run's ownership, never use a latest pointer.
  const work = resolve(import.meta.dirname, '../../../../..')
  safeConfigPath(join(repoRoot, '.tmp'), work)
  const inputs = globSync('inputs/mbda9091-gpt-preset-*.tgz', { cwd: work })
  assert.equal(inputs.length, 1)
  const archive = join(work, inputs[0]!), current = readPackage(readFileSync(archive))
  assert.equal(current.name, '@mbda9091/gpt-preset')
  const runDir = join(work, 'gpt-lifecycle'), home = join(runDir, 'home'), profile = join(home, 'profiles/web')
  mkdirSync(runDir); mkdirSync(home)
  const settings = loadCommandContext({}, repoRoot, process.env, 'test')
  const context: WebHarness = { settings, runner: configuredDsh(settings, true), home, runDir, logDir: runDir,
    options: settings.config.test, signal, webPatch: join(runDir, 'observer.yml') }
  ensurePnpmShim(context)
  const old = join(runDir, 'legacy.tgz'), bytes = legacy(current)
  writeFileSync(old, bytes)
  await initProfile(context, 'init', home)
  await runDsh(context, 'legacy', ['plugin', '--profile', 'web', 'add', old], home)
  checkInstalledPackage(readPackage(bytes), profile, repoRoot)
  const fixed = fixedBundleHarness(context, [current.name])
  const observer = pathToFileURL(join(repoRoot, 'test/plugins/gpt-preset/fixtures/lifecycle.mjs')).href
  for (const phase of ['upgrade', 'resume', 'missing', 'restored']) {
    writeFileSync(context.webPatch!, JSON.stringify([{ insert: [{ id: 'gpt-observer', name: observer, config: { phase, archive, home } }] }]))
    // Only the deliberate absence check may start without an installed manifest.
    // Keep the same CLI anchor so a hot reinstall still loads the profile package.
    let web = fixed
    if (phase === 'missing') {
      assert.ok(!existsSync(join(profile, 'node_modules', current.name, 'package.json')))
      web = { ...fixed, runner: { ...fixed.runner, build: args => [fixed.runner.source, ...args] } }
    }
    await serveAndCheck(web, phase, async url => {
      const { pageUrl, cookie } = await fetchAuthorizedPage(url)
      const response = await fetch(new URL('api/gpt-lifecycle', pageUrl), { method: 'POST', headers: { cookie }, signal })
      const detail = await response.text()
      assert.equal(response.status, 200, `${phase}: ${detail.slice(0, 600)}`)
      assert.equal(detail, phase)
      return phase
    })
    if (phase !== 'resume') checkInstalledPackage(current, profile, repoRoot)
  }
}

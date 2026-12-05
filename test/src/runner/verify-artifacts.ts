import { selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import { isRecord } from '../../../scripts/.build/core/json.js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { artifactLock, assertArtifactsUnchanged, loadArtifacts } from '../../../scripts/.build/core/artifacts.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { safeConfigPath } from '../../../scripts/.build/core/config-transaction.js'
import { expectedPnpm, workspaceDsh } from '../../../scripts/.build/core/toolchain.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import { validateArtifactReport, validateVerification, verificationPath, scopedPackageCoverage } from '../../../scripts/.build/core/verification-contract.js'
import type { ScopedVerification } from '../../../scripts/.build/core/verification-contract.js'
import { runL4 } from './l4.js'
import { runL5 } from './l5.js'
import type { HostCapabilityCheck } from '../../../scripts/.build/core/test-contract.js'

export async function runVerifyArtifacts(input: { manifest: string; keep: boolean; check?: boolean; suites?: readonly string[] }, settings: CommandContext, hostCapabilityCheck?: HostCapabilityCheck): Promise<number> {
  const release = artifactLock(settings.root)
  try {
    const artifacts = loadArtifacts(settings.root, input.manifest), target = resolveTarget({ surface: 'web' }), host = workspaceDsh(settings.root).version
    const path = verificationPath(artifacts, target.platform)
    const selected = artifacts.manifest.packages.filter(p => p.surfaces.includes('web') && p.platforms.includes(target.platform))
    if (input.check) {
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
      const expected = input.suites?.length ? selectedSuiteIds(input.suites) : []
      if (!isRecord(value) || value.version !== 2 || JSON.stringify(value.requestedSuites) !== JSON.stringify(expected)) throw new Error('artifact verification scope does not match requested suites')
      validateVerification(artifacts, value, target, host, [])
      console.log(`valid verification: ${path}`); return 0
    }
    safeConfigPath(settings.root, path); mkdirSync(dirname(path), { recursive: true })
    // A rerun invalidates the old success before any host operation.
    const record: ScopedVerification = { version: 2, requestedSuites: input.suites?.length ? selectedSuiteIds(input.suites) : [], integration: { status: 'not-run', reason: 'L6 not requested; integration is separate from feature evidence' }, batch: artifacts.manifest.batch, manifestSha256: artifacts.hash, sourceSha256: artifacts.manifest.source.sha256,
      startedAt: new Date().toISOString(), finishedAt: '', status: 'failed', tools: { node: process.version, pnpm: expectedPnpm(settings.root), dsh: host },
      platform: target.platform, surface: 'web', contracts: [], environment: [], functions: {}, coverage: [] }
    writeFileSync(path, JSON.stringify(record, null, 2))
    try {
      if (!selected.length) throw new Error('no artifacts applicable to this Web platform')
      const options = { suites: record.requestedSuites, keep: input.keep, artifacts, ...(hostCapabilityCheck ? { hostCapabilityCheck } : {}) }
      const l4 = await runL4({ ...options, skipTarball: false }, settings, report => { record.functions.l4 = report })
      if (l4 !== 0) throw new Error('artifact L4 failed')
      validateArtifactReport(record.functions.l4, 'l4', artifacts, record.startedAt)
      record.contracts = artifacts.manifest.packages.map(p => ({ name: p.name, sha256: p.sha256, status: 'passed' }))
      if (input.suites?.length) {
        const l5 = await runL5(options, settings, report => { record.functions.l5 = report })
        if (l5 !== 0) throw new Error('artifact L5 failed')

      }
      for (const report of [record.functions.l4, record.functions.l5]) if (report) record.environment.push({ kind: report.kind, cleanup: report.cleanup, steps: ['context', 'profile-init', 'install-artifacts', 'cleanup'] })
      record.coverage = scopedPackageCoverage(artifacts, target, host, input.suites ?? [])
      assertArtifactsUnchanged(artifacts); record.status = 'passed'; record.finishedAt = new Date().toISOString()
      validateVerification(artifacts, record, target, host, [])
      return 0
    } catch (error) {
      record.status = 'failed'; record.failure = error instanceof Error ? error.message : String(error)
      console.error(record.failure); return 1
    } finally {
      record.finishedAt = new Date().toISOString(); writeFileSync(path, JSON.stringify(record, null, 2) + '\n')
      console.log(`artifact verification: ${path}`)
    }
  } finally { release() }
}

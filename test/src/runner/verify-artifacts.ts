import { resolveL5Suites } from './l5-suites.js'
import { assertL6Report, artifactIntegrationMembers } from '../../../scripts/.build/core/l6-contract.js'
import { runL6 } from './l6.js'
import { assertL5Report, selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import { isRecord } from '../../../scripts/.build/core/json.js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { artifactLock, assertArtifactsUnchanged, loadArtifacts } from '../../../scripts/.build/core/artifacts.js'
import type { ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { expectedPnpm, workspaceDsh } from '../../../scripts/.build/core/toolchain.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import { validateArtifactReport, validateVerification, verificationPath, scopedPackageCoverage, scopedFeatureCoverage } from '../../../scripts/.build/core/verification-contract.js'
import type { ScopedVerification } from '../../../scripts/.build/core/verification-contract.js'
import { runL4 } from './l4.js'
import { runL5 } from './l5.js'
import type { HostCapabilityCheck, VerifyArtifactsOptions } from '../../../scripts/.build/core/test-contract.js'

export async function runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, hostCapabilityCheck?: HostCapabilityCheck, selectedBatch?: ArtifactSet): Promise<number> {
  const release = artifactLock(settings.root)
  try {
    const artifacts = loadArtifacts(settings.root, input.manifest, false), target = resolveTarget({ surface: 'web' }), host = workspaceDsh(settings.root).version
    if (selectedBatch && artifacts.hash !== selectedBatch.hash) throw new Error('artifact manifest changed during test preparation')
    const requested = input.suites?.length ? selectedSuiteIds(input.suites) : []
    if(requested.length) resolveL5Suites(requested,artifacts,target)
    const combination = artifactIntegrationMembers(artifacts,target)
    if (input.integration && !combination) throw new Error('L6 requires the complete compatible batch')
    if (combination && artifacts.manifest.tools.dsh !== host) throw new Error('L6 requires exact declared DSH host in batch')
    const path = verificationPath(artifacts, target.platform)
    const selected = artifacts.manifest.packages.filter(p => p.surfaces.includes('web') && p.platforms.includes(target.platform))
    if (input.check) {
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
      const expected = requested
      if (!isRecord(value) || value.version !== 2 || JSON.stringify(value.requestedSuites) !== JSON.stringify(expected)) throw new Error('artifact verification scope does not match requested suites')
      validateVerification(artifacts, value, target, host, [])
      console.log(`valid verification: ${path}`); return 0
    }
    safeConfigPath(settings.root, path); mkdirSync(dirname(path), { recursive: true })
    // A rerun invalidates the old success before any host operation.
    const record: ScopedVerification = { version: 2, requestedSuites: requested, integration: { status: 'not-run', reason: combination ? 'required L6 not reached yet' : 'batch does not contain the complete compatible combination' }, batch: artifacts.manifest.batch, manifestSha256: artifacts.hash, sourceSha256: artifacts.manifest.source.sha256,
      startedAt: new Date().toISOString(), finishedAt: '', status: 'failed', tools: { node: process.version, pnpm: expectedPnpm(settings.root), dsh: host },
      platform: target.platform, surface: 'web', contracts: [], environment: [], functions: {}, coverage: [], featureCoverage: [] }
    writeFileSync(path, JSON.stringify(record, null, 2))
    try {
      if (!selected.length) throw new Error('no artifacts applicable to this Web platform')
      if (selected.some(p=>p.client) && !record.requestedSuites.length) throw new Error('select affected UI features with --suite; install-only checks use l4 --manifest')
      const options = { suites: record.requestedSuites, keep: input.keep, artifacts, ...(hostCapabilityCheck ? { hostCapabilityCheck } : {}) }
      const l4 = await runL4({ ...options, skipTarball: false }, settings, report => { record.functions.l4 = report })
      if (l4 !== 0) throw new Error('artifact L4 failed')
      const l4Evidence = readDurable(record.functions.l4, settings.root)
      validateArtifactReport(l4Evidence, 'l4', artifacts, record.startedAt)
      record.functions.l4 = l4Evidence
      record.contracts = artifacts.manifest.packages.map(p => ({ name: p.name, sha256: p.sha256, status: 'passed' }))
      if (input.suites?.length) {
        const l5 = await runL5(options, settings, report => { record.functions.l5 = report })
        if (l5 !== 0) throw new Error('artifact L5 failed')
        const l5Evidence = readDurable(record.functions.l5, settings.root)
        assertL5Report(l5Evidence,record.requestedSuites,record.startedAt)
        record.functions.l5 = l5Evidence
      }
      for (const report of [record.functions.l4, record.functions.l5]) if (report) record.environment.push({ kind: report.kind, cleanup: report.cleanup, steps: ['context', 'profile-init', 'install-artifacts', 'cleanup'] })
      if (combination) {
        const code = await runL6({keep:input.keep,artifacts},settings,report=>{record.integration={status:report.ok?'passed':'failed',report}})
        if(code!==0) throw new Error('artifact L6 failed')
        const l6Evidence = readDurable(record.integration.status === 'not-run' ? undefined : record.integration.report, settings.root)
        assertL6Report(l6Evidence,combination,{host,target,manifestSha256:artifacts.hash,startedAfter:record.startedAt})
        record.integration={status:'passed',report:l6Evidence}
      }
      record.featureCoverage = scopedFeatureCoverage(artifacts,target,record.requestedSuites)
      record.coverage = scopedPackageCoverage(artifacts, target, host, record.requestedSuites)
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


function readDurable(report: {runDir:string} | undefined, root:string): unknown {
  if (!report) throw new Error('missing functional report')
  const path=join(report.runDir,'report.json')
  safeConfigPath(join(root,'.tmp'),path)
  return JSON.parse(readFileSync(path,'utf8'))
}

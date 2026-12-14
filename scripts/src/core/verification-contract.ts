import { assertL6Report, artifactIntegrationMembers } from './l6-contract.js'
import type { L6Report } from './test-contract.js'
import { assertL5Report, readL5Suites, selectedSuiteIds } from './l5-contract.js'
import type { L5Report } from './test-contract.js'
import { repoRoot } from './repo.js'
import { expectedNodeVersion } from './toolchain.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ArtifactSet } from './artifacts.js'
import { assertArtifactsUnchanged } from './artifacts.js'
import { isRecord } from './json.js'
import type { TestReport } from './test-contract.js'
import { platformFromNode, type Target } from './targets.js'

/** Trusted repository policy, never taken from an incoming report. */
interface VerificationPolicy {
  version: 1
  codexPackage: string
  artifactSteps: Record<'l4' | 'l5', string[]>
  requiredTestSteps: Record<'l4' | 'l5', string[]>
  browserChecks: Record<'baseline' | 'fixture', string[]>
  codexBrowserChecks: Record<'baseline' | 'fixture', string[]>
}
/** Reading evidence needs policy data; ordinary CLI startup does not. */
export function readVerificationPolicy(): VerificationPolicy {
  return JSON.parse(readFileSync(join(repoRoot, 'test/contracts/verification-policy.v1.json'), 'utf8')) as VerificationPolicy
}

export interface LegacyVerification {
  version: 1; batch: string; manifestSha256: string; sourceSha256: string
  startedAt: string; finishedAt: string; status: 'passed' | 'failed'; failure?: string
  tools: { node: string; pnpm: string; dsh: string }; platform: string; surface: 'web'
  contracts: { name: string; sha256: string; status: 'passed' }[]
  environment: { kind: string; steps: string[]; cleanup: string }[]
  functions: { l4?: TestReport; l5?: TestReport; browser?: { baseline: unknown; fixture: unknown; codex?: { baseline: unknown; fixture: unknown } } }
  coverage: { name: string; sha256: string; surface: string; platform: string; host: string; status: 'passed' | 'uncovered'; reason: string }[]
}
export interface ScopedVerification extends Omit<LegacyVerification, 'version' | 'functions'> {
  version: 2
  requestedSuites: string[]
  functions: { l4?: TestReport; l5?: L5Report }
  integration: { status: 'not-run'; reason: string } | { status: 'passed' | 'failed'; report: L6Report }
  featureCoverage: { id: string; owner: string; sha256: string; status: 'passed' | 'uncovered' }[]
}
export type Verification = LegacyVerification | ScopedVerification

export function validateArtifactReport(report: unknown, kind: 'l4' | 'l5', set: ArtifactSet, startedAt: string): asserts report is TestReport {
  const expected = readVerificationPolicy().artifactSteps[kind]
  if (!isRecord(report) || report.version !== 1 || report.kind !== kind || report.ok !== true || typeof report.startedAt !== 'string' || report.startedAt < startedAt
    || !Number.isFinite(Date.parse(report.startedAt)) || typeof report.finishedAt !== 'string' || !Number.isFinite(Date.parse(report.finishedAt)) || report.finishedAt < report.startedAt || !Array.isArray(report.steps) || report.steps.length !== expected.length
    || report.steps.some((s, i) => !isRecord(s) || s.name !== expected[i] || s.ok !== true)
    || typeof report.cleanup !== 'string' || !/^(removed|retained --keep)/.test(report.cleanup)) throw new Error(`incomplete/failed artifact ${kind} results`)
  const contract = report.steps.find(s => isRecord(s) && s.name === 'package-contracts')
  if (!isRecord(contract) || typeof contract.detail !== 'string' || !contract.detail.includes(set.hash)) throw new Error('functional report is not bound to artifact hash')
  const installed = report.steps.find(s => isRecord(s) && s.name === 'install-artifacts')
  if (!isRecord(installed) || typeof installed.detail !== 'string') throw new Error('missing installation hash evidence')
  const evidence: unknown = JSON.parse(installed.detail)
  const selected = set.manifest.packages.filter(p => p.surfaces.includes('web') && p.platforms.includes(platformFromNode(report.platform as string)))
  if (!Array.isArray(evidence) || evidence.length !== selected.length || selected.some(p => evidence.filter(e => isRecord(e) && e.name === p.name && e.sha256 === p.sha256 && typeof e.actual === 'string').length !== 1)) throw new Error('incomplete installation hash evidence')
  if (kind === 'l4') {
    const step = report.steps.find(s => isRecord(s) && s.name === 'host-capabilities')
    const results: unknown = isRecord(step) && typeof step.detail === 'string' ? JSON.parse(step.detail) : null
    const hosts = selected.filter(p => !p.client)
    if (!Array.isArray(results) || results.length !== hosts.length || hosts.some(p => results.filter(r => isRecord(r)
      && r.name === p.name && r.sha256 === p.sha256 && r.status === 'passed' && typeof r.adapter === 'string' && r.adapter.length > 0
      && Array.isArray(r.checks) && r.checks.length > 0 && new Set(r.checks).size === r.checks.length && r.checks.every((c: unknown) => typeof c === 'string' && c.length > 0)).length !== 1)) throw new Error('incomplete Host capability evidence')
  }
}
/** Historical v1 evidence retains its Node 24 policy, never the current toolchain pin. */
export function validateLegacyVerification(set: ArtifactSet, value: unknown, target: Target, host: string, names: readonly string[]): asserts value is LegacyVerification {
  assertArtifactsUnchanged(set)
  if (!isRecord(value) || value.version !== 1 || value.status !== 'passed' || value.batch !== set.manifest.batch || value.manifestSha256 !== set.hash || value.sourceSha256 !== set.manifest.source.sha256
    || typeof value.startedAt !== 'string' || typeof value.finishedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt)) || Date.parse(value.finishedAt) < Date.parse(value.startedAt) || !Number.isFinite(Date.parse(value.finishedAt))
    || !isRecord(value.tools) || typeof value.tools.node !== 'string' || !/^v24\./.test(value.tools.node) || value.tools.pnpm !== set.manifest.tools.pnpm || value.tools.dsh !== host
    || value.surface !== target.surface || value.platform !== target.platform || !Array.isArray(value.coverage) || !Array.isArray(value.contracts) || !Array.isArray(value.environment) || !isRecord(value.functions)) throw new Error('missing, stale, future or incompatible artifact verification')
  const contracts = value.contracts, environment = value.environment
  if (contracts.length !== set.manifest.packages.length || set.manifest.packages.some(p => contracts.filter((c: unknown) => isRecord(c) && c.name === p.name && c.sha256 === p.sha256 && c.status === 'passed').length !== 1)) throw new Error('incomplete package contract results')
  validateArtifactReport(value.functions.l4, 'l4', set, value.startedAt)
  const policy = readVerificationPolicy()
  const kinds = ['l4']
  if (set.manifest.packages.some(p => p.client && p.surfaces.includes('web') && p.platforms.includes(target.platform))) {
    kinds.push('l5'); validateArtifactReport(value.functions.l5, 'l5', set, value.startedAt)
    const browser = value.functions.browser
    for (const mode of ['baseline', 'fixture'] as const) {
      const expected = policy.browserChecks[mode]
      const results: unknown = isRecord(browser) ? browser[mode] : undefined
      if (!Array.isArray(results) || results.length !== expected.length || results.some((r, i) => !isRecord(r) || r.name !== expected[i] || r.ok !== true)) throw new Error('incomplete artifact browser evidence')
    }
    if (set.manifest.packages.some(p => p.name === policy.codexPackage && p.surfaces.includes('web') && p.platforms.includes(target.platform))) {
      const codex = isRecord(browser) && isRecord(browser.codex) ? browser.codex : undefined
      for (const mode of ['baseline', 'fixture'] as const) {
        const result: unknown = codex?.[mode]
        if (!isRecord(result) || result.passed !== true || result.mode !== mode
          || JSON.stringify(result.checks) !== JSON.stringify(policy.codexBrowserChecks[mode])) throw new Error(`incomplete Codex ${mode} browser evidence`)
      }
    }
  }
  if (environment.length !== kinds.length || kinds.some(kind => environment.filter((e: unknown) => isRecord(e) && e.kind === kind && typeof e.cleanup === 'string' && /^(removed|retained --keep)/.test(e.cleanup) && JSON.stringify(e.steps) === JSON.stringify(['context', 'profile-init', 'install-artifacts', 'cleanup'])).length !== 1)) throw new Error('incomplete artifact environment evidence')
  for (const report of [value.functions.l4, value.functions.l5]) if (isRecord(report)
    && (platformFromNode(String(report.platform)) !== target.platform || report.node !== value.tools.node || typeof report.finishedAt !== 'string' || report.finishedAt > value.finishedAt)) throw new Error('functional evidence platform/tool/time mismatch')
  const coverage = value.coverage
  const scopes = set.manifest.packages.flatMap(p => p.surfaces.flatMap(surface => p.platforms.map(platform => ({ name: p.name, sha256: p.sha256, surface, platform }))))
  if (coverage.length !== scopes.length || scopes.some(scope => coverage.filter(c => isRecord(c) && c.name === scope.name && c.sha256 === scope.sha256 && c.surface === scope.surface && c.platform === scope.platform && c.host === host
    && c.status === (scope.surface === 'web' && scope.platform === target.platform ? 'passed' : 'uncovered') && typeof c.reason === 'string' && c.reason.length > 0).length !== 1)) throw new Error('incomplete or incorrectly claimed coverage')
  for (const name of names) {
    const pkg = set.manifest.packages.find(p => p.name === name)
    if (!pkg || !pkg.surfaces.includes(target.surface) || !pkg.platforms.includes(target.platform)
      || value.coverage.filter((c: unknown) => isRecord(c) && c.name === name && c.sha256 === pkg.sha256 && c.surface === target.surface && c.platform === target.platform && c.host === host && c.status === 'passed').length !== 1) throw new Error(`uncovered artifact target/host: ${name} ${target.surface}/${target.platform} ${host}`)
  }
}
export function verificationPath(set: ArtifactSet, platform: string): string { return join(set.root, 'dist/verification', set.manifest.batch, `web-${platform}.json`) }
export function readVerification(set: ArtifactSet, target: Target, host: string, names: readonly string[]): ScopedVerification {
  const value: unknown = JSON.parse(readFileSync(verificationPath(set, target.platform), 'utf8'))
  validateVerification(set, value, target, host, names); return value
}

/** Package completeness is derived from policy, separately from selected features. */
export function scopedPackageCoverage(set: ArtifactSet, target: Target, host: string, ids: readonly string[]): ScopedVerification['coverage'] {
  const definitions = readL5Suites()
  return set.manifest.packages.flatMap(pkg => pkg.surfaces.flatMap(surface => pkg.platforms.map(platform => {
    const required = Object.entries(definitions).filter(([, d]) => d.owner === pkg.name).map(([id]) => id)
    const complete = !pkg.client || (required.length > 0 && required.every(id => ids.includes(id)))
    const passed = surface === target.surface && platform === target.platform && complete
    return { name: pkg.name, sha256: pkg.sha256, surface, platform, host, status: passed ? 'passed' as const : 'uncovered' as const,
      reason: passed ? 'package contracts, L4 and all required package features' : 'not executed for target/platform or required features omitted' }
  })))
}
/** Bind the persisted L5 report and the actual installation to the selected package bytes. */
export function assertFixedL5Report(set: ArtifactSet, report: unknown, ids: string[], startedAfter: string, target: Target): asserts report is L5Report {
  assertL5Report(report, ids, startedAfter)
  if (report.manifestSha256 !== set.hash) throw new Error('L5 manifest hash mismatch')
  for (const suite of report.suites) {
    const owner = set.manifest.packages.find(p => p.name === suite.owner && p.surfaces.includes(target.surface) && p.platforms.includes(target.platform))
    if (!owner || owner.sha256 !== suite.ownerSha256 || owner.version !== suite.ownerVersion) throw new Error('L5 owner hash/version mismatch')
    if (!suite.report.steps.some(s => s.name === 'package-contracts' && s.detail?.includes(set.hash))) throw new Error('L5 contract evidence is not bound to manifest')
    const install = suite.report.steps.find(s => s.name === 'install-owner')
    const hashes: unknown = JSON.parse(install?.detail ?? 'null')
    if (!Array.isArray(hashes) || hashes.length !== 1 || !isRecord(hashes[0]) || hashes[0].name !== owner.name || hashes[0].sha256 !== owner.sha256 || typeof hashes[0].actual !== 'string') throw new Error('L5 owner installation hash mismatch')
  }
}
function validateScopedVerification(set: ArtifactSet, value: Record<string, unknown>, target: Target, host: string, names: readonly string[]): asserts value is Record<string, unknown> & ScopedVerification {
  if (value.status !== 'passed' || value.batch !== set.manifest.batch || value.manifestSha256 !== set.hash || value.sourceSha256 !== set.manifest.source.sha256
    || typeof value.startedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt)) || typeof value.finishedAt !== 'string' || !Number.isFinite(Date.parse(value.finishedAt)) || value.finishedAt < value.startedAt
    || !isRecord(value.tools) || value.tools.node !== `v${expectedNodeVersion}` || value.tools.node !== set.manifest.tools.node
    || value.tools.pnpm !== set.manifest.tools.pnpm || value.tools.dsh !== host
    || value.surface !== target.surface || value.platform !== target.platform || !Array.isArray(value.requestedSuites) || !value.requestedSuites.every((id): id is string => typeof id === 'string')
    || !isRecord(value.functions) || !Array.isArray(value.contracts) || !Array.isArray(value.environment) || !isRecord(value.integration)) throw new Error('incomplete or incompatible scoped artifact verification')
  if (set.manifest.tools.dsh !== undefined && set.manifest.tools.dsh !== host) throw new Error('fixed batch host mismatch')
  const definitions = readL5Suites(), ids = value.requestedSuites
  if (ids.length && JSON.stringify(selectedSuiteIds(ids)) !== JSON.stringify(ids)) throw new Error('duplicate requested L5 suites')
  const applicable = set.manifest.packages.filter(p => p.surfaces.includes(target.surface) && p.platforms.includes(target.platform))
  if (applicable.some(p=>p.client) && !ids.length) throw new Error('UI artifacts require an explicitly selected L5 suite')
  if (ids.some(id => !applicable.some(p => p.name === definitions[id]?.owner))) throw new Error('feature owner missing from artifact target')
  if (value.contracts.length !== set.manifest.packages.length || set.manifest.packages.some(p => (value.contracts as unknown[]).filter(v => isRecord(v) && v.name === p.name && v.sha256 === p.sha256 && v.status === 'passed').length !== 1)) throw new Error('incomplete package contracts')
  validateArtifactReport(value.functions.l4, 'l4', set, value.startedAt)
  if (ids.length) {
    assertFixedL5Report(set, value.functions.l5, ids, value.startedAt, target)
  } else if (value.functions.l5 !== undefined) throw new Error('unrequested L5 evidence')
  const summaries = [value.functions.l4, value.functions.l5].flatMap(r => r ? [{ kind: r.kind, cleanup: r.cleanup, steps: ['context', 'profile-init', 'install-artifacts', 'cleanup'] }] : [])
  if (JSON.stringify(value.environment) !== JSON.stringify(summaries)) throw new Error('incomplete scoped environment evidence')
  const combination = artifactIntegrationMembers(set,target)
  if (combination) {
    if (value.integration.status !== 'passed' || set.manifest.tools.dsh !== host) throw new Error('complete batch requires exact-host L6 evidence')
    assertL6Report(value.integration.report, combination, {host,target,manifestSha256:set.hash,startedAfter:value.startedAt})
    if (value.integration.report.finishedAt > value.finishedAt || value.integration.report.node !== value.tools.node) throw new Error('L6 evidence tool/time mismatch')
  } else if (value.integration.status !== 'not-run' || typeof value.integration.reason !== 'string' || !value.integration.reason) throw new Error('partial batch cannot claim combination coverage')
  if (JSON.stringify(value.featureCoverage) !== JSON.stringify(scopedFeatureCoverage(set,target,ids))) throw new Error('incorrect feature coverage')
  for (const report of [value.functions.l4, value.functions.l5]) if (isRecord(report) && (platformFromNode(String(report.platform)) !== target.platform || report.node !== value.tools.node || typeof report.finishedAt !== 'string' || report.finishedAt > value.finishedAt)) throw new Error('functional tool/platform/time mismatch')
  if (JSON.stringify(value.coverage) !== JSON.stringify(scopedPackageCoverage(set, target, host, ids))) throw new Error('incorrect package feature coverage')
  for (const name of names) if (!(value.coverage as ScopedVerification['coverage']).some(c => c.name === name && c.surface === target.surface && c.platform === target.platform && c.status === 'passed')) throw new Error(`uncovered artifact package features: ${name}`)
}

export function scopedFeatureCoverage(set: ArtifactSet, target: Target, ids: readonly string[]): ScopedVerification['featureCoverage'] {
  return Object.entries(readL5Suites()).flatMap(([id,d]) => {
    const owner = set.manifest.packages.find(p=>p.name===d.owner && p.surfaces.includes(target.surface) && p.platforms.includes(target.platform))
    return owner ? [{id,owner:owner.name,sha256:owner.sha256,status:ids.includes(id)?'passed' as const:'uncovered' as const}] : []
  })
}
/** Current acceptance never upgrades a legacy report into new feature/combination coverage. */
export function validateVerification(set: ArtifactSet, value: unknown, target: Target, host: string, names: readonly string[]): asserts value is ScopedVerification {
  assertArtifactsUnchanged(set)
  if (!isRecord(value) || value.version !== 2) throw new Error('legacy/future verification cannot prove current feature or integration coverage')
  validateScopedVerification(set,value,target,host,names)
}

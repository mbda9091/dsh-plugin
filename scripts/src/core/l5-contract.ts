import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from './repo.js'
import { expectedNodeVersion } from './toolchain.js'
import { isRecord } from './json.js'
import type { L5Report, L5SuiteDefinition } from './test-contract.js'

/** Trusted repository policy; incoming reports never define their own requirements. */
export function readL5Suites(): Record<string, L5SuiteDefinition> {
  return (JSON.parse(readFileSync(join(repoRoot, 'test/contracts/l5-suites.v2.json'), 'utf8')) as { suites: Record<string, L5SuiteDefinition> }).suites
}
export function selectedSuiteIds(ids: readonly string[]): string[] {
  const selected = [...new Set(ids)]
  if (!selected.length) throw new Error('select an L5 feature with --suite; use l5 --list')
  const definitions = readL5Suites()
  for (const id of selected) if (!Object.hasOwn(definitions, id)) throw new Error(`unknown L5 suite: ${id}; use l5 --list`)
  return selected
}
export function assertSuiteBrowser(value: unknown, definition: L5SuiteDefinition, mode: 'baseline' | 'fixture'): void {
  const expected = definition[mode]
  if (definition.format === 'named') {
    if (!isRecord(value) || value.passed !== true || value.mode !== mode || JSON.stringify(value.checks) !== JSON.stringify(expected)) throw new Error(`incomplete ${definition.plugin} ${mode} browser evidence`)
  } else if (!Array.isArray(value) || value.length !== expected.length || value.some((v, i) => !isRecord(v) || v.name !== expected[i] || v.ok !== true)) {
    throw new Error(`incomplete ${definition.plugin} ${mode} browser evidence`)
  }
}
export function assertL5Report(value: unknown, requested: readonly string[], startedAfter?: string): asserts value is L5Report {
  const expected = selectedSuiteIds(requested), policy = readL5Suites()
  if (expected.length !== requested.length) throw new Error('duplicate requested L5 suites')
  if (!isRecord(value) || value.version !== 2 || value.kind !== 'l5' || value.ok !== true
    || JSON.stringify(value.requestedSuites) !== JSON.stringify(requested) || !Array.isArray(value.suites) || value.suites.length !== expected.length
    || value.node !== `v${expectedNodeVersion}` || typeof value.platform !== 'string' || typeof value.runDir !== 'string'
    || typeof value.startedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt)) || (startedAfter !== undefined && value.startedAt < startedAfter)
    || typeof value.finishedAt !== 'string' || !Number.isFinite(Date.parse(value.finishedAt)) || value.finishedAt < value.startedAt
    || typeof value.cleanup !== 'string' || !/^(removed|retained --keep)/.test(value.cleanup)) throw new Error('incomplete or failed L5 feature report')
  const homes = new Set<string>()
  for (const [index, id] of expected.entries()) {
    const suite: unknown = value.suites[index], definition = policy[id]!
    if (!isRecord(suite) || suite.id !== id || suite.owner !== definition.owner || typeof suite.ownerVersion !== 'string' || suite.ownerVersion.length === 0
      || !isRecord(suite.report) || suite.report.version !== 1 || suite.report.kind !== 'l5-suite' || suite.report.ok !== true
      || typeof suite.report.home !== 'string' || homes.has(suite.report.home) || suite.report.platform !== value.platform || suite.report.node !== value.node
      || typeof suite.report.startedAt !== 'string' || !Number.isFinite(Date.parse(suite.report.startedAt)) || suite.report.startedAt < value.startedAt || typeof suite.report.finishedAt !== 'string' || !Number.isFinite(Date.parse(suite.report.finishedAt)) || suite.report.finishedAt < suite.report.startedAt || suite.report.finishedAt > value.finishedAt
      || typeof suite.report.cleanup !== 'string' || !/^(removed|retained --keep)/.test(suite.report.cleanup)
      || !Array.isArray(suite.report.steps) || !isRecord(suite.browser)) throw new Error(`invalid L5 suite evidence: ${id}`)
    if (JSON.stringify(suite.installedBundles) !== JSON.stringify([definition.owner, ...definition.fixtureNames].sort())) throw new Error(`unexpected L5 profile bundles: ${id}`)
    homes.add(suite.report.home)
    const steps = ['context', value.manifestSha256 ? 'package-contracts' : 'build', ...(definition.compileBrowser ? ['compile-browser'] : []), 'prerequisites', 'profile-init', 'baseline', 'install-owner', 'fixture', 'cleanup']
    if (suite.report.steps.length !== steps.length || suite.report.steps.some((v, i) => !isRecord(v) || v.name !== steps[i] || v.ok !== true)) throw new Error(`incomplete L5 steps: ${id}`)
    for (const mode of ['baseline', 'fixture'] as const) assertSuiteBrowser(suite.browser[mode], definition, mode)
    if (!Array.isArray(suite.installed) || JSON.stringify(suite.installed) !== JSON.stringify([definition.owner, ...definition.fixtures])) throw new Error(`unexpected L5 installation scope: ${id}`)
  }
}

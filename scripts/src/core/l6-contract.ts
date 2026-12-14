import { discoverPlugins } from './plugins.js'
import { isTargetCompatible } from './targets.js'
import type { ArtifactSet } from './artifacts.js'
import { platformFromNode } from './targets.js'
import type { Target } from './targets.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from './repo.js'
import { expectedNodeVersion } from './toolchain.js'
import { isRecord } from './json.js'
import type { IntegrationMember, IntegrationScenario, L6Report } from './test-contract.js'

interface IntegrationPolicy { scenarios: Record<string, IntegrationScenario>; fixtures: { name: string; path: string; requires: string[] }[] }
function policy(): IntegrationPolicy { return JSON.parse(readFileSync(join(repoRoot, 'test/contracts/l6-scenarios.v2.json'), 'utf8')) as IntegrationPolicy }
export function readIntegrationScenarios() { return policy().scenarios }
export function integrationFixtures(names: readonly string[]) { return policy().fixtures.filter(f => f.requires.every(name => names.includes(name))) }
export interface L6Expectation { host: string; target: Target; manifestSha256?: string; startedAfter?: string }
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** One shared browser story with observed state, not just labels copied from a registry. */
export function assertL6Browser(value: unknown, members: readonly IntegrationMember[]): void {
  const names = members.map(m => m.name), definitions = Object.entries(readIntegrationScenarios())
  if (!isRecord(value) || value.version !== 2 || value.kind !== 'l6-browser' || value.passed !== true || !same(value.members, names)
    || !Array.isArray(value.scenarios) || value.scenarios.length !== definitions.length || !Array.isArray(value.errors) || value.errors.length) throw new Error('incomplete L6 browser report')
  let mainSession: string | undefined
  for (const [index, [id, d]] of definitions.entries()) {
    const result: unknown = value.scenarios[index], applicable = d.requires.every(name => names.includes(name))
    if (!isRecord(result) || result.id !== id || result.status !== (applicable ? 'passed' : 'not-applicable')
      || !same(result.checks, applicable ? d.checks : []) || (!applicable && !text(result.reason))) throw new Error(`invalid L6 scenario: ${id}`)
    if (!applicable) continue
    const e = result.evidence
    if (!isRecord(e)) throw new Error(`missing L6 evidence: ${id}`)
    if (id === 'I1') {
      if (!same(e.clientModules, members.filter(m => m.client).map(m => m.name)) || !same(e.members, names) || (names.includes('@mbda9091/notify-web') && !text(e.sessionId))) throw new Error('invalid L6 client evidence')
      if (text(e.sessionId)) mainSession = e.sessionId
    } else if (id === 'I2') {
      if (!text(e.sessionId) || e.sessionId !== mainSession || !text(e.quotaText) || !e.quotaText.includes('72%') || !text(e.approvalTag) || !e.approvalTag.includes(e.sessionId)
        || !text(e.completionTag) || !e.completionTag.includes(e.sessionId) || e.quotaHidden !== true) throw new Error('invalid L6 shared-session evidence')
    } else if (id === 'I3') {
      if (!text(e.sessionId) || e.reload !== true || e.notificationLocale !== 'zh' || e.notificationTitle !== '需要确认权限' || !Array.isArray(e.themes) || e.themes.length !== 2) throw new Error('invalid L6 shared UI evidence')
      const themes = e.themes
      if (themes.some((v,i) => !isRecord(v) || v.theme !== ['light','dark'][i] || !text(v.quotaColor) || !text(v.fixtureColor))
        || new Set(themes.map(v => (v as Record<string, unknown>).quotaColor)).size !== 2 || new Set(themes.map(v => (v as Record<string, unknown>).fixtureColor)).size !== 2) throw new Error('L6 did not observe theme changes')
    } else if (id === 'I4') {
      const required = ['scoped-persona','scoped-context','ordinary-mode-unchanged','subagent-excluded','blank-mode-switch-in-and-out']
      if (!text(e.roleSessionId) || !text(e.ordinarySessionId) || e.roleSessionId === e.ordinarySessionId || e.roleScoped !== true || e.ordinaryScoped !== false
        || !text(e.modelLabel) || e.quotaVisible !== names.includes('@mbda9091/codex-login') || !text(e.approvalTag) || !e.approvalTag.includes(e.roleSessionId)
        || !Array.isArray(e.scopeChecks) || required.some(id => !(e.scopeChecks as unknown[]).includes(id))) throw new Error('invalid L6 role-scope evidence')
    }
  }
}
export function assertL6Report(value: unknown, members: readonly IntegrationMember[], expected: L6Expectation): asserts value is L6Report {
  const names = members.map(m => m.name), fixtures = integrationFixtures(names).map(f => f.name).sort()
  if (!names.length || new Set(names).size !== names.length) throw new Error('invalid expected L6 roster')
  if (!isRecord(value) || value.version !== 2 || value.kind !== 'l6' || value.ok !== true || !text(value.runDir) || !same(value.members, members) || !same(value.installedMembers, names)
    || !same(value.installedFixtures, fixtures) || !same(value.installedBundles, [...names, ...fixtures].sort()) || value.host !== expected.host || !same(value.target, expected.target)
    || value.manifestSha256 !== expected.manifestSha256 || typeof value.startedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt)) || (expected.startedAfter && value.startedAt < expected.startedAfter)
    || typeof value.finishedAt !== 'string' || !Number.isFinite(Date.parse(value.finishedAt)) || value.finishedAt < value.startedAt
    || value.node !== `v${expectedNodeVersion}` || typeof value.platform !== 'string' || platformFromNode(value.platform) !== expected.target.platform
    || !isRecord(value.lifecycle) || value.lifecycle.version !== 1 || value.lifecycle.kind !== 'l6' || value.lifecycle.ok !== true || value.lifecycle.terminal === true || !text(value.lifecycle.home)
    || value.lifecycle.runDir !== value.runDir || value.lifecycle.platform !== value.platform || value.lifecycle.node !== value.node
    || typeof value.lifecycle.startedAt !== 'string' || !Number.isFinite(Date.parse(value.lifecycle.startedAt)) || value.lifecycle.startedAt < value.startedAt
    || typeof value.lifecycle.finishedAt !== 'string' || !Number.isFinite(Date.parse(value.lifecycle.finishedAt)) || value.lifecycle.finishedAt < value.lifecycle.startedAt || value.lifecycle.finishedAt > value.finishedAt
    || !Array.isArray(value.lifecycle.steps) || typeof value.cleanup !== 'string' || !/^(removed|retained --keep)/.test(value.cleanup) || value.lifecycle.cleanup !== value.cleanup) throw new Error('incomplete or failed L6 combination report')
  const steps = ['context', expected.manifestSha256 ? 'package-contracts' : 'build', 'prerequisites', 'profile-init', 'install-all', 'composition', 'integration', 'cleanup']
  if (value.lifecycle.steps.length !== steps.length || value.lifecycle.steps.some((s,i) => !isRecord(s) || s.name !== steps[i] || s.ok !== true)) throw new Error('incomplete L6 lifecycle')
  const install = value.lifecycle.steps.find(s => isRecord(s) && s.name === 'install-all')
  const installed: unknown = isRecord(install) && typeof install.detail === 'string' ? JSON.parse(install.detail) : null
  if (expected.manifestSha256) {
    if (!value.lifecycle.steps.some(s => isRecord(s) && s.name === 'package-contracts' && text(s.detail) && s.detail.includes(expected.manifestSha256!))) throw new Error('L6 contract hash mismatch')
    if (!Array.isArray(installed) || installed.length !== members.length || members.some(m => installed.filter(v => isRecord(v) && v.name === m.name && v.sha256 === m.sha256 && text(v.actual)).length !== 1)) throw new Error('L6 installation hash mismatch')
  } else if (!same(installed, names)) throw new Error('L6 source installation scope mismatch')
  assertL6Browser(value.browser, members)
}

/** Independent expected roster from repository-owned manifests, never report fields. */
export function compatibleIntegrationMembers(target: Target, root = repoRoot): IntegrationMember[] {
  return discoverPlugins(root).filter(p => isTargetCompatible(p, target)).map(p => ({ name: p.packageName, version: p.version, client: p.dsh.client !== undefined })).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}
export function artifactIntegrationMembers(set: ArtifactSet, target: Target, root = repoRoot): IntegrationMember[] | undefined {
  const expected = compatibleIntegrationMembers(target, root)
  if (!expected.length) return undefined
  const result: IntegrationMember[] = []
  for (const member of expected) {
    const pkg = set.manifest.packages.find(p => p.name === member.name && isTargetCompatible(p,target))
    if (!pkg) return undefined
    result.push({ name: pkg.name, version: pkg.version, client: pkg.client, sha256: pkg.sha256 })
  }
  return result
}

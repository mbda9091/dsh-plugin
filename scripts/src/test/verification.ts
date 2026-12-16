import { join } from 'node:path'
import { readJson } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'

export type Scope = { all: boolean; repo: string[]; unit: string[]; real: string[] }
export type Check = { owner: string; id: string; status: 'passed' | 'failed' | 'not-run'; error?: string }
export type Report = {
  version: 3; status: 'passed' | 'failed' | 'not-applicable'
  startedAt: string; finishedAt: string; platform: 'linux' | 'mac'; node: string; dsh?: string
  scope: Scope
  artifact?: { batch: string; manifestSha256: string; packages: { name: string; version: string; sha256: string }[] }
  checks: Check[]; diagnostics?: string
}

export const repoChecks = ['init', 'build', 'install', 'test', 'shared']
type BrowserSuite = { plugin: string; fixtures: string[]; entry: string; checks: string[] }
export function browserSuites(id: string) {
  const suites = readJson(join(repoRoot, 'test/contracts/browser.json')) as BrowserSuite[]
  return suites.filter(suite => suite.plugin === id)
}
export const hasBrowser = (id: string) => browserSuites(id).length > 0
export const supportsReal = (id: string, client: boolean) => client ? hasBrowser(id) : id === 'role-agent'

/** Derive the requirements independently of the report or the browser output. */
export function plannedChecks(scope: Scope): Check[] {
  const { all, repo, unit, real } = scope
  if (typeof all !== 'boolean' || [repo, unit, real].some(list => !Array.isArray(list) || new Set(list).size !== list.length ||
    list.some(id => typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))) ||
    repo.some(id => !repoChecks.includes(id)) || unit.includes('repo') || real.some(id => !unit.includes(id)) ||
    (all && (!real.length || repo.length !== repoChecks.length))) throw new Error('invalid verification scope')
  if (!unit.length && !repo.length) return []
  const checks: Check[] = []
  function add(owner: string, id: string) {
    if (checks.some(c => c.owner === owner && c.id === id)) throw new Error(`duplicate check ${owner}/${id}`)
    checks.push({ owner, id, status: 'not-run' })
  }
  for (const id of unit) add(id, 'type-check')
  for (const id of unit) add(id, 'build')
  add('repo', 'type-check')
  for (const id of repo) add('repo', id)
  for (const id of unit) add(id, 'unit')
  if (real.length) {
    for (const id of ['pack', 'register', 'install', 'start']) add('repo', `real-${id}`)
    for (const owner of real) add(owner, 'load')
    for (const owner of real) add(owner, 'host')
    for (const owner of real) for (const suite of browserSuites(owner)) {
      if (!suite.checks.length) throw new Error(`empty browser checks for ${owner}`)
      for (const id of suite.checks) add(owner, id)
    }
    if (all) for (const id of integrationChecks) add('repo', id)
    add('repo', 'verify-artifacts')
  }
  for (const group of publicRealGroups(scope)) add('repo', `environment-${group}`)
  add('repo', 'cleanup')
  return checks
}

export const integrationChecks = ['I1', 'I2', 'I3', 'I4']
export function publicRealGroups(scope: Scope) {
  return scope.repo.filter(group => group !== 'shared' && (group !== 'build' || scope.real.length))
}

export function assertChecks(expected: Check[], actual: Check[]): void {
  if (!Array.isArray(actual) || expected.length !== actual.length) throw new Error('incomplete verification checks')
  const missing = new Set(expected.map(c => `${c.owner}/${c.id}`))
  for (const c of actual) {
    if (typeof c.owner !== 'string' || typeof c.id !== 'string' || c.owner.includes('/') || c.status !== 'passed' ||
        c.error !== undefined || !missing.delete(`${c.owner}/${c.id}`)) throw new Error(`unexpected, duplicate or incomplete check: ${c.owner}/${c.id}`)
  }
  if (missing.size) throw new Error(`missing checks: ${[...missing].join(', ')}`)
}

export function assertComplete(report: Report): void {
  const expected = plannedChecks(report.scope)
  if (report.status !== (expected.length ? 'passed' : 'not-applicable')) throw new Error('verification status does not match scope')
  assertChecks(expected, report.checks)
}

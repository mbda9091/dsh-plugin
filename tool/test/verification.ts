import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { safeConfigPath } from '../shared/fs-safety.js'
import { isRecord, readJson } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'

export type Scope = { all: boolean; repo: string[]; unit: string[]; real: string[] }
export type Check = { owner: string; id: string; status: 'passed' | 'failed' | 'not-run'; error?: string }
export type Report = {
  version: 3; status: 'passed' | 'failed' | 'not-applicable'
  startedAt: string; finishedAt: string; platform: 'linux' | 'mac'; node: string; dsh?: string
  scope: Scope
  artifact?: { batch: string; manifestSha256: string; packages: { name: string; version: string; sha256: string }[] }
  checks: Check[]; diagnostics?: string; runErrors?: string[]
}

export const repoChecks = ['init', 'build', 'install', 'test', 'shared']
const identifier = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export function hostEntry(id: string) {
  if (!identifier.test(id)) throw new Error(`invalid plugin ID: ${id}`)
  return `test/plugins/${id}/real/host.ts`
}

function file(root: string, path: string) {
  const absolute = join(root, path)
  safeConfigPath(root, absolute)
  return statSync(absolute, { throwIfNoEntry: false })?.isFile()
}

export function fixturePath(id: string, path: string, root = repoRoot) {
  if (typeof path !== 'string' || !(path.startsWith(`test/plugins/${id}/fixtures/`) || path.startsWith('test/fixtures/')) ||
      !path.split('/').every(part => identifier.test(part)) || !file(root, `${path}/package.json`)) {
    throw new Error(`invalid fixture for ${id}: ${path}`)
  }
  return path
}

function checkIds(value: unknown, owner: string): string[] {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !/^[\w-]+$/.test(id)) ||
      new Set(value).size !== value.length) throw new Error(`invalid or duplicate checks for ${owner}`)
  return value
}

function readSuites(id: string, root: string) {
  const directory = `test/plugins/${id}/real`, path = `${directory}/cases.json`
  if (!file(root, hostEntry(id))) throw new Error(`unsupported verification target: missing Host for ${id}`)
  if (!existsSync(join(root, path))) return []
  if (!file(root, path)) throw new Error(`invalid browser manifest: ${path}`)
  const groups = readJson(join(root, path))
  if (!Array.isArray(groups) || !groups.length) throw new Error(`empty browser manifest for ${id}`)
  return groups.map(group => {
    if (!isRecord(group) || Object.keys(group).some(key => !['entry', 'fixtures', 'checks', 'requiresEmptySession'].includes(key)) ||
        typeof group.entry !== 'string' || !/^[\w-]+\.(ts|mjs)$/.test(group.entry) || group.entry === 'host.ts' ||
        !file(root, `${directory}/${group.entry}`) || (group.fixtures !== undefined && !Array.isArray(group.fixtures)) ||
        (group.requiresEmptySession !== undefined && typeof group.requiresEmptySession !== 'boolean')) throw new Error(`invalid browser suite for ${id}`)
    return { plugin: id, entry: `${directory}/${group.entry}`, checks: checkIds(group.checks, id),
      fixtures: (group.fixtures ?? []).map((path: string) => fixturePath(id, path, root)), requiresEmptySession: group.requiresEmptySession === true }
  })
}

export function browserSuites(id: string) { return readSuites(id, repoRoot) }
export const hasBrowser = (id: string) => browserSuites(id).length > 0
export const supportsReal = (id: string, client: boolean) => client === hasBrowser(id)

export function browserPlan(ids: string[], root = repoRoot) {
  const suites = ids.flatMap(id => {
    const groups = readSuites(id, root)
    const pkg = readJson(join(root, 'plugins', id, 'package.json'))
    if (!isRecord(pkg) || !isRecord(pkg.dsh) || !!pkg.dsh.client !== !!groups.length) throw new Error(`browser coverage mismatch for ${id}`)
    return groups
  })
  if (suites.filter(group => group.requiresEmptySession).length > 1) throw new Error('multiple groups require an empty session')
  return suites.sort((a, b) => Number(b.requiresEmptySession) - Number(a.requiresEmptySession))
}

/** Derive the requirements independently of the report or the browser output. */
export function plannedChecks(scope: Scope): Check[] {
  const { all, repo, unit, real } = scope
  if (typeof all !== 'boolean' || [repo, unit, real].some(list => !Array.isArray(list) || new Set(list).size !== list.length ||
    list.some(id => typeof id !== 'string' || !identifier.test(id))) ||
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
    for (const suite of browserPlan(real)) for (const id of suite.checks) add(suite.plugin, id)
    if (all) for (const id of integrationChecks()) add('repo', id)
    add('repo', 'verify-artifacts')
  }
  for (const group of publicRealGroups(scope)) add('repo', `environment-${group}`)
  add('repo', 'cleanup')
  return checks
}

export function integrationChecks() {
  return checkIds(readJson(join(repoRoot, 'test/integration/cases.json')), 'repo')
}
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
  if (report.runErrors !== undefined) throw new Error('successful verification cannot contain run errors')
  const expected = plannedChecks(report.scope)
  if (report.status !== (expected.length ? 'passed' : 'not-applicable')) throw new Error('verification status does not match scope')
  assertChecks(expected, report.checks)
}

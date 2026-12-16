import { existsSync, globSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { runToTemporaryFiles } from '../shared/exec.js'
import { isRecord, readJson } from '../shared/json.js'
import { discoverPlugins, type Plugin } from '../repo/plugins.js'
import { hasUpgrade, lockImpact } from './scope-dependencies.js'
import { isTargetCompatible, resolveTarget } from '../repo/targets.js'
import { hasBrowser, repoChecks, type Scope } from './verification.js'

export { repoChecks }

/** One classification for both change selection and repository test discovery. */
export function commonGroup(path: string): string {
  const [, , flow, area] = path.split('/')
  if (flow === 'build' || flow === 'pack') return 'build'
  if (flow === 'dev' || flow === 'install') return 'install'
  if (flow === 'test') return 'test'
  if (flow === 'repo') {
    if (area === 'real' || area === 'init') return 'init'
    if (area === 'shared' || area === 'build') return area
  }
  throw new Error(`unknown tool test path: ${path}`)
}

// Old paths occur on the deleted side of a cross-layout diff, never in discovery.
function legacyGroup(path: string): string {
  const name = posix.basename(path)
  if (/^(git-hooks|tools)\./.test(name)) return 'init'
  if (/^workspace-edges\./.test(name)) return 'shared'
  if (/install|profile|target|development|web-launcher/.test(name)) return 'install'
  if (/pack|build|contract|artifacts/.test(name)) return 'build'
  return 'test'
}

export function needsPluginOutputs(path: string): boolean {
  return /^(plugin-target-guard|target-environment|contracts|l4-retention)\.test\.ts$/.test(posix.basename(path))
}

function available(plugins: Plugin[]) {
  const target = resolveTarget({ surface: 'web' })
  return plugins.filter(plugin => isTargetCompatible(plugin, target)).map(plugin => plugin.dirName)
}
export function fullScope(root: string): Scope {
  const plugins = discoverPlugins(root)
  return { all: true, repo: [...repoChecks], unit: plugins.map(plugin => plugin.dirName), real: available(plugins) }
}
export function needsBrowser(root: string, scope: Scope): boolean {
  return scope.all || discoverPlugins(root).some(p => scope.real.includes(p.dirName) && (!!p.dsh.client || hasBrowser(p.dirName)))
}

/** Wireit still schedules tasks. Here we only follow reverse package edges to find consumers. */
function sharedConsumers(root: string, plugins: Plugin[], paths: Set<string>) {
  const manifests = new Map(plugins.map(p => [`plugins/${p.dirName}`, p.manifest]))
  const libraries = new Map<string, string>()
  for (const path of globSync('plugins/common/*/package.json', { cwd: root })) {
    const pkg = readJson(join(root, path)), dir = posix.dirname(path)
    if (!isRecord(pkg) || typeof pkg.name !== 'string') throw new Error(`invalid shared library: ${path}`)
    manifests.set(dir, pkg); libraries.set(pkg.name, dir)
  }
  const affected = new Set<string>()
  for (const path of paths) {
    const dir = path.split('/').slice(0, 3).join('/')
    if (!manifests.has(dir)) throw new Error(`unknown shared library: ${path}`)
    affected.add(dir)
  }
  for (const library of affected) {
    for (const [dir, pkg] of manifests) {
      if (affected.has(dir)) continue
      const task = isRecord(pkg.wireit) ? pkg.wireit.build : undefined
      const edges = isRecord(task) && Array.isArray(task.dependencies) ? task.dependencies : []
      const files = isRecord(task) && Array.isArray(task.files) ? task.files : []
      if (edges.some(edge => {
        const script = isRecord(edge) ? edge.script : edge
        return typeof script === 'string' && posix.join(dir, script.split(':')[0]!) === library
      }) || ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(field => {
        const deps = pkg[field]
        return isRecord(deps) && Object.keys(deps).some(name => libraries.get(name) === library)
      }) || files.some(file => typeof file === 'string' && [...paths].some(path => posix.matchesGlob(path, posix.join(dir, file))))) {
        affected.add(dir)
      }
    }
  }
  return plugins.filter(p => affected.has(`plugins/${p.dirName}`)).map(p => p.dirName)
}

// These boundaries contain isolated calculations. Other plugin files (including
// shared protocols, adapters and mixed modules) are real by default.
const pure = new Set(['plugins/compaction-count/src/projection.ts'])
function mapPaths(root: string, paths: Set<string>, all: boolean): Scope {
  const plugins = discoverPlugins(root), ids = plugins.map(p => p.dirName)
  const unit = new Set<string>(), real = new Set<string>(), repo = new Set<string>()
  const shared = new Set<string>(), unknown: string[] = []
  function select(id: string, live: boolean) {
    unit.add(id)
    if (live) real.add(id)
  }
  function common(check: string, consumers: 'none' | 'unit' | 'real' = 'none') {
    repo.add(check)
    if (consumers !== 'none') for (const id of ids) select(id, consumers === 'real')
  }
  for (const raw of paths) {
    // Accept deletions from both previous tool layouts in a migration diff.
    const path = raw.replace(/^scripts\/(?:src\/)?/, 'tool/')
    if (path.startsWith('plugins/common/')) {
      if (!path.endsWith('.md')) shared.add(path)
      continue
    }
    const plugin = /^(plugins|test\/(?:src\/|fixtures\/)?plugins)\/([^/]+)\/(.+)$/.exec(path)
    if (plugin) {
      const id = plugin[2]!, file = plugin[3]!
      if (!ids.includes(id)) { unknown.push(path); continue }
      if (plugin[1] === 'plugins') select(id, !(pure.has(path) || /^src\/(pure|logic)\//.test(file)))
      else if (file.startsWith('acceptance/') || file.endsWith('.md')) continue
      else if (file.startsWith('unit/')) select(id, false)
      // An integration-only module can live inside an installable fixture package.
      else if (/^fixtures\/.*\/integration(\/|\.[cm]?[jt]s$)/.test(file) ||
        (plugin[1] === 'test/fixtures/plugins' && /\/integration\.[cm]?[jt]s$/.test(file))) all = true
      else if (/^(real|fixtures)\//.test(file)) select(id, true)
      else if (plugin[1] !== 'test/plugins') select(id, !/^l[123]\//.test(file))
      else unknown.push(path)
    } else if (/^(archive-plugins\/|docs\/)|\.md$/.test(path)) continue
    else if (/^test\/(src\/)?integration\//.test(path)) all = true
    else if (path.startsWith('test/tool/')) {
      const group = commonGroup(path)
      // The artifact checks consume the enclosing run's batch, never a historical one.
      const batch = group === 'build' && path.includes('/real/')
      common(group, batch ? 'real' : needsPluginOutputs(path) ? 'unit' : 'none')
    } else if (/^(\.security\/|\.github\/actions\/security-|tool\/(init\.sh|git-hooks\.(mjs|ts))|test\/security-boundary\.py)/.test(path)) common('init')
    else if (/^(\.github\/workflows\/|\.gitignore$|\.gitattributes$)/.test(path)) common('test')
    else if (/^(package\.json|pnpm-workspace\.yaml|tsconfig\.base\.json|LICENSE)$/.test(path)) common('build', 'real')
    else if (/^profiles\//.test(path)) common('install', 'real')
    else if (/^tool\/(build|pack)\//.test(path)) common('build', 'real')
    else if (/^tool\/(install|dev)\//.test(path)) common('install', 'real')
    else if (path.startsWith('tool/test/acceptance/')) continue
    else if (path.startsWith('tool/test/')) common('test', 'real')
    else if (/^tool\/repo\/(git-hooks|toolchain)\.ts$/.test(path)) common('init')
    else if (/^tool\/repo\/(catalog|check-targets)\.ts$/.test(path)) common('build', 'real')
    else if (path === 'tool/repo/workspace-edges.ts') { common('shared'); common('build', 'real') }
    else if (/^tool\/(repo|shared)\//.test(path)) { common('build', 'real'); common('install'); common('test') }
    else if (/^tool\/(?:core\/|commands\/)?[\w.-]+\.(?:ts|mjs|json)$/.test(path)) {
      const name = posix.basename(path)
      if (/^(install|profile-|status|daily-|development|formal-target|web)/.test(name)) common('install', 'real')
      else if (/^(scope|github-|environment-|ci\.|test-storage|test-env)/.test(name)) common('test')
      else if (/^(verification|verify-|accept|l[456]|test)/.test(name)) common('test', 'real')
      else if (/^(build|pack|package-|artifact|catalog|check-targets|workspace-edges|tsconfig)/.test(name)) {
        common('build', 'real')
        if (name === 'workspace-edges.ts') common('shared')
      } else if (/^(bootstrap|launch|cli|dev|command-context|config|dsh|exec|fs-safety|json|owned-processes|plugins|pnpm|redaction|repo|runtime-settings|targets|toolchain)\b/.test(name)) {
        common('build', 'real'); common('install'); common('test')
      } else unknown.push(path)
    } else if (/^test\/src\/common\/(l[123]|unit|environment)\//.test(path)) {
      common(legacyGroup(path), needsPluginOutputs(path) ? 'unit' : 'none')
    } else if (/^test\/(src\/(runner|common)\/|contracts\/|fixtures\/|tsconfig.*\.json$)/.test(path)) {
      if (/\/(cleanup|environment(-worker)?|repo-quick)\.ts$/.test(path)) common('test')
      else common('test', /\/runner\/(quick|plugin-quick|node-tests|units?)\.ts$/.test(path) ? 'unit' : 'real')
    } else unknown.push(path)
  }
  if (unknown.length) throw new Error(`unknown change paths: ${unknown.join(', ')}; specify an explicit test scope`)
  if (shared.size) {
    common('shared')
    for (const id of sharedConsumers(root, plugins, shared)) select(id, true)
  }
  if (all) return fullScope(root)
  return { all: false, repo: repoChecks.filter(id => repo.has(id)), unit: ids.filter(id => unit.has(id)), real: available(plugins).filter(id => real.has(id)) }
}

export function selectScope(root: string, base: string, ci: boolean): Scope {
  if (!/^[a-f0-9]{7,64}$/i.test(base) || /^0+$/.test(base)) throw new Error('expected a non-zero --base commit SHA')
  function git(...args: string[]) {
    const result = runToTemporaryFiles(root, 'git', args, { cwd: root, timeoutMs: 30000 })
    if (result.status !== 0) throw new Error(`cannot compare --base ${base}; fetch the missing history: ${result.stderr}`)
    return result.stdout
  }
  const at = (ref: string, path: string) => git('ls-tree', '-z', ref, '--', path) ? git('show', `${ref}:${path}`) : undefined
  const sha = git('rev-parse', '--verify', `${base}^{commit}`).trim()
  // Disable rename detection so both sides appear, including an unstaged delete + new file.
  const paths = new Set(git('diff', '--no-renames', '--name-only', '-z', sha, ...(ci ? ['HEAD'] : []), '--').split('\0').filter(Boolean))
  if (!ci) for (const file of git('ls-files', '--others', '--exclude-standard', '--exclude=/.tmp/', '-z').split('\0')) if (file) paths.add(file)
  let upgrade = false
  for (const path of [...paths]) {
    // Ignore documentation edits, but retain deletion of a required plugin README.
    if (/^plugins\/[^/]+\/README\.md$/.test(path)) {
      if (ci ? git('ls-tree', '-z', 'HEAD', '--', path) : existsSync(join(root, path))) paths.delete(path)
      continue
    }
    if (!/^(?:plugins\/(?:common\/)?[^/]+\/)?package\.json$|^pnpm-lock\.yaml$/.test(path)) continue
    const previous = at(sha, path)
    const current = ci ? at('HEAD', path)
      : existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined
    if (path === 'pnpm-lock.yaml') {
      if (!previous || !current) throw new Error('cannot compare pnpm-lock.yaml; specify an explicit scope')
      const impact = lockImpact(previous, current)
      upgrade ||= impact.upgrade
      paths.delete(path)
      for (const importer of impact.affected) paths.add(posix.join(importer, 'package.json'))
    } else if (previous && current && hasUpgrade(JSON.parse(previous), JSON.parse(current))) upgrade = true
  }
  return mapPaths(root, paths, upgrade)
}

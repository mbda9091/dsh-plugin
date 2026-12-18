import { lstatSync, readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { createScanner, SyntaxKind as K } from 'typescript/unstable/ast'
import { isRecord, readJson, readText } from '../shared/json.js'
import { isPresetPackage } from './plugins.js'

// TypeScript 7 exposes a synchronous lexer, not the old createSourceFile API.
// Scan module literals without resolving packages or executing plugin code.
function* imports(file: string): Generator<string> {
  const scanner = createScanner(true, undefined, readText(file))
  let prev: K = K.Unknown, before: K = K.Unknown, depth = 0
  const templates: number[] = []
  for (let token = scanner.scan(); token !== K.EndOfFile; token = scanner.scan()) {
    if (token === K.TemplateHead) templates.push(depth)
    if (token === K.OpenBraceToken) depth++
    if (token === K.CloseBraceToken) {
      if (templates.at(-1) === depth) {
        token = scanner.reScanTemplateToken(false)
        if (token === K.TemplateTail) templates.pop()
      } else depth--
    }
    if (token === K.SlashToken && [K.EqualsToken, K.OpenParenToken, K.ReturnKeyword, K.CommaToken, K.ColonToken].includes(prev)) {
      token = scanner.reScanSlashToken()
    }
    const call = prev === K.OpenParenToken && (before === K.ImportKeyword || before === K.RequireKeyword)
    const literal = token === K.StringLiteral || token === K.NoSubstitutionTemplateLiteral
    if (call && (!literal || !scanner.lookAhead(() => [K.CloseParenToken, K.CommaToken].includes(scanner.scan())))) {
      throw new Error(`${file}: expected a literal module specifier`)
    }
    if (literal && (call || prev === K.ImportKeyword || prev === K.FromKeyword)) yield scanner.getTokenValue()
    before = prev
    prev = token
  }
}

function plain(path: string): void {
  if (lstatSync(path).isSymbolicLink()) throw new Error(`workspace path is a link: ${path}`)
}

function importedLibraries(directory: string): Map<string, string> {
  const src = join(directory, 'src'), result = new Map<string, string>()
  plain(src)
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    const file = join(entry.parentPath, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`workspace source is a link: ${file}`)
    if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue
    for (const spec of imports(file)) {
      if (spec.startsWith('@mbda9091/')) {
        const id = spec.split('/')[1]!
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || spec.split('/').includes('..')) throw new Error(`${file}: invalid workspace import ${spec}`)
        result.set(id, file)
      } else if (spec.startsWith('.')) {
        const path = relative(directory, resolve(dirname(file), spec))
        if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error(`${file}: import escapes package: ${spec}`)
      } else if (win32.isAbsolute(spec) || spec.startsWith('file:')) throw new Error(`${file}: absolute import: ${spec}`)
    }
  }
  return result
}

/** Check only the requested package's import closure. Wireit alone schedules builds. */
export function assertWorkspaceEdges(directory: string): void {
  if (!isAbsolute(directory)) throw new Error(`expected absolute workspace path: ${directory}`)
  const parent = dirname(directory), common = basename(parent) === 'common' ? parent : join(parent, 'common')
  const checked = new Set<string>()

  function visit(dir: string, chain: string[]): void {
    if (checked.has(dir)) return
    const route = [...chain, dir]
    if (chain.includes(dir)) throw new Error(`workspace cycle: ${route.join(' -> ')}`)
    const path = join(dir, 'package.json')
    plain(dir)
    plain(path)
    const pkg = readJson(path)
    const library = dirname(dir) === common
    if (!isRecord(pkg) || (library && (pkg.name !== `@mbda9091/${basename(dir)}` || pkg.dsh))) throw new Error(`invalid workspace library: ${path}`)
    const build = isRecord(pkg.wireit) ? pkg.wireit.build : undefined
    const dependencies = isRecord(build) && 'dependencies' in build ? build.dependencies : []
    if (!Array.isArray(dependencies)) throw new Error(`${path}: invalid wireit.build.dependencies`)
    const declared = new Set<string>()
    for (const edge of dependencies) {
      const task = isRecord(edge) ? edge.script : edge
      if (typeof task !== 'string' || declared.has(task)) throw new Error(`${path}: invalid or duplicate build dependency ${String(task)}`)
      declared.add(task)
    }
    const preset = !library && isPresetPackage(pkg)
    if (preset && lstatSync(join(dir, 'src'), { throwIfNoEntry: false })) throw new Error(`${path}: configuration-only preset cannot contain src`)
    for (const [id, file] of preset ? [] : importedLibraries(dir)) {
      const dependency = join(common, id), task = `${library ? '..' : '../common'}/${id}:build`
      const parent = lstatSync(common, { throwIfNoEntry: false })
      if (!parent?.isDirectory() || !lstatSync(dependency, { throwIfNoEntry: false })) throw new Error(`${file}: unknown workspace library @mbda9091/${id} (${dependency})`)
      if (!declared.delete(task)) throw new Error(`${path}: missing ${task} imported by ${file}`)
      visit(dependency, route)
    }
    if (declared.size) throw new Error(`${path}: unexpected workspace build dependencies: ${[...declared].join(', ')}`)
    checked.add(dir)
  }
  visit(directory, [])
}

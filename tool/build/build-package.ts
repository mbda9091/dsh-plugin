import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { generatePreset } from './preset.js'
import { isPresetPackage } from '../repo/plugins.js'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isRecord, readJson } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'

const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
const targets = [
  { key: 'host', format: 'esm', platform: 'node', outfile: 'lib/index.js' },
  { key: 'client', format: 'iife', platform: 'browser', outfile: 'lib/client.js' },
] as const

/** Validate every declared target before the first compiler writes output. */
function bundles(dir: string) {
  const path = join(dir, 'build.json')
  if (!existsSync(path)) return []
  const spec = readJson(path)
  if (!isRecord(spec)) throw new Error(`${path}: expected a build declaration`)
  return targets.flatMap(target => {
    const item = spec[target.key]
    if (item === undefined) return []
    if (!isRecord(item) || typeof item.entry !== 'string' || item.format !== target.format) {
      throw new Error(`${path}: ${target.key} must have an entry and format "${target.format}"`)
    }
    return [{ ...target, entry: item.entry }]
  })
}

/** The native binary supports inherited stdio without spawning the JS wrapper's service. */
export function resolveEsbuild(): string {
  const require = createRequire(import.meta.url)
  const dir = dirname(require.resolve(`@esbuild/${process.platform}-${process.arch}/package.json`))
  return join(dir, process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild')
}

/** One package only. Wireit owns ordering and cleaning lib/. */
export function buildPackage(dir: string, check: boolean, env: NodeJS.ProcessEnv): number {
  if (isPresetPackage(readJson(join(dir, 'package.json')))) {
    const result = spawnSync(process.execPath, [tsc, '-p', join(dir, 'build/tsconfig.json'), '--noEmit'], { stdio: 'inherit', env })
    if (result.error) throw result.error
    if (result.status !== 0) return result.status ?? 1
    const patch = generatePreset(dir)
    if (!check) {
      mkdirSync(join(dir, 'lib'), { recursive: true })
      writeFileSync(join(dir, 'lib/cordis.patch.yml'), patch)
    }
    return 0
  }
  const selected = bundles(dir)
  const hostArgs = [tsc, '-p', join(dir, 'tsconfig.json')]
  if (check) hostArgs.push('--noEmit')
  else if (selected.some(target => target.key === 'host')) hostArgs.push('--emitDeclarationOnly')
  const projects = [hostArgs]
  const client = join(dir, 'tsconfig.client.json')
  if (existsSync(client)) projects.push([tsc, '-p', client, '--noEmit'])
  for (const args of projects) {
    const result = spawnSync(process.execPath, args, { stdio: 'inherit', env })
    if (result.error) throw new Error(`cannot run tsc: ${result.error.message}`)
    if (result.status !== 0) return result.status ?? 1
  }
  if (check || !selected.length) return 0
  const executable = resolveEsbuild()
  for (const target of selected) {
    const result = spawnSync(executable, [
      target.entry, '--bundle', `--format=${target.format}`, `--platform=${target.platform}`,
      '--target=es2022', `--outfile=${target.outfile}`, '--sourcemap', '--log-level=warning',
    ], { cwd: dir, stdio: 'inherit', env })
    if (result.error) throw new Error(`cannot run esbuild: ${result.error.message}`)
    if (result.status !== 0) {
      console.error(`bundle failed for ${dir} → ${target.outfile}`)
      return result.status ?? 1
    }
  }
  return 0
}

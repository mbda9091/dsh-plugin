import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { repoRoot } from './repo.js'

/** A plugin's optional esbuild bundle declaration. */
interface BuildSpec {
  readonly host?: { readonly entry: string; readonly format?: 'esm' }
  readonly client?: { readonly entry: string; readonly format?: 'iife' }
}

const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')
/**
 * Read a plugin's `build.json` bundle declaration.
 *
 * @param dir - plugin directory.
 * @returns the declaration, or `undefined` for a legacy tsc-only plugin.
 */
function readBuildSpec(dir: string): BuildSpec | undefined {
  const path = join(dir, 'build.json')
  if (!existsSync(path)) return undefined
  const value = JSON.parse(readFileSync(path, 'utf8')) as {
    host?: { entry?: unknown; format?: unknown }
    client?: { entry?: unknown; format?: unknown }
  }
  const spec: { host?: { entry: string; format: 'esm' }; client?: { entry: string; format: 'iife' } } = {}
  if (value.host !== undefined) {
    if (typeof value.host.entry !== 'string' || value.host.format !== 'esm') {
      throw new Error(`${path}: host must have an entry and format "esm"`)
    }
    spec.host = { entry: value.host.entry, format: 'esm' }
  }
  if (value.client !== undefined) {
    if (typeof value.client.entry !== 'string' || value.client.format !== 'iife') {
      throw new Error(`${path}: client must have an entry and format "iife"`)
    }
    spec.client = { entry: value.client.entry, format: 'iife' }
  }
  return spec
}

/**
 * Resolve the platform-specific esbuild executable.
 *
 * The JavaScript wrapper (`esbuild/bin/esbuild`) starts a service child process
 * and fails under DSH's sandbox (`spawn EPERM`). The native executable can be
 * spawned with inherited stdio, which the sandbox permits, and it reads/writes
 * the workspace directly.
 *
 * @returns absolute path to the esbuild executable.
 */
export function resolveEsbuild(): string {
  const require = createRequire(import.meta.url)
  const platformPackage = `@esbuild/${process.platform}-${process.arch}`
  const packageDir = dirname(require.resolve(`${platformPackage}/package.json`))
  return process.platform === 'win32'
    ? join(packageDir, 'esbuild.exe')
    : join(packageDir, 'bin', 'esbuild')
}

/**
 * Bundle one plugin's host/client entries with esbuild.
 *
 * @param dir - plugin directory.
 * @param spec - bundle declaration.
 * @returns process status.
 */
async function bundlePlugin(dir: string, spec: BuildSpec, env: NodeJS.ProcessEnv): Promise<number> {
  const targets: Array<{ entry: string; format: 'esm' | 'iife'; outfile: string; platform: 'node' | 'browser' }> = []
  if (spec.host !== undefined) {
    targets.push({ entry: spec.host.entry, format: 'esm', outfile: 'lib/index.js', platform: 'node' })
  }
  if (spec.client !== undefined) {
    targets.push({ entry: spec.client.entry, format: 'iife', outfile: 'lib/client.js', platform: 'browser' })
  }

  const executable = resolveEsbuild()
  for (const target of targets) {
    const result = spawnSync(executable, [
      target.entry,
      '--bundle',
      `--format=${target.format}`,
      `--platform=${target.platform}`,
      '--target=es2022',
      `--outfile=${target.outfile}`,
      '--sourcemap',
      '--log-level=warning',
    ], { cwd: dir, stdio: 'inherit', env })
    if (result.error) throw new Error(`cannot run esbuild: ${result.error.message}`)
    if (result.status !== 0) {
      console.error(`bundle failed for ${dir} → ${target.outfile}`)
      return result.status ?? 1
    }
  }
  return 0
}

/** One package only. Wireit owns ordering and cleaning lib/. */
export async function buildPackage(dir: string, check: boolean, env: NodeJS.ProcessEnv): Promise<number> {
  const spec = readBuildSpec(dir)
  const hostArgs = [tsc, '-p', join(dir, 'tsconfig.json')]
  if (check) hostArgs.push('--noEmit')
  else if (spec?.host) hostArgs.push('--emitDeclarationOnly')
  const projects = [hostArgs]
  const client = join(dir, 'tsconfig.client.json')
  if (existsSync(client)) projects.push([tsc, '-p', client, '--noEmit'])
  for (const args of projects) {
    const result = spawnSync(process.execPath, args, { stdio: 'inherit', env })
    if (result.error) throw new Error(`cannot run tsc: ${result.error.message}`)
    if (result.status !== 0) return result.status ?? 1
  }
  return spec && !check ? bundlePlugin(dir, spec, env) : 0
}

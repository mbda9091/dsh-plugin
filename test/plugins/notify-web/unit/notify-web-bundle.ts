import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveEsbuild } from '../../../../scripts/.build/build/build-package.js'
import { makeTempDir, removeDir, repoRoot } from '../../../../scripts/.build/test/harness/tmp.js'

/**
 * A real notify-web source module bundled for one L3 test file.
 *
 * The plugin build only emits the declared Host/Client entries, so a module
 * that has no runtime entry yet is bundled on demand with the same native
 * esbuild executable the build command uses. Tests import or evaluate this
 * output; they never substitute a hand-written implementation.
 */
export interface BundledNotifyWebModule {
  readonly path: string
  readonly source: string
  dispose(): void
}

/**
 * Bundle one module from `plugins/notify-web/src`.
 *
 * @param relativeSource - source path relative to `plugins/notify-web/src`.
 * @param format - ESM for dynamic import, IIFE for a VM page global.
 * @param globalName - IIFE global name; ignored for ESM.
 * @returns the temporary bundle, cleaned up by {@link BundledNotifyWebModule.dispose}.
 */
export function bundleNotifyWebSource(
  relativeSource: string,
  format: 'esm' | 'iife',
  globalName?: string,
): BundledNotifyWebModule {
  const directory = makeTempDir('notify-web-l3')
  const outfile = join(directory, format === 'esm' ? 'module.mjs' : 'module.js')
  const args = [
    join(repoRoot, 'plugins', 'notify-web', 'src', relativeSource),
    '--bundle',
    `--format=${format}`,
    '--platform=browser',
    '--target=es2022',
    '--log-level=warning',
    `--outfile=${outfile}`,
  ]
  if (format === 'iife' && globalName !== undefined) args.push(`--global-name=${globalName}`)
  const result = spawnSync(resolveEsbuild(), args, { stdio: 'inherit' })
  if (result.error !== undefined) {
    removeDir(directory)
    throw new Error(`cannot run esbuild: ${result.error.message}`)
  }
  if (result.status !== 0) {
    removeDir(directory)
    throw new Error(`esbuild failed for ${relativeSource} with status ${String(result.status)}`)
  }
  return {
    path: outfile,
    source: readFileSync(outfile, 'utf8'),
    dispose() { removeDir(directory) },
  }
}

import { copyFileSync, cpSync, existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import type { WebHarness } from '../test-contract.js'

/** DSH looks up bundle manifests from its installation before trying the profile.
 * Give the unchanged workspace CLI a local anchor, not a link back to its original bin. */
export function fixedBundleHarness(context: WebHarness, names: readonly string[]): WebHarness {
  const { runner, home, runDir } = context
  const source = dirname(dirname(runner.source))
  if (basename(dirname(runner.source)) !== 'lib' || basename(source) !== 'dsh') throw new Error('unexpected workspace DSH bin layout')
  const stage = join(runDir, 'fixed-bundles'), cli = join(stage, 'dsh')
  mkdirSync(stage); mkdirSync(cli)
  copyFileSync(join(source, 'package.json'), join(cli, 'package.json'))
  cpSync(join(source, 'lib'), join(cli, 'lib'), { recursive: true })
  // Preserve pnpm's dependency graph without exposing the whole profile as CLI dependencies.
  const link = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(dirname(dirname(source)), join(stage, 'node_modules'), link)
  const entry = join(cli, 'lib', basename(runner.source))
  const lookup = createRequire(join(cli, 'package.json')).resolve
  for (const name of names) {
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw new Error(`invalid fixed bundle name: ${name}`)
    const installed = join(home, 'profiles/web/node_modules', name)
    const target = join(cli, 'node_modules', name)
    mkdirSync(dirname(target), { recursive: true })
    symlinkSync(installed, target, link)
  }
  const build = (args: readonly string[]) => {
    for (const name of names) {
      // Mirror resolveBundleDir: pure patch bundles need not export package.json or JS.
      const first = lookup.paths(name)?.find(dir => existsSync(join(dir, name, 'package.json')))
      const installed = join(home, 'profiles/web/node_modules', name)
      if (!first || !existsSync(join(installed, 'package.json')) || realpathSync(join(first, name)) !== realpathSync(installed)) {
        throw new Error(`fixed bundle missing or shadowed: ${name}`)
      }
    }
    return [entry, ...args]
  }
  return { ...context, runner: { ...runner, source: entry, build } }
}

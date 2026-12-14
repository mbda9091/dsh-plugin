import { parseArgs } from 'node:util'
import { loadCommandContext } from './core/command-context.js'
import { errorMessage } from './core/json.js'
import { envValue } from './core/config.js'
import { runProfileInstall } from './commands/profile-install.js'
import { runStatus } from './commands/status.js'
import { keepEnvironmentPaths, usesEnvironmentPaths, withTestWorkLock } from './core/test-storage.js'
import { repoRoot } from './core/repo.js'
import { requirePlugin } from './core/plugins.js'
import { webDsh } from './core/config-tools.js'
import { isAbsolute } from 'node:path'

const usage = `Usage: node scripts/install.mjs ID --profile NAME [--dry-run]
       node scripts/install.mjs install|status --profile NAME [options]
Target: --dsh-cli PATH, --home PATH, --platform mac|windows|linux (defaults to current Node/DSH environment; Web only).
Install: --only PACKAGE,... --dry-run --rebuild --archive-root PATH --pnpm-script PATH
Status: --manifest PATH (optional installed-file comparison)
No local configuration or named targets. install reuses cached packages or builds/packs as needed.
Development/testing: node scripts/dev.mjs <command>.`

export async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv
  if (!name || ['help', '--help', '-h'].includes(name)) { console.log(usage); return 0 }
  try {
    const command = name === 'status' ? 'status' : 'install'
    let selected: string | undefined
    if (name !== command) {
      try { selected = requirePlugin(repoRoot, name).packageName }
      catch { throw new Error(`unsupported installation command or unknown plugin: ${name}; ${usage}`) }
    }
    if (args.includes('--help')) { console.log(usage); return 0 }
    const { values } = parseArgs({ args, options: {
      profile: { type: 'string' }, 'dsh-cli': { type: 'string' }, home: { type: 'string' }, platform: { type: 'string' },
      'pnpm-script': { type: 'string' }, only: { type: 'string' },
      'dry-run': { type: 'boolean' }, rebuild: { type: 'boolean' }, 'archive-root': { type: 'string' }, manifest: { type: 'string' },
    } })
    const invalid = command === 'install' ? ['manifest'] : ['pnpm-script', 'only', 'dry-run', 'rebuild', 'archive-root']
    if (selected && values.only !== undefined) throw new Error('a plugin ID cannot be combined with --only')
    for (const key of invalid) if (Object.hasOwn(values, key)) throw new Error(`--${key} is not supported by ${command}`)
    const context = loadCommandContext({
      profile: values.profile, dshCli: values['dsh-cli'], home: values.home, platform: values.platform,
      pnpmScript: values['pnpm-script'],
    }, undefined, undefined, 'target')
    const entry = context.target ? webDsh(context.target.dshCli, context.env).build([]).find(isAbsolute) : undefined
    const paths = [values.manifest, values['archive-root'], context.target?.home, context.target?.dshCli, entry]
    const action = async () => {
      keepEnvironmentPaths(repoRoot, paths)
      console.log(JSON.stringify({ target: context.target, sources: {
        dshCli: values['dsh-cli'] ? 'command line' : 'current Node global package',
        home: values.home ? 'command line' : envValue(process.env, 'DSH_HOME') ? 'DSH_HOME' : 'DSH default ~/.dsh',
        profile: 'command line', platform: values.platform ? 'command line' : 'current system',
      } }))
      return command === 'install'
        ? await runProfileInstall({ only: selected ?? values.only, rebuild: values.rebuild ?? false, dryRun: values['dry-run'] ?? false, archiveRoot: values['archive-root'] }, context)
        : runStatus({ manifest: values.manifest }, context)
    }
    return (command === 'install' && !values['dry-run']) || usesEnvironmentPaths(repoRoot, paths)
      ? (await withTestWorkLock(repoRoot, 'test', action))! : await action()
  } catch (error) { console.error(`error: ${errorMessage(error)}`); return 1 }
}

import { parseArgs } from 'node:util'
import { loadCommandContext } from './command-context.js'
import { errorMessage } from './shared/json.js'
import { envValue } from './shared/config.js'
import { runProfileInstall } from './install/profile-install.js'
import { runStatus } from './install/status.js'
import { keepEnvironmentPaths, usesEnvironmentPaths, withTestSession } from './test/test-storage.js'
import { repoRoot } from './shared/root.js'
import { requirePlugin } from './repo/plugins.js'
import { webDsh } from './shared/config-tools.js'
import { isAbsolute } from 'node:path'

const usage = `Usage: node scripts/install.mjs ID --profile NAME [--dry-run]
       node scripts/install.mjs install|status --profile NAME [options]
Target: --dsh-cli PATH, --home PATH, --platform mac|windows|linux (defaults to current Node/DSH environment; Web only).
Install: --only PACKAGE,... --dry-run --archive-root PATH --pnpm-script PATH
Status: --manifest PATH (optional installed-file comparison)
Install requires a passing verification for the published package. Never builds, packs or runs tests.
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
      'dry-run': { type: 'boolean' }, 'archive-root': { type: 'string' }, manifest: { type: 'string' },
    } })
    const invalid = command === 'install' ? ['manifest'] : ['pnpm-script', 'only', 'dry-run', 'archive-root']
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
        ? await runProfileInstall({ only: selected ?? values.only, dryRun: values['dry-run'] ?? false, archiveRoot: values['archive-root'] }, context)
        : runStatus({ manifest: values.manifest }, context)
    }
    return usesEnvironmentPaths(repoRoot, paths) ? await withTestSession(repoRoot, action) : await action()
  } catch (error) { console.error(`error: ${errorMessage(error)}`); return 1 }
}

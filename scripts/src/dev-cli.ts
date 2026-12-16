import { parseTestScope, testUsage } from './test/test-request.js'
import { selectScope, needsBrowser } from './test/scope.js'
import { verify } from './test/test-entry.js'
import { parseArgs } from 'node:util'
import { errorMessage } from './shared/json.js'
import { loadCommandContext } from './command-context.js'
import { runBuild } from './build/build.js'
import { requirePlugin } from './repo/plugins.js'
import { runPackageTask } from './build/package-task.js'
import { runCatalog } from './repo/catalog.js'
import { runCheckTargets } from './repo/check-targets.js'
import { runWeb } from './dev/web.js'
import { runPack } from './pack/pack.js'
import { runInstall } from './dev/link.js'
import { withTestSession } from './test/test-storage.js'
import { repoRoot } from './shared/root.js'
import { runTestEnvClean } from './test/test-env-clean.js'

const TOOL_OPTIONS = { 'pnpm-script': { type: 'string' } } as const
const TEST_OPTIONS = {
  ...TOOL_OPTIONS, 'test-browser': { type: 'string' }, 'test-browser-path': { type: 'string' }, timeout: { type: 'string' },
} as const
const USAGE = `Usage: node scripts/dev.mjs <command> [options]
Development/testing only; no local.json or external installation target.
Commands: build [plugin ID] [--check], pack [plugin ID], dev-install [ID], dev-web,
          ${testUsage}, ci --base SHA [--plan], check-targets, catalog,
          test-env-clean [--dry-run | --apply].
Tools: pnpm is discovered automatically (npm/Corepack); --pnpm-script or DSH_PNPM optionally overrides it.
Tests: --test-browser chrome|chromium|firefox, --test-browser-path PATH, --timeout MS.
External installation: node scripts/install.mjs ID --profile NAME.`

export async function main(argv: string[]): Promise<number> {
  const command = argv[0] ?? 'help'
  if (['l4', 'l5', 'l6', 'test-env', 'verify-artifacts'].includes(command)) {
    console.error(`removed command: ${command}; use ${testUsage}`); return 1
  }
  if (['help', '--help', '-h'].includes(command) || (!['web', 'dev-web'].includes(command) && argv.slice(1).includes('--help'))) {
    console.log(USAGE); return 0
  }
  try {
    if (command === 'test-env-clean') {
      const { values } = parseArgs({ args: argv.slice(1), options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' } } })
      if (values.apply && values['dry-run']) throw new Error('--apply and --dry-run are mutually exclusive')
      return await runTestEnvClean(values.apply === true)
    }
    const protectedCommand = ['build', 'test', 'ci', 'pack', 'dev-install'].includes(command)
    return protectedCommand ? await withTestSession(repoRoot, () => dispatch(argv)) : await dispatch(argv)
  } catch (error) { console.error(`error: ${errorMessage(error)}`); return 1 }
}

async function dispatch(argv: string[]): Promise<number> {
  const command = argv[0] ?? 'help'
  const rest = argv.slice(1)
  try {
    switch (command) {
      case 'web':
      case 'daily-launcher': throw new Error('daily launch entry removed; manage daily DSH yourself; use dev-web for development')
      case 'dev-web': return await runWeb(rest)
      case 'build': {
        if (rest[0] === 'plugin') {
          const { values, positionals } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: { ...TOOL_OPTIONS, check: { type: 'boolean' } } })
          if (positionals.length !== 1) throw new Error('build plugin requires one plugin id')
          const plugin = requirePlugin(repoRoot, positionals[0]!)
          return runCheckTargets([plugin]) || await runPackageTask(plugin, values.check ? 'check' : 'build', settings(values))
        }
        const { values } = parseArgs({ args: rest, options: { ...TOOL_OPTIONS, check: { type: 'boolean', default: false } } })
        return await runBuild({ check: values.check }, settings(values))
      }
      case 'pack': {
        if (rest[0] === 'plugin') {
          const { values, positionals } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: TOOL_OPTIONS })
          if (positionals.length !== 1) throw new Error('pack plugin requires one plugin id')
          return await runPack({ plugins: [requirePlugin(repoRoot, positionals[0]!)], skipBuild: false }, settings(values))
        }
        const { values } = parseArgs({ args: rest, options: { ...TOOL_OPTIONS, 'skip-build': { type: 'boolean', default: false } } })
        return await runPack({ skipBuild: values['skip-build'] }, settings(values))
      }
      case 'dev-install': {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
          ...TOOL_OPTIONS, 'dry-run': { type: 'boolean', default: false },
          'skip-build': { type: 'boolean', default: false }, all: { type: 'boolean', default: false },
        } })
        if (positionals.length > 1 || positionals[0] === '' || (positionals.length && values.all)) throw new Error('dev-install expects one plugin id or --all')
        return await runInstall({
          ...(positionals.length ? { developmentPlugin: positionals[0]! } : {}),
          mode: 'link', all: values.all,
          skipBuild: values['skip-build'], dryRun: values['dry-run'],
        }, settings(values, 'development'))
      }
      case 'test':
      case 'ci': {
        const ci = command === 'ci'
        const usage = ci ? 'ci --base SHA [--plan]' : testUsage
        const { values, positionals, tokens } = parseArgs({ args: rest, allowPositionals: true, tokens: true,
          options: { ...TEST_OPTIONS, base: { type: 'string' }, plan: { type: 'boolean' } } })
        const flags = tokens.filter(t => t.kind === 'option').map(t => t.name)
        if (new Set(flags).size !== flags.length || tokens.some(t => t.kind === 'option-terminator') ||
          (ci ? !values.base || positionals.length : values.base !== undefined || values.plan)) throw new Error(usage)
        const scope = ci ? selectScope(repoRoot, values.base!, process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') : parseTestScope(repoRoot, positionals)
        if (values.plan) {
          const { plannedChecks } = await import('./test/verification.js')
          plannedChecks(scope)
          console.log(JSON.stringify({ ...scope, needsBrowser: needsBrowser(repoRoot, scope) }))
          return 0
        }
        const context = settings(values, 'test')
        return await verify(scope, context)
      }
      case 'check-targets': parseArgs({ args: rest, options: {} }); return runCheckTargets()
      case 'catalog': {
        const { values } = parseArgs({ args: rest, options: { check: { type: 'boolean', default: false }, output: { type: 'string' } } })
        return runCatalog({ check: values.check, output: values.output })
      }
      default: console.error(`unknown command: ${command}\n${USAGE}`); return 1
    }
  } catch (error) {
    const hint = command === 'test' ? testUsage : command === 'ci' ? 'ci --base SHA [--plan]' : ''
    const message = errorMessage(error)
    console.error(`error: ${message}${hint && !message.includes(hint) ? `; use ${hint}` : ''}`); return 1
  }
}

function settings(values: { target?: string; home?: string; profile?: string; surface?: string; platform?: string; 'dsh-cli'?: string; 'pnpm-script'?: string; 'test-browser'?: string; 'test-browser-path'?: string; timeout?: string }, purpose: 'tools' | 'development' | 'test' = 'tools') {
  return loadCommandContext({
    target: values.target, home: values.home, profile: values.profile, surface: values.surface, platform: values.platform, dshCli: values['dsh-cli'], pnpmScript: values['pnpm-script'],
    testBrowser: values['test-browser'], testBrowserPath: values['test-browser-path'], testTimeoutMs: parseTimeout(values.timeout),
  }, undefined, undefined, purpose)
}

function parseTimeout(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 2_147_483_647) throw new Error('timeout must be a positive integer no greater than 2147483647 ms')
  return parsed
}

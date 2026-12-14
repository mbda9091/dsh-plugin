import { runL6 } from './commands/l6.js'
import { readL5Suites, selectedSuiteIds } from './core/l5-contract.js'
import { parseArgs } from 'node:util'
import { errorMessage } from './core/json.js'
import { configuredPnpm, loadCommandContext } from './core/command-context.js'
import { runBuild } from './commands/build.js'
import { requirePlugin } from './core/plugins.js'
import { runPackageTask } from './core/package-task.js'
import { runCatalog } from './commands/catalog.js'
import { runCheckTargets } from './commands/check-targets.js'
import { runL4 } from './commands/l4.js'
import { runL5 } from './commands/l5.js'
import { runPluginTest, runRepoTest, runTest } from './commands/test.js'
import { acceptPlugin, testIntegration } from './commands/accept.js'
import { runCi } from './commands/ci.js'
import { runTestEnv } from './commands/test-env.js'
import { runWeb } from './commands/web.js'
import { runPack } from './commands/pack.js'
import { runInstall } from './commands/install.js'
import { runVerifyArtifacts } from './commands/verify-artifacts.js'
import { artifactLock, loadArtifacts } from './core/artifacts.js'
import { keepEnvironmentPaths, withTestSession } from './core/test-storage.js'
import { repoRoot } from './core/repo.js'
import { runTestEnvClean } from './commands/test-env-clean.js'

const TOOL_OPTIONS = { 'pnpm-script': { type: 'string' } } as const
const TEST_OPTIONS = {
  ...TOOL_OPTIONS, 'test-browser': { type: 'string' }, 'test-browser-path': { type: 'string' }, timeout: { type: 'string' },
} as const
const USAGE = `Usage: node scripts/dev.mjs <command> [options]
Development/testing only; no local.json or external installation target.
Commands: build [plugin ID] [--check], pack [plugin ID], dev-install [ID], dev-web,
          test plugin ID [--accept [--suite ID]], test repo [--real], test integration,
          test [--only l1,l2,l3], ci --suite ID [--integration], l4, l5 --suite ID | --list, l6, test-env,
          verify-artifacts --manifest PATH [--suite ID] [--check], check-targets, catalog,
          test-env-clean [--dry-run | --apply].
Tools: pnpm is discovered automatically (npm/Corepack); --pnpm-script or DSH_PNPM optionally overrides it.
Tests: --test-browser chrome|chromium|firefox, --test-browser-path PATH, --timeout MS.
External installation: node scripts/install.mjs ID --profile NAME.`

export async function main(argv: string[]): Promise<number> {
  const command = argv[0] ?? 'help'
  if (['help', '--help', '-h'].includes(command) || (!['web', 'dev-web'].includes(command) && argv.slice(1).includes('--help'))) {
    console.log(USAGE); return 0
  }
  try {
    if (command === 'test-env-clean') {
      const { values } = parseArgs({ args: argv.slice(1), options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' } } })
      if (values.apply && values['dry-run']) throw new Error('--apply and --dry-run are mutually exclusive')
      return await runTestEnvClean(values.apply === true)
    }
    const protectedCommand = !(command === 'l5' && argv.includes('--list')) && ['build', 'test', 'test-env', 'ci', 'l4', 'l5', 'l6', 'verify-artifacts', 'pack', 'dev-install'].includes(command)
    return protectedCommand ? await withTestSession(repoRoot, () => dispatch(argv)) : await dispatch(argv)
  } catch (error) { console.error(`error: ${errorMessage(error)}`); return 1 }
}

async function dispatch(argv: string[]): Promise<number> {
  const command = argv[0] ?? 'help'
  const rest = argv.slice(1)
  if (['help', '--help', '-h'].includes(command) || (!['web', 'dev-web'].includes(command) && rest.includes('--help'))) {
    console.log(USAGE)
    return 0
  }
  try {
    switch (command) {
      case 'web':
      case 'daily-launcher': throw new Error('daily launch entry removed; manage daily DSH yourself; use dev-web for development')
      case 'test-env': {
        // Environment cases own their individual deadlines; there is no suite timeout override.
        const { timeout: _timeout, ...environmentOptions } = TEST_OPTIONS
        const { values } = parseArgs({ args: rest, options: { ...environmentOptions, suite: { type: 'string', default: 'fast' }, only: { type: 'string' }, keep: { type: 'boolean', default: false } } })
        const pnpm = values.suite === 'fast' ? values['pnpm-script'] : configuredPnpm(settings(values, 'test'))
        return await runTestEnv(values.suite, values.keep, pnpm, values.only, undefined, { browser: values['test-browser'], browserPath: values['test-browser-path'] })
      }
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
      case 'verify-artifacts': {
        const { values } = parseArgs({ args: rest, options: { ...TEST_OPTIONS, manifest: { type: 'string' }, suite: { type: 'string', multiple: true }, integration: { type: 'boolean' }, check: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false } } })
        if (!values.manifest) throw new Error('--manifest is required')
        keepEnvironmentPaths(repoRoot, [values.manifest])
        return await runVerifyArtifacts({ manifest: values.manifest, check: values.check, keep: values.keep, suites: values.suite, integration: values.integration }, settings(values, 'test'))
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
      case 'test': {
        if (rest[0] === 'repo') {
          const { values } = parseArgs({ args: rest.slice(1), options: { ...TEST_OPTIONS, real: { type: 'boolean' } } })
          return await runRepoTest(values.real === true, settings(values, 'test'))
        }
        if (rest[0] === 'integration') {
          const { values } = parseArgs({ args: rest.slice(1), options: { ...TEST_OPTIONS, keep: { type: 'boolean' } } })
          return await testIntegration(settings(values, 'test'), values.keep === true)
        }
        if (rest[0] === 'plugin') {
          const { values, positionals } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: {
            ...TEST_OPTIONS, accept: { type: 'boolean' }, suite: { type: 'string', multiple: true }, keep: { type: 'boolean' },
          } })
          if (positionals.length !== 1) throw new Error('test plugin requires one plugin id')
          const plugin = requirePlugin(repoRoot, positionals[0]!)
          if (values.accept) return await acceptPlugin(plugin, values.suite, settings(values, 'test'), values.keep === true)
          if (Object.keys(values).some(key => key !== 'pnpm-script')) throw new Error('only --accept supports suites, browser, timeout and keep options')
          return runCheckTargets([plugin]) || await runPluginTest(plugin, settings(values, 'test'))
        }
        const { values } = parseArgs({ args: rest, options: {
          ...TOOL_OPTIONS, only: { type: 'string' }, 'skip-build': { type: 'boolean', default: false },
        } })
        return await runTest({ kinds: values.only === undefined ? [] : [values.only], build: !values['skip-build'] }, settings(values))
      }
      case 'l6': {
        const { values } = parseArgs({ args: rest, options: { ...TEST_OPTIONS, keep: { type: 'boolean', default: false }, manifest: { type: 'string' } } })
        const context = settings(values, 'test')
        keepEnvironmentPaths(repoRoot, [values.manifest])
        const release = values.manifest ? artifactLock(context.root) : () => {}
        try {
          const artifacts = values.manifest ? loadArtifacts(context.root, values.manifest, false) : undefined
          return await runL6({ keep: values.keep, timeoutMs: context.config.test.timeoutMs, ...(artifacts ? { artifacts } : {}) }, context)
        } finally { release() }
      }
      case 'ci':
      case 'l4':
      case 'l5': {
        const { values } = parseArgs({ args: rest, options: {
          ...TEST_OPTIONS, keep: { type: 'boolean', default: false },
          ...(command !== 'l4' ? { suite: { type: 'string' as const, multiple: true as const } } : {}),
          ...(command === 'ci' ? { integration: { type: 'boolean' as const }, 'no-l5-reason': { type: 'string' as const } } : {}),
          ...(command === 'l5' ? { list: { type: 'boolean' as const } } : {}),
          ...(command !== 'ci' ? { manifest: { type: 'string' as const } } : {}),
          ...(command === 'l4' ? { home: { type: 'string' as const }, 'skip-tarball': { type: 'boolean' as const, default: false } } : {}),
        } })
        const requestedSuites = Array.isArray(values.suite) ? values.suite as string[] : []
        if (command === 'l5' && values.list) {
          if (requestedSuites.length) throw new Error('--list and --suite cannot be combined')
          for (const [id, definition] of Object.entries(readL5Suites())) console.log(`${id}: ${definition.owner}`)
          return 0
        }
        const suites = command === 'l4' ? [] : command === 'ci' ? requestedSuites : selectedSuiteIds(requestedSuites)
        const context = settings({ ...values, home: undefined }, 'test')
        keepEnvironmentPaths(repoRoot, [typeof values.home === 'string' ? values.home : undefined, typeof values.manifest === 'string' ? values.manifest : undefined])
        const options = { keep: values.keep, timeoutMs: context.config.test.timeoutMs }
        if (command === 'ci') return await runCi({ ...options, suites, integration: values.integration === true, ...(typeof values['no-l5-reason'] === 'string' ? {noL5Reason:values['no-l5-reason']} : {}) }, context)
        const release = values.manifest ? artifactLock(context.root) : () => {}
        try {
          const artifacts = typeof values.manifest === 'string' ? loadArtifacts(context.root, values.manifest, false) : undefined
          if (command === 'l5') return await runL5({ ...options, suites, ...(artifacts ? { artifacts } : {}) }, context)
          return await runL4({ ...options, ...(artifacts ? { artifacts } : {}), home: typeof values.home === 'string' ? values.home : undefined, skipTarball: values['skip-tarball'] === true }, context)
        } finally { release() }
      }
      case 'check-targets': parseArgs({ args: rest, options: {} }); return runCheckTargets()
      case 'catalog': {
        const { values } = parseArgs({ args: rest, options: { check: { type: 'boolean', default: false }, output: { type: 'string' } } })
        return runCatalog({ check: values.check, output: values.output })
      }
      default: console.error(`unknown command: ${command}\n${USAGE}`); return 1
    }
  } catch (error) { console.error(`error: ${errorMessage(error)}`); return 1 }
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

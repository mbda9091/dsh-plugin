import { platformFromNode } from './repo/targets.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { envValue } from './shared/config.js'
import type { ConfigOverrides, InstallTarget } from './shared/config.js'
import { checkNode, checkPnpm, workspaceDsh } from './repo/toolchain.js'
import { safeConfigPath } from './shared/fs-safety.js'
import { assertExternalDsh, discoverPnpm, discoverBrowser, requireFile, requirePnpm, webDsh } from './shared/config-tools.js'
import { resolveDsh } from './shared/dsh-cli.js'
import { repoRoot } from './shared/root.js'
import { runtimeSettings, type RuntimeSettings } from './shared/config.js'
import { resolveInstallTarget } from './install/install-target.js'

/** One resolved configuration per command, shared with nested commands.
 * This contains tool/test settings, never a personal Web patch or credentials.
 */
export interface CommandContext {
  readonly root: string
  readonly workDir?: string
  readonly config: RuntimeSettings
  readonly env: NodeJS.ProcessEnv
  readonly purpose: 'tools' | 'development' | 'test' | 'target'
  readonly target?: InstallTarget
}

/** Nested operations belong to their test run; standalone operations clean up on exit. */
export function commandScratch(context: CommandContext, purpose: string) {
  const root = join(context.root, '.tmp')
  const base = join(context.workDir ?? root, purpose)
  safeConfigPath(root, base)
  mkdirSync(base, { recursive: true })
  const path = mkdtempSync(join(base, 'run-'))
  return { path, env: { TMPDIR: path, TMP: path, TEMP: path }, [Symbol.dispose]() {
    safeConfigPath(root, path)
    rmSync(path, { recursive: true, force: true })
  } }
}

export function loadCommandContext(
  overrides: ConfigOverrides = {}, root = repoRoot, env: NodeJS.ProcessEnv = process.env,
  purpose: CommandContext['purpose'] = 'tools',
): CommandContext {
  checkNode()
  const targetKeys = ['dshCli', 'home', 'profile', 'surface', 'platform', 'target'] as const
  if (purpose !== 'target' && targetKeys.some(key => overrides[key] !== undefined)) throw new Error('target flags including --dsh-cli are not supported for this command; development/test use workspace DSH (M2)')
  const config = runtimeSettings(overrides, env, purpose === 'test')
  const target = purpose === 'target' ? resolveInstallTarget(overrides, root, env) : undefined
  const context: CommandContext = { root, config, env: { ...env }, purpose, ...(target ? { target } : {}) }
  return { ...context, env: commandEnv(context) }
}

/** The caller owns the home (including an explicitly reserved Web test home).
 * Never forward per-session DSH variables, even from a runner overlay. */
export function isolatedWebEnv(parent: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env = { ...parent }
  for (const key of Object.keys(env)) if (/^DSH_/i.test(key)) delete env[key]
  const browser = envValue(parent, 'DSH_E2E_BROWSER')
  if (browser) env.DSH_E2E_BROWSER = browser
  env.DSH_HOME = home
  env.DSH_PROFILE = 'web'
  env.DSH_PROFILE_DIR = join(home, 'profiles/web')
  return env
}

/** Compiler and test workers may run before a harness exists. Provide a unique
 * destination without creating directories for commands that never use DSH. */
export function isolatedTestEnv(parent: NodeJS.ProcessEnv, runDir = join(repoRoot, '.tmp/children', randomUUID())): NodeJS.ProcessEnv {
  if (!isAbsolute(runDir)) throw new Error('test run directory must be absolute')
  const home = join(runDir, 'worker-home')
  safeConfigPath(runDir, join(home, 'profiles/web'))
  const env = isolatedWebEnv(parent, home)
  const pnpm = envValue(parent, 'DSH_PNPM')
  if (pnpm) env.DSH_PNPM = pnpm
  return env
}

/** Export only resolved supported values; avoid Windows Path/PATH duplicates. */
export function commandEnv(context: CommandContext): NodeJS.ProcessEnv {
  const env = { ...context.env }
  if (context.workDir) {
    safeConfigPath(join(context.root, '.tmp'), context.workDir)
    env.TMPDIR = env.TMP = env.TEMP = context.workDir
  }
  const managed = ['PATH', 'DSH_CLI', 'DSH_PNPM', 'CHROME_PATH', 'DSH_E2E_BROWSER', 'DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_WEB_URL', 'ELECTRON_RUN_AS_NODE']
  for (const key of Object.keys(env)) if (managed.includes(key.toUpperCase())) delete env[key]
  env.PATH = [dirname(process.execPath), envValue(context.env, 'PATH')].filter(Boolean).join(delimiter)
  if (context.target) {
    env.DSH_HOME = context.target.home
    env.DSH_PROFILE = context.target.profile
    env.DSH_PROFILE_DIR = join(context.target.home, 'profiles', context.target.profile)
  } else if (context.purpose === 'development') {
    env.DSH_HOME = join(context.root, '.local/dsh-dev/home')
    env.DSH_PROFILE = 'web'
    env.DSH_PROFILE_DIR = join(env.DSH_HOME, 'profiles/web')
  }
  if (context.config.tools.pnpmScript !== null) env.DSH_PNPM = context.config.tools.pnpmScript
  if (context.config.test.browserPath !== null) env.CHROME_PATH = context.config.test.browserPath
  env.DSH_E2E_BROWSER = context.config.test.browser
  if (context.purpose === 'tools' || context.purpose === 'test') {
    return isolatedTestEnv(env, resolve(context.workDir ?? join(context.root, '.tmp'), 'children', randomUUID()))
  }
  return env
}

export function configuredDsh(context: CommandContext, web: boolean) {
  if (context.purpose === 'target') {
    if (!context.target) throw new Error('explicit target required')
    const path = context.target.dshCli
    assertExternalDsh(path, context.root, commandEnv(context))
    return web ? webDsh(path, commandEnv(context)) : resolveDsh({ env: { ...commandEnv(context), DSH_CLI: requireFile(path, 'target.dshCli') } })
  }
  return workspaceDsh(context.root)
}

export function operationTarget(context: CommandContext): InstallTarget {
  if (context.purpose === 'target' && context.target) return context.target
  if (context.purpose !== 'development') throw new Error('installation/status requires a development or explicit target context')
  const home = join(context.root, '.local/dsh-dev/home')
  safeConfigPath(context.root, home)
  return { name: 'development', dshCli: '', home, profile: 'web', surface: 'web', platform: platformFromNode() }
}

export function configuredPnpm(context: CommandContext): string {
  const path = context.config.tools.pnpmScript ?? discoverPnpm(null, context.env, context.root)
  if (path === null) throw new Error('tools.pnpmScript: required for this command; prepare pnpm or pass --pnpm-script')
  const checked = checkPnpm(requirePnpm(path), context.root)
  context.config.tools.pnpmScript = checked
  return checked
}

export function checkTestBrowser(context: CommandContext): void {
  if (context.config.test.browser === 'chromium' || context.config.test.browser === 'firefox') return // Playwright locates its matching downloaded browser.
  const path = context.config.test.browserPath ?? discoverBrowser('chrome', context.env)
  context.config.test.browserPath = path
  if (path === null) throw new Error('test.browserPath: Chrome is not configured; use --test-browser-path or --test-browser chromium')
  requireFile(path, 'test.browserPath')
}

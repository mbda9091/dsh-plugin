import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { runToTemporaryFiles } from '../shared/exec.js'
import { errorMessage } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'
import { runTestEnvClean } from '../test/test-env-clean.js'

const hookName = 'repo-test-cleanup'
const commandSuffix = ' tool/git-hooks.mjs pre-push || :'
const legacySuffix = ' scripts/git-hooks.mjs pre-push || :'
const quoteShell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/** Register only our named native hook; never replace hooksPath or other hooks. */
export function setupGitHooks(root = repoRoot, security = false): number {
  root = realpathSync(root)
  if (!existsSync(join(root, '.git'))) throw new Error('Git hook setup requires the repository root with its own Git metadata, not an exported source directory')
  const git = (args: string[], missing = false): string => {
    const result = runToTemporaryFiles(root, 'git', ['-C', root, ...args], { cwd: root, timeoutMs: 30000 })
    if (result.status !== 0 && !(missing && result.status === 1)) throw new Error(`Git hook setup: ${result.stderr.trim() || args.join(' ')}`)
    return result.stdout.trimEnd()
  }
  if (realpathSync(git(['rev-parse', '--show-toplevel'])) !== root) throw new Error('Git hook setup requires the repository root, not an exported source directory')
  // An empty hook list exits 1, so probe support with a command-line-only hook.
  git(['-c', 'hook.repo-test-cleanup-probe.command=:', '-c', 'hook.repo-test-cleanup-probe.event=',
    '-c', 'hook.repo-test-cleanup-probe.event=pre-push', '-c', 'hook.repo-test-cleanup-probe.enabled=true',
    '-c', 'hook.pre-push.enabled=true', 'hook', 'list', '-z', 'pre-push'])
  const hooks = [{ name: hookName, event: 'pre-push', command: quoteShell(process.execPath) + commandSuffix }]
  if (security) hooks.push({ name: 'repo-security', event: 'pre-commit', command: './.security/hooks/pre-commit' })
  const before = new Map<string, string | undefined>()
  const values = (key: string, local = true) => git(['config', '-z', ...(local ? ['--local'] : []), '--get-all', key], true)
  const check = (verify: boolean) => {
    for (const { name, command, event } of hooks) {
      for (const field of ['command', 'event', 'enabled']) {
        const key = `hook.${name}.${field}`, raw = values(key)
        if (values(key, false) !== raw) throw new Error(`Git hook setup: ${key} also exists outside local configuration; review it first`)
        if (raw && raw.split('\0').length !== 2) throw new Error(`Git hook setup: duplicate ${key}`)
        const value = raw ? raw.slice(0, -1) : undefined
        if (!verify) before.set(key, value)
        if (field === 'enabled' || (!verify && value === undefined)) continue
        // Migrate only our exact invocation; keep rejecting custom commands.
        if (!verify && name === hookName && field === 'command' && value &&
            [commandSuffix, legacySuffix].some(suffix => value.endsWith(suffix) &&
              /^'\/(?:[^'\r\n]|'\\'')*'$/.test(value.slice(0, -suffix.length)))) continue
        if (value !== (field === 'command' ? command : event)) throw new Error(`Git hook setup: ${key} was modified; review it first`)
      }
      for (const key of [`hook.${name}.enabled`, `hook.${event}.enabled`]) {
        if (git(['config', '--type=bool', '--get', key], true) === 'false') throw new Error(`Git hook setup: ${key} is disabled; review it first`)
      }
      if (verify && git(['hook', 'list', '-z', event]).split('\0').filter(item => item === name).length !== 1) {
        throw new Error(`Git hook setup did not activate exactly one ${name} hook`)
      }
    }
  }
  check(false)
  let status = 1
  try {
    const cleanup = hooks[0]!
    for (const [field, target] of Object.entries({ command: cleanup.command, enabled: 'true', event: cleanup.event })) {
      const key = `hook.${hookName}.${field}`
      if (before.get(key) !== target) git(['config', '--local', '--replace-all', key, target])
    }
    if (security) {
      const result = spawnSync('sh', ['.security/setup.sh'], { cwd: root, stdio: 'inherit' })
      if (result.error) throw result.error
      if (result.status !== 0) {
        status = result.status ?? 1
        throw new Error(`security setup failed (${result.signal ?? status})`)
      }
    }
    check(true)
    console.log('Git pre-push test cleanup enabled; ordinary git push will attempt cleanup before pushing')
    return 0
  } catch (error) {
    // Do not replace the entire config: unrelated edits must survive a failed installation.
    for (const [key, original] of before) {
      if (values(key) === (original === undefined ? '' : original + '\0')) continue
      git(['config', '--local', ...(original === undefined ? ['--unset-all', key] : ['--replace-all', key, original])])
    }
    if (!security) throw error
    console.error(`Git hook setup: ${errorMessage(error)}; restored previous registrations`)
    return status
  }
}

export async function main(args: string[]): Promise<number> {
  if (args[0] === 'pre-push') {
    try {
      if (await runTestEnvClean(true, repoRoot) !== 0) console.error('pre-push: test cleanup failed; push may continue')
    } catch (error) { console.error(`pre-push: test cleanup failed; push may continue: ${errorMessage(error)}`) }
    return 0
  }
  if (args.length !== 1 || !['setup', 'init'].includes(args[0]!)) { console.error('Usage: node tool/git-hooks.mjs setup | init'); return 1 }
  try { return setupGitHooks(repoRoot, args[0] === 'init') }
  catch (error) { console.error(errorMessage(error)); return 1 }
}

import { globSync } from 'node:fs'
import { commandEnv, isolatedTestEnv, type CommandContext } from '../../../scripts/.build/core/command-context.js'
import { runScopedTests } from './node-tests.js'

// These cross-plugin checks consume real lib/ entries or tarballs. Keep them
// in the full L1–L3 run, even when an old build happens to exist locally.
const builtContracts = new Set([
  'test/src/common/l1/plugin-target-guard.test.ts',
  'test/src/common/l2/contracts.test.ts',
  // L4 prerequisites check each real link entry before its fake host can fail.
  'test/src/common/l3/l4-retention.test.ts',
  'test/src/common/l3/target-environment.test.ts',
])

export function repoTestFiles(root: string): string[] {
  return globSync('test/src/common/{l1,l2,l3}/**/*.test.ts', { cwd: root })
    .map(file => file.replaceAll('\\', '/')).filter(file => !builtContracts.has(file)).sort()
}

export function runRepoQuick(settings: CommandContext): number {
  const roots = repoTestFiles(settings.root)
  console.log(`test: repo (${roots.length} common files; no plugin acceptance)`)
  return runScopedTests('repo', roots, isolatedTestEnv(commandEnv(settings)))
}

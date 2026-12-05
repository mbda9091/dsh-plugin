import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { repoRoot } from './repo.js'
import type { CommandContext } from './command-context.js'
import type { CiOptions, HostCapabilityCheck, L4Options, L5Options, L5Report, L6Report, L6Options, TestReport, VerifyArtifactsOptions } from './test-contract.js'

type ReportCallback = (report: TestReport) => void
interface TestEntries {
  l4: { runL4(input: L4Options, settings: CommandContext, onReport?: ReportCallback): Promise<number> }
  l5: { runL5(input: L5Options, settings: CommandContext, onReport?: (report: L5Report) => void): Promise<number> }
  l6: { runL6(input: L6Options, settings: CommandContext, onReport?: (report: L6Report) => void): Promise<number> }
  ci: { runCi(input: CiOptions, settings: CommandContext): Promise<number> }
  'verify-artifacts': { runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, check?: HostCapabilityCheck): Promise<number> }
}
let prepared = false

/** Scripts compile first. Only test commands prepare the separate test runtime. */
export function prepareTestRuntime(): void {
  if (prepared) return
  const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
  if (!existsSync(tsc)) throw new Error('typescript is not installed; run pnpm install --frozen-lockfile first')
  const result = spawnSync(process.execPath, [tsc, '-p', join(repoRoot, 'test/tsconfig.runtime.json')], {
    cwd: repoRoot, stdio: 'inherit',
  })
  if (result.error || result.status !== 0) {
    throw new Error(`test runtime compilation failed${result.error ? `: ${result.error.message}` : ''}; prepare workspace dependencies with pnpm install --frozen-lockfile`)
  }
  prepared = true
}

export async function loadTestEntry<K extends keyof TestEntries>(name: K): Promise<TestEntries[K]> {
  if (!existsSync(join(repoRoot, 'test/src/runner', `${name}.ts`))) {
    throw new Error(`test source entry is missing: ${name}`)
  }
  prepareTestRuntime()
  return import(pathToFileURL(join(repoRoot, 'test/.runtime/runner', `${name}.js`)).href) as Promise<TestEntries[K]>
}

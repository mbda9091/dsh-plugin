import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage, writeText } from '../../../scripts/.build/core/json.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { runBuild } from '../../../scripts/.build/commands/build.js'
import { runTest } from '../../../scripts/.build/commands/test.js'
import { runL4 } from './l4.js'
import { runL5 } from './l5.js'
import { configuredPnpm, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { runTestEnv } from '../../../scripts/.build/commands/test-env.js'
import { assertEnvironmentResults, environmentIds } from '../../../scripts/.build/core/environment-results.js'
import type { TestReport, L5Report, CiOptions } from '../../../scripts/.build/core/test-contract.js'
import { assertL5Report, selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import { assertTestReport } from '../common/harness/test-run.js'
import { failureAnnotation } from '../../../scripts/.build/core/github-annotations.js'

/** The same fail-fast verification pipeline runs locally and on CI runners. */
export async function runCi(options: CiOptions, context: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  const suites = selectedSuiteIds(options.suites ?? [])
  const testOptions = { keep: options.keep, timeoutMs: options.timeoutMs ?? context.config.test.timeoutMs }
  const base = join(repoRoot, '.tmp', 'ci')
  mkdirSync(base, { recursive: true })
  const runDir = mkdtempSync(join(base, 'run-'))
  const startedAt = new Date().toISOString()
  const steps: Array<{ name: string; exitCode: number; durationMs: number; error?: string }> = []
  const evidence: Record<string, string> = {}
  const functionalReports: Record<string, TestReport | L5Report> = {}
  const collect = (report: TestReport | L5Report) => { evidence[report.kind] = join(report.runDir, 'report.json'); functionalReports[report.kind] = report }
  const stages = [
    { name: 'environment', run: async () => {
      const started = new Date().toISOString()
      const code = await runTestEnv('all', options.keep, configuredPnpm(context), undefined, path => { evidence.environment = path }, context.config.test)
      if (code !== 0) return code
      if (!evidence.environment) throw new Error('missing environment report')
      assertEnvironmentResults(evidence.environment, environmentIds('all'), started)
      return 0
    } },
    { name: 'type-check', run: () => runBuild({ check: true }, context) },
    { name: 'l1-l3', run: () => runTest({ kinds: [], build: true }, context) },
    { name: 'l4', run: () => runL4({ ...testOptions, home: undefined, skipTarball: false }, context, collect) },
    { name: 'l5', run: () => runL5({ ...testOptions, suites }, context, collect) },
  ]
  let exitCode = 0
  try {
    for (const stage of stages) {
      console.log(`ci: START ${stage.name}`)
      const started = Date.now()
      const startedAt = new Date(started).toISOString()
      let error: string | undefined
      try {
        exitCode = await stage.run()
        if (exitCode === 0 && ['l4', 'l5'].includes(stage.name) && !evidence[stage.name]) throw new Error(`missing ${stage.name} report`)
        if (exitCode === 0 && stage.name === 'l4') assertTestReport(evidence.l4!, 'l4', startedAt)
        if (exitCode === 0 && stage.name === 'l5') assertL5Report(JSON.parse(readFileSync(evidence.l5!, 'utf8')), suites, startedAt)
      } catch (caught) {
        exitCode = 1
        error = redactLaunchTokens(errorMessage(caught))
        console.error(`ci: ${error}`)
      }
      steps.push({ name: stage.name, exitCode, durationMs: Date.now() - started, ...(error === undefined ? {} : { error }) })
      console.log(`ci: ${exitCode === 0 ? 'PASS' : 'FAIL'} ${stage.name}`)
      if (exitCode !== 0) {
        if (process.env.GITHUB_ACTIONS === 'true') console.error(failureAnnotation(`CI ${stage.name} exited ${exitCode}: ${error ?? ''}\n${JSON.stringify((functionalReports[stage.name]?.kind === 'l4' ? (functionalReports[stage.name] as TestReport).steps.filter(s => !s.ok) : functionalReports[stage.name]) ?? [])}`))
        break
      }
    }
  } finally {
    const report = {
      ok: exitCode === 0 && steps.length === stages.length,
      startedAt, finishedAt: new Date().toISOString(), platform: process.platform,
      node: process.version, runDir, evidence, steps,
    }
    const content = `${JSON.stringify(report, null, 2)}\n`
    writeText(join(runDir, 'report.json'), content)
    writeText(join(base, 'last-report.json'), content)
    console.log(`ci: report -> ${join(runDir, 'report.json')}`)
  }
  return exitCode
}

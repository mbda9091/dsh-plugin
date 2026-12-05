import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage, writeText } from '../../../scripts/.build/core/json.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { safeConfigPath } from '../../../scripts/.build/core/config-transaction.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { runBuild } from '../../../scripts/.build/commands/build.js'
import { runTest } from '../../../scripts/.build/commands/test.js'
import { runL4 } from './l4.js'
import { runL5 } from './l5.js'
import { runL6 } from './l6.js'
import { resolveL5Suites } from './l5-suites.js'
import { integrationMembers } from './l6-scenarios.js'
import { workspaceDsh } from '../../../scripts/.build/core/toolchain.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import { configuredPnpm, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { runTestEnv } from '../../../scripts/.build/commands/test-env.js'
import { assertEnvironmentResults, environmentIds } from '../../../scripts/.build/core/environment-results.js'
import type { TestReport, L5Report, L6Report, CiOptions } from '../../../scripts/.build/core/test-contract.js'
import { assertL5Report, selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import { assertL6Report } from '../../../scripts/.build/core/l6-contract.js'
import { assertTestReport } from '../common/harness/test-run.js'
import { failureAnnotation } from '../../../scripts/.build/core/github-annotations.js'

/** Explicit feature scope and separately requested integration, never an all-suite loop. */
export async function runCi(options: CiOptions, context: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  const reason = options.noL5Reason?.trim()
  if (options.noL5Reason !== undefined && !reason) throw new Error('--no-l5-reason must be nonempty')
  if (options.noL5Reason !== undefined && options.suites?.length) throw new Error('--no-l5-reason cannot be combined with --suite')
  const suites = reason ? [] : selectedSuiteIds(options.suites ?? [])
  const sourceSuites = suites.length ? resolveL5Suites(suites) : []
  const testOptions = { keep: options.keep, timeoutMs: options.timeoutMs ?? context.config.test.timeoutMs }
  const base = join(repoRoot, '.tmp/ci'); mkdirSync(base, { recursive: true })
  const runDir = mkdtempSync(join(base, 'run-')), startedAt = new Date().toISOString()
  const steps: Array<{ name: string; exitCode: number; status: 'passed' | 'failed' | 'not-applicable'; durationMs: number; reason?: string; error?: string }> = []
  const evidence: Record<string, string> = {}, functionalReports: Record<string, TestReport | L5Report | L6Report> = {}
  const collect = (r: TestReport | L5Report | L6Report) => { evidence[r.kind] = join(r.runDir,'report.json'); functionalReports[r.kind] = r }
  const stages = [
    { name: 'environment', run: async () => {
      const started = new Date().toISOString()
      const code = await runTestEnv('all', options.keep, configuredPnpm(context), undefined, path=>{evidence.environment=path}, context.config.test)
      if (code !== 0) return code
      if (!evidence.environment) throw new Error('missing environment report')
      assertEnvironmentResults(evidence.environment,environmentIds('all'),started); return 0
    } },
    { name: 'type-check', run: ()=>runBuild({check:true},context) },
    { name: 'l1-l3', run: ()=>runTest({kinds:[],build:true},context) },
    { name: 'l4', run: ()=>runL4({...testOptions,home:undefined,skipTarball:false},context,collect) },
    { name: 'l5', run: ()=>suites.length ? runL5({...testOptions,suites},context,collect) : Promise.resolve(0) },
    ...(options.integration ? [{name:'l6',run:()=>runL6(testOptions,context,collect)}] : []),
  ]
  let exitCode=0
  try {
    for(const stage of stages) {
      const start=Date.now(), stageStarted=new Date(start).toISOString(), notApplicable=stage.name==='l5' && !suites.length
      let error:string|undefined
      console.log(`ci: START ${stage.name}`)
      try {
        exitCode=await stage.run()
        if(exitCode===0 && ['l4','l5','l6'].includes(stage.name) && !notApplicable) {
          const file=evidence[stage.name]
          if(!file)throw new Error(`missing ${stage.name} report`)
          safeConfigPath(join(context.root,'.tmp'),file)
          if(stage.name==='l4')assertTestReport(file,'l4',stageStarted)
          if(stage.name==='l5') {
            const report:unknown=JSON.parse(readFileSync(file,'utf8'))
            assertL5Report(report,suites,stageStarted)
            if(report.manifestSha256!==undefined || report.platform!==process.platform || report.node!==process.version
              || report.suites.some((suite,i)=>suite.ownerVersion!==sourceSuites[i]?.ownerVersion || suite.ownerSha256!==undefined)) throw new Error('L5 source platform/tool/owner/mode mismatch')
          }
          if(stage.name==='l6')assertL6Report(JSON.parse(readFileSync(file,'utf8')),integrationMembers(),{host:workspaceDsh(context.root).version,target:resolveTarget({surface:'web'}),startedAfter:stageStarted})
        }
      } catch(caught) {exitCode=1;error=redactLaunchTokens(errorMessage(caught));console.error(`ci: ${error}`)}
      const status=exitCode!==0?'failed':notApplicable?'not-applicable':'passed'
      steps.push({name:stage.name,exitCode,status,durationMs:Date.now()-start,...(notApplicable?{reason:reason!}:{}),...(error?{error}:{})})
      console.log(`ci: ${status} ${stage.name}`)
      if(exitCode!==0) {
        if(process.env.GITHUB_ACTIONS==='true')console.error(failureAnnotation(`CI ${stage.name}: ${error ?? JSON.stringify(functionalReports[stage.name])}`))
        break
      }
    }
  } finally {
    const report={version:2,kind:'ci',ok:exitCode===0 && steps.length===stages.length,requestedSuites:suites,
      ...(reason?{l5NotApplicableReason:reason}:{}),integrationRequested:options.integration===true,
      startedAt,finishedAt:new Date().toISOString(),platform:process.platform,node:process.version,runDir,evidence,steps}
    const content=JSON.stringify(report,null,2)+'\n';writeText(join(runDir,'report.json'),content);writeText(join(base,'last-report.json'),content)
    console.log(`ci: report -> ${join(runDir,'report.json')}`)
  }
  return exitCode
}

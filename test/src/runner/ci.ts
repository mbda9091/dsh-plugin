import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage, isRecord, writeText } from '../../../scripts/.build/core/json.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import type { CiTasks } from '../../../scripts/.build/core/test-contract.js'
import { assertArtifactsUnchanged, sourceState } from '../../../scripts/.build/core/artifacts.js'
import type { ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import { runL4 } from './l4.js'
import { runL5 } from './l5.js'
import { runL6 } from './l6.js'
import { resolveL5Suites } from './l5-suites.js'
import { integrationMembers } from './l6-scenarios.js'
import { expectedPnpm, workspaceDsh } from '../../../scripts/.build/core/toolchain.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import { configuredPnpm, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { assertEnvironmentResults, environmentIds } from '../../../scripts/.build/core/environment-results.js'
import type { TestReport, L5Report, L6Report, CiOptions } from '../../../scripts/.build/core/test-contract.js'
import { selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import { assertFixedL5Report } from '../../../scripts/.build/core/verification-contract.js'
import { assertL6Report } from '../../../scripts/.build/core/l6-contract.js'
import { assertTestReport } from '../common/harness/test-run.js'
import { failureAnnotation } from '../../../scripts/.build/core/github-annotations.js'

/** Explicit feature scope and separately requested integration, never an all-suite loop. */
export async function runCi(options: CiOptions, context: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), tasks: CiTasks): Promise<number> {
  const reason = options.noL5Reason?.trim()
  if (options.noL5Reason !== undefined && !reason) throw new Error('--no-l5-reason must be nonempty')
  if (options.noL5Reason !== undefined && options.suites?.length) throw new Error('--no-l5-reason cannot be combined with --suite')
  const suites = reason ? [] : selectedSuiteIds(options.suites ?? [])
  const { runBuild, prepareCiArtifacts, runTest, runTestEnv } = tasks
  const target = resolveTarget({ surface: 'web' })
  const sourceSuites = suites.length ? resolveL5Suites(suites) : []
  const sourceMembers = options.integration ? integrationMembers() : []
  const revision = sourceState(context.root)
  let artifacts!: ArtifactSet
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
      safeConfigPath(join(context.root, '.tmp/environment-tests'), evidence.environment)
      const expected = [...environmentIds('fast'), ...environmentIds('real')]
      assertEnvironmentResults(evidence.environment, expected, started)
      const report: unknown = JSON.parse(readFileSync(evidence.environment, 'utf8'))
      const ts = JSON.parse(readFileSync(join(context.root, 'node_modules/typescript/package.json'), 'utf8')).version
      if (!isRecord(report) || report.suite !== 'all' || report.platform !== process.platform || report.node !== process.version
        || report.typescript !== ts || report.commit !== revision.commit || report.dirty !== revision.dirty
        || typeof report.started !== 'string' || typeof report.ended !== 'string' || !Number.isFinite(Date.parse(report.started))
        || !Number.isFinite(Date.parse(report.ended)) || report.ended < report.started || Date.parse(report.ended) > Date.now()) {
        throw new Error('environment report platform/tool/source/time mismatch')
      }
      return 0
    } },
    { name: 'type-check', run: ()=>runBuild({check:true},context) },
    { name: 'prepare-artifacts', run: async () => {
      artifacts = await prepareCiArtifacts(context)
      assertArtifactsUnchanged(artifacts)
      const { source, tools } = artifacts.manifest
      if (artifacts.fixed || source.commit !== revision.commit || source.sha256 !== revision.sha256 || source.dirty !== revision.dirty
        || tools.dsh !== workspaceDsh(context.root).version || tools.node !== process.version || tools.pnpm !== expectedPnpm(context.root)) {
        throw new Error('CI artifacts must match current source and toolchain')
      }
      const owners = suites.length ? resolveL5Suites(suites, artifacts, target) : []
      const members = options.integration ? integrationMembers(artifacts, target) : []
      if (owners.some((s, i) => s.ownerVersion !== sourceSuites[i]?.ownerVersion)
        || members.some((m, i) => m.name !== sourceMembers[i]?.name || m.version !== sourceMembers[i]?.version || m.client !== sourceMembers[i]?.client)) {
        throw new Error('CI artifact owners do not match source')
      }
      evidence.manifest = artifacts.path
      return 0
    } },
    { name: 'l1-l3', run: ()=>runTest({kinds:[],build:false},context) },
    { name: 'l4', run: ()=>runL4({...testOptions,home:undefined,skipTarball:false},context,collect) },
    { name: 'l5', run: ()=>suites.length ? runL5({...testOptions,suites,artifacts},context,collect) : Promise.resolve(0) },
    ...(options.integration ? [{name:'l6',run:()=>runL6({...testOptions,artifacts},context,collect)}] : []),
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
          assertArtifactsUnchanged(artifacts)
          const file=evidence[stage.name]
          if(!file)throw new Error(`missing ${stage.name} report`)
          safeConfigPath(join(context.root,'.tmp'),file)
          if(stage.name==='l4')assertTestReport(file,'l4',stageStarted)
          if(stage.name==='l5') {
            const report:unknown=JSON.parse(readFileSync(file,'utf8'))
            assertFixedL5Report(artifacts, report, suites, stageStarted, target)
            if (report.platform !== process.platform || report.node !== process.version) throw new Error('L5 platform/tool mismatch')
          }
          if(stage.name==='l6')assertL6Report(JSON.parse(readFileSync(file,'utf8')),integrationMembers(artifacts,target),{host:workspaceDsh(context.root).version,target,manifestSha256:artifacts.hash,startedAfter:stageStarted})
        }
      } catch(caught) {exitCode=1;error=redactLaunchTokens(errorMessage(caught));console.error(`ci: ${error}`)}
      const status=exitCode!==0?'failed':notApplicable?'not-applicable':'passed'
      steps.push({name:stage.name,exitCode,status,durationMs:Date.now()-start,...(notApplicable?{reason:reason!}:{}),...(error?{error}:{})})
      console.log(`ci: ${status} ${stage.name}`)
      if(exitCode!==0) {
        if (process.env.GITHUB_ACTIONS === 'true') {
          const detail = error ?? JSON.stringify(functionalReports[stage.name]) ?? `exit ${exitCode}; see ${stage.name} diagnostics`
          console.error(failureAnnotation(`CI ${stage.name}: ${detail}`))
        }
        break
      }
    }
  } finally {
    const report={version:2,kind:'ci',ok:exitCode===0 && steps.length===stages.length,requestedSuites:suites,
      ...(evidence.manifest ? { batch:artifacts.manifest.batch, manifestSha256:artifacts.hash } : {}),
      ...(reason?{l5NotApplicableReason:reason}:{}),integrationRequested:options.integration===true,
      startedAt,finishedAt:new Date().toISOString(),platform:process.platform,node:process.version,runDir,evidence,steps}
    const content=JSON.stringify(report,null,2)+'\n';writeText(join(runDir,'report.json'),content);writeText(join(base,'last-report.json'),content)
    console.log(`ci: report -> ${join(runDir,'report.json')}`)
  }
  return exitCode
}

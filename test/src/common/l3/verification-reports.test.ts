import { l6ReportFixture } from '../harness/l6-report.js'
import { workspaceDshVersion } from '../harness/dsh-version.js'
import { expectedNodeVersion } from '../../../../scripts/.build/core/toolchain.js'
import { compatibleIntegrationMembers } from '../../../../scripts/.build/core/l6-contract.js'
import { resolveTarget } from '../../../../scripts/.build/core/targets.js'
import { l5ReportFixture } from '../harness/l5-report.js'
import { packageFixture, tarball } from '../harness/artifacts.js'
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { runToFiles } from "../../../../scripts/.build/core/exec.js"
import { assertBrowserResults } from "../../../../test/.runtime/plugins/notify-web/l5/results.js"
import { assertTestReport } from "../../../../test/.runtime/common/harness/test-run.js"
import { assertCodexBrowserReport, codexBrowserChecks } from "../../../../test/.runtime/plugins/codex-login/l5/results.js"
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

it('L3 Codex browser evidence rejects missing, partial, misordered and failed checks', () => {
  for (const mode of ['baseline', 'fixture'] as const) {
    const checks = [...codexBrowserChecks[mode]]
    assert.doesNotThrow(() => assertCodexBrowserReport({ passed: true, mode, checks }, mode))
    for (const value of [undefined, { passed: true, mode, checks: checks.slice(1) }, { passed: false, mode, checks },
      { passed: true, mode: 'other', checks }, { passed: true, mode, checks: [...checks, 'unexecuted'] }]) {
      assert.throws(() => assertCodexBrowserReport(value, mode), /incomplete Codex/)
    }
    if (checks.length > 1) assert.throws(() => assertCodexBrowserReport({ passed: true, mode, checks: checks.reverse() }, mode), /incomplete Codex/)
  }
})

/** Exercise the real orchestration in an isolated repository with fake stages.
 * No user profiles, real builds, or latest reports are modified by these failures.
 */
function fixture(): string {
  const root = makeTempDir('verification-report')
  cpSync(join(repoRoot, 'scripts/.build'), join(root, 'scripts/.build'), { recursive: true })
  cpSync(join(repoRoot, 'test/.runtime'), join(root, 'test/.runtime'), { recursive: true })
  cpSync(join(repoRoot, 'test/contracts'), join(root, 'test/contracts'), { recursive: true })
  mkdirSync(join(root, 'plugins/notify-web'), { recursive: true })
  cpSync(join(repoRoot, 'plugins/notify-web/package.json'), join(root, 'plugins/notify-web/package.json'))
  write(root, 'package.json', JSON.stringify({
    type: 'module', packageManager: 'pnpm@11.28.5', engines: { node: expectedNodeVersion },
    devDependencies: { '@deepseek-ai/dsh': workspaceDshVersion },
  }))
  write(root, 'pnpm/package.json', '{"name":"pnpm","version":"11.28.5"}')
  write(root, 'pnpm/bin/pnpm.cjs', '')
  write(root, 'scripts/config/local.json', '{ malformed legacy sentinel: never read')
  return root
}

function installStubHost(root: string): void {
  write(root, 'node_modules/@deepseek-ai/dsh/package.json', JSON.stringify({
    name: '@deepseek-ai/dsh', version: workspaceDshVersion, bin: { dsh: './cli.cjs' },
  }))
  write(root, 'node_modules/@deepseek-ai/dsh/cli.cjs', '')
}

function write(root: string, path: string, content: string): void {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

interface Report {
  ok: boolean
  runDir: string
  steps: Array<{ name: string; ok?: boolean; exitCode?: number; detail?: string; error?: string }>
}

function report(root: string, kind: 'ci' | 'l5'): Report {
  const latest = JSON.parse(readFileSync(join(root, '.tmp', kind, 'last-report.json'), 'utf8')) as Report
  const inside = relative(join(root, '.tmp', kind), latest.runDir)
  assert.ok(inside && !inside.startsWith('..') && !inside.includes(':'))
  assert.deepEqual(JSON.parse(readFileSync(join(latest.runDir, 'report.json'), 'utf8')), latest)
  return latest
}

for (const failure of ['none', 'exit', 'throw', 'missing', 'partial', 'skip', 'wrong-checkout', 'prepare', 'wrong-owner', 'missing-l5', 'corrupt-l5', 'integration', 'missing-l6', 'corrupt-l6', 'batch-l6', 'no-l5', 'batch-l5', 'platform-l5', 'version-l5', 'node-l5', 'owner-hash-l5', 'install-hash-l5', 'replace'] as const) {
  it(`L3 local CI: ${failure} preserves stage order, fail-fast and reports`, () => {
    const root = fixture()
    const integration = failure === 'integration' || failure.endsWith('-l6')
    try {
      installStubHost(root)
      write(root, 'node_modules/typescript/package.json', '{"version":"fixture"}')
      const members = compatibleIntegrationMembers(resolveTarget({surface:'web'}),root)
      const owner = members[0]!
      const { manifest, files } = packageFixture()
      files['package.json'] = JSON.stringify({ ...manifest, name: owner.name, version: failure === 'wrong-owner' ? '0.0.1' : owner.version,
        exports: { ...manifest.exports, './client': './client.js' }, dsh: { ...manifest.dsh, client: { platform: 'web' } } })
      files['client.js'] = '// fixture'
      files['cordis.patch.yml'] = `- insert:\n    - id: notify-web\n      name: '${owner.name}'\n`
      writeFileSync(join(root, 'owner.tgz'), tarball(files))
      if (integration) {
        write(root, 'test/.runtime/runner/l6.js', `
          import {appendFileSync,mkdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';
          export async function runL6(options,context,onReport){
            appendFileSync(process.env.TEST_TRACE,JSON.stringify({name:'l6',options})+'\\n');
            const report=${JSON.stringify(l6ReportFixture(root,members))};
            const set = options.artifacts;
            report.manifestSha256 = ${failure === 'batch-l6' ? "'wrong'" : 'set.hash'};
            report.members[0].sha256 = set.manifest.packages[0].sha256;
            for (const step of report.lifecycle.steps) {
              if (step.name === 'build') { step.name = 'package-contracts'; step.detail = set.hash; }
              if (step.name === 'install-all') step.detail = JSON.stringify([{...report.members[0], actual: 'fixed-copy'}]);
            }
            report.startedAt=new Date().toISOString();report.finishedAt=report.startedAt;report.lifecycle.startedAt=report.startedAt;report.lifecycle.finishedAt=report.startedAt;
            mkdirSync(report.runDir,{recursive:true});
            ${failure==='missing-l6'?'':`writeFileSync(join(report.runDir,'report.json'),${failure==='corrupt-l6'?"'{}'":'JSON.stringify(report)'});`}
            onReport(report);return 0;
          }
        `)
      }
      for (const [file, fn, name] of [
        ['build', 'runBuild', 'type-check'], ['test', 'runTest', 'l1-l3'],
        ['l4', 'runL4', 'l4'], ['l5', 'runL5', 'l5'],
      ]) {
        write(root, ['l4', 'l5'].includes(file!) ? `test/.runtime/runner/${file}.js` : `scripts/.build/commands/${file}.js`, `
          import { appendFileSync } from 'node:fs';
          export async function ${fn}(options, context, onReport) {
            appendFileSync(process.env.TEST_TRACE, JSON.stringify({name: '${name}', options}) + '\\n');
            ${failure === 'exit' && name === 'l1-l3' ? 'return 7;' : ''}
            ${failure === 'throw' && name === 'l4' ? "throw new Error('failed http://127.0.0.1/?token=secret-test-token');" : ''}
            if ('${name}' === 'l5') {
              const report = ${JSON.stringify(l5ReportFixture(root))};
              const set = options.artifacts, pkg = set.manifest.packages[0], suite = report.suites[0];
              report.manifestSha256 = ${failure === 'batch-l5' ? "'wrong'" : 'set.hash'};
              suite.ownerVersion = pkg.version;
              suite.ownerSha256 = pkg.sha256;
              for (const step of suite.report.steps) {
                if (step.name === 'build') { step.name = 'package-contracts'; step.detail = set.hash; }
                if (step.name === 'install-owner') step.detail = JSON.stringify([{name: pkg.name, sha256: ${failure === 'install-hash-l5' ? "'wrong'" : 'pkg.sha256'}, actual: 'fixed-copy'}]);
              }
              ${failure==='version-l5'?"report.suites[0].ownerVersion='wrong-version';":''}
              ${failure==='platform-l5'?"report.platform='wrong-platform';for(const s of report.suites)s.report.platform='wrong-platform';":''}
              ${failure==='node-l5'?"report.node='v24.0.0';for(const s of report.suites)s.report.node=report.node;":''}
              ${failure==='owner-hash-l5'?"report.suites[0].ownerSha256='fixed-hash';":''}
              report.startedAt = new Date().toISOString(); report.finishedAt = report.startedAt;
              for(const suite of report.suites) { suite.report.startedAt = report.startedAt; suite.report.finishedAt = report.startedAt; }
              const fs = await import('node:fs'), path=await import('node:path');fs.mkdirSync(report.runDir,{recursive:true});
              ${failure === 'replace' ? "fs.writeFileSync(path.join(path.dirname(set.path), pkg.path), 'replaced')" : ''}
              ${failure === 'missing-l5' ? '' : failure === 'corrupt-l5' ? "fs.writeFileSync(path.join(report.runDir,'report.json'),'{}');" : "fs.writeFileSync(path.join(report.runDir,'report.json'),JSON.stringify(report));"}onReport(report); return 0;
            }
            if(onReport) {
              const {requiredTestSteps}=await import('../common/harness/test-run.js');
              const fs=await import('node:fs'),path=await import('node:path');
              const runDir=path.join(context.root,'.tmp','${name}','stub');fs.mkdirSync(runDir,{recursive:true});
              const report={version:1,kind:'${name}',ok:true,runDir,startedAt:new Date().toISOString(),cleanup:'retained --keep',steps:requiredTestSteps['${name}'].map(name=>({name,ok:true}))};
              fs.writeFileSync(path.join(runDir,'report.json'),JSON.stringify(report));onReport(report);
            }
            return 0;
          }
        `)
      }
      write(root, 'scripts/.build/commands/test-env.js', `
        import {writeFileSync,mkdirSync} from 'node:fs'; import {join} from 'node:path';
        import {repoRoot} from '../core/repo.js'; import {environmentIds} from '../core/environment-results.js';
        export async function runTestEnv(suite,keep,pnpm,only,onReport) {
          const root=join(repoRoot,'.tmp','environment-tests');mkdirSync(root,{recursive:true});
          const ids=environmentIds('all');
          const results=ids.map(id=>({id,status:'pass',evidence:id+'.json'}));
          for(const id of ids)writeFileSync(join(root,id+'.json'),JSON.stringify({id,passed:true,cleanup:'retained --keep'}));
          ${failure === 'partial' ? 'results.pop();' : ''}
          ${failure === 'skip' ? "results[0].status='skip';" : ''}
          const now=new Date().toISOString();
          const path=join(root,'report.json');writeFileSync(path,JSON.stringify({status:'passed',suite,started:now,ended:now,results,
            node:process.version,typescript:'fixture',platform:process.platform,commit:${failure === 'wrong-checkout' ? "'wrong'" : 'null'},dirty:'no git metadata'}));
          ${failure === 'missing' ? '' : 'onReport(path);'}
          return 0;
        }
      `)
      write(root, 'entry.mjs', `
        import { runCi } from './test/.runtime/runner/ci.js';
        import { runBuild } from './scripts/.build/commands/build.js';
        import { runTest } from './scripts/.build/commands/test.js';
        import { runTestEnv } from './scripts/.build/commands/test-env.js';
        import {appendFileSync,copyFileSync} from 'node:fs'; import {join} from 'node:path';
        import {sourceState,describeArtifact,newBatch,publishManifest,loadArtifacts} from './scripts/.build/core/artifacts.js';
        async function prepareCiArtifacts({root}) {
          appendFileSync(process.env.TEST_TRACE,JSON.stringify({name:'prepare-artifacts'})+'\\n');
          ${failure === 'prepare' ? "throw new Error('preparation failed')" : ''}
          const {batch,directory}=newBatch(root), file='owner.tgz';
          copyFileSync(join(root,file),join(directory,file));
          const path=publishManifest(root,{version:2,scope:'all',batch,createdAt:new Date().toISOString(),source:sourceState(root),fingerprint:{},
            tools:{node:process.version,pnpm:'11.28.5',dsh:${JSON.stringify(workspaceDshVersion)}},packages:[describeArtifact(join(directory,file),file)]});
          return loadArtifacts(root,path);
        }
        process.exitCode = await runCi({ keep: true, timeoutMs: 1234, ${failure === 'no-l5' ? "noL5Reason:'Host-only orchestration change'" : "suites:['notify-web']"},integration:${integration} }, undefined, {runBuild,prepareCiArtifacts,runTest,runTestEnv});
      `)
      const result = runToFiles(process.execPath, [join(root, 'entry.mjs')], {
        env: { ...process.env, DSH_PNPM: join(root, 'pnpm/bin/pnpm.cjs'), TEST_TRACE: join(root, '.trace.jsonl') }, timeoutMs: 10_000,
        stdoutPath: join(root, '.out.log'), stderrPath: join(root, '.err.log'),
      })
      assert.equal(result.status, ['none','integration','no-l5'].includes(failure) ? 0 : failure === 'exit' ? 7 : 1, result.stderr)
      const latest = report(root, 'ci')
      const stages = ['environment', 'type-check', 'prepare-artifacts', 'l1-l3', 'l4', 'l5', 'l6']
      const last = ['missing', 'partial', 'skip', 'wrong-checkout'].includes(failure) ? 'environment'
        : ['prepare', 'wrong-owner'].includes(failure) ? 'prepare-artifacts'
        : failure === 'exit' ? 'l1-l3' : failure === 'throw' ? 'l4' : integration ? 'l6' : 'l5'
      const names = stages.slice(0, stages.indexOf(last) + 1)
      assert.equal(latest.ok, ['none','integration','no-l5'].includes(failure))
      assert.deepEqual(latest.steps.map(step => step.name), names, result.stderr)
      const calls = (existsSync(join(root, '.trace.jsonl')) ? readFileSync(join(root, '.trace.jsonl'), 'utf8').trim() : '').split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { name: string; options: Record<string, unknown> })
      assert.deepEqual(calls.map(call => call.name), names.slice(1).filter(name=>!(failure==='no-l5' && name==='l5')), 'later stages must not start after a failure')
      if (calls.length) assert.deepEqual(calls[0]?.options, { check: true })
      if (calls.length > 2) assert.deepEqual(calls[2]?.options, { kinds: [], build: false })
      if (failure === 'none' || failure === 'integration') {
        assert.deepEqual(calls[3]?.options, { keep: true, timeoutMs: 1234, skipTarball: false })
        const { artifacts, ...options } = calls[4]!.options
        assert.deepEqual(options, { keep: true, timeoutMs: 1234, suites: ['notify-web'] })
        assert.ok(artifacts)
        if (integration) assert.deepEqual(calls[5]?.options, { keep: true, timeoutMs: 1234, artifacts })
      }
      if (failure === 'no-l5') {
        assert.equal((latest.steps.at(-1) as {status?:string})?.status, 'not-applicable')
        assert.equal((latest as unknown as {l5NotApplicableReason:string}).l5NotApplicableReason, 'Host-only orchestration change')
      }
      if (failure === 'throw') {
        assert.match(latest.steps.at(-1)?.error ?? '', /\[redacted\]/)
        assert.ok(!JSON.stringify(latest).includes('secret-test-token'))
        assert.ok(!`${result.stdout}${result.stderr}`.includes('secret-test-token'))
      }
    } finally { removeDir(root) }
  })
}

it('L3 L4: CI accepts role capability evidence and rejects missing, failed or misplaced checks', () => {
  const root = makeTempDir('l4-role-report')
  try {
    const path = join(root, 'report.json')
    const startedAt = new Date().toISOString()
    const steps = ['context', 'prerequisites', 'profile-init', 'install-link', 'role-agent-capability',
      'web-link', 'install-mismatch', 'web-mismatch', 'install-tarball', 'web-tarball', 'cleanup']
      .map(name => ({ name, ok: true, durationMs: 1 }))
    const report = { version: 1, kind: 'l4', ok: true, startedAt, cleanup: 'retained --keep', steps }
    writeFileSync(path, JSON.stringify(report))
    assert.doesNotThrow(() => assertTestReport(path, 'l4', startedAt))
    for (const invalid of [
      steps.filter(step => step.name !== 'role-agent-capability'),
      steps.map(step => step.name === 'role-agent-capability' ? { ...step, ok: false } : step),
      [...steps.slice(0, 4), steps[5], steps[4], ...steps.slice(6)],
    ]) {
      writeFileSync(path, JSON.stringify({ ...report, steps: invalid }))
      assert.throws(() => assertTestReport(path, 'l4', startedAt), /incomplete or failed l4 report/)
    }
  } finally { removeDir(root) }
})

for (const phase of ['build', 'compile-browser', 'prerequisites'] as const) {
  it(`L3 L5: ${phase} writes an accurate per-run and latest report`, () => {
    const root = fixture()
    try {
      write(root, 'scripts/.build/commands/build.js', `export async function runBuild() { return ${phase === 'build' ? 7 : 0}; }`)
      write(root, 'node_modules/typescript/bin/tsc', `process.exit(${phase === 'compile-browser' ? 9 : 0})`)
      // Browser/DSH integration is covered by L5 itself. Here only advance the
      // real orchestrator to its selected failing preparation stage.
      write(root, 'test/.runtime/common/harness/web.js', `
        import { mkdirSync } from 'node:fs';
        export function childEnv() { return {}; }
        export function ensurePnpmShim(context) { mkdirSync(context.home, {recursive: true}); }
        export async function initProfile() {}
        export function runDsh() {}
        export async function serveAndCheck(context, mode) {
          const fs = await import('node:fs'),path=await import('node:path');
          const {readL5Suites}=await import('../../../../scripts/.build/core/l5-contract.js');
          const checks=readL5Suites()['notify-web'][mode].map(name=>({name,ok:true}));
          fs.mkdirSync(path.join(context.runDir,'artifacts',mode),{recursive:true});
          fs.writeFileSync(path.join(context.runDir,'artifacts',mode,'results.json'),JSON.stringify(checks));
          return 'simulated browser';
        }
        export function redactLaunchTokens(text) { return text; }
      `)
      if (phase !== 'prerequisites') installStubHost(root)
      write(root, 'entry.mjs', `
        const { runL5 } = await import('./test/.runtime/runner/l5.js');
        const { loadCommandContext } = await import('./scripts/.build/core/command-context.js');
        const context = loadCommandContext({ testBrowser: 'chromium' }, undefined, process.env, 'test');
        process.exitCode = await runL5({ keep: false, timeoutMs: 1000, suites: ['notify-web'] }, context, undefined, (await import('./scripts/.build/commands/build.js')).runBuild);
      `)
      const result = runToFiles(process.execPath, [join(root, 'entry.mjs')], {
        env: { ...process.env, DSH_CLI: phase === 'prerequisites' ? join(root, 'missing-dsh') : process.execPath },
        timeoutMs: 10_000, stdoutPath: join(root, 'out.log'), stderrPath: join(root, 'err.log'),
      })
      assert.equal(result.status, 1, result.stderr)
      const aggregate = JSON.parse(readFileSync(join(root,'.tmp/l5/last-report.json'),'utf8'));
      const latest = aggregate.suites[0].report as Report
      assert.equal(latest.ok, false)
      assert.equal(latest.steps.at(-1)?.name, phase === 'prerequisites' ? 'context' : phase)
      assert.equal(latest.steps.at(-1)?.ok, false)
    } finally { removeDir(root) }
  })
}

it('L3 L5: a successful process must still supply every successful browser check', () => {
  const root = makeTempDir('browser-results')
  try {
    assert.throws(() => assertBrowserResults(root, 'baseline'), /ENOENT/)
    const good = ['notification-reopen-continues', 'slot-interaction-theme-locale-reload', 'question-real-tool-sse', 'question-ptc-received-sse', 'question-leader-handover',
      'legacy-question-identity-three-tabs', 'completion-goal', 'completion-subagents',
      'mainview-completion-retract', 'approval-live-service', 'question-hide-cross-page',
      'notification-en', 'notification-zh', 'notification-denied']
      .map(name => ({ name, ok: true }))
    for (const invalid of [[], good.filter(entry => entry.name !== 'completion-goal'), good.filter(entry => entry.name !== 'completion-subagents'), good.slice(1), [...good, good[0]], good.map((entry, i) => i === 1 ? { ...entry, ok: false } : entry), [good[0], good[1], good[1], good[3]]]) {
      write(root, 'results.json', JSON.stringify(invalid))
      assert.throws(() => assertBrowserResults(root, 'fixture'), /incomplete or failed/)
    }
    write(root, 'results.json', JSON.stringify(good))
    assert.doesNotThrow(() => assertBrowserResults(root, 'fixture'))
    write(root, 'results.json', JSON.stringify([{ name: 'no-custom-plugins', ok: true }]))
    assert.doesNotThrow(() => assertBrowserResults(root, 'baseline'))
  } finally { removeDir(root) }
})

for (const failure of ['owned process group still has executable members', 'Web port still accepts connections', 'tracked-browser']) {
  it(`L3 L5 unconfirmed teardown stops before the next suite: ${failure}`, () => {
    const root = fixture()
    try {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'plugins/codex-login/package.json'), 'utf8'))
      manifest.dsh.targets.platforms = ['linux', 'mac', 'windows']
      write(root, 'plugins/codex-login/package.json', JSON.stringify(manifest))
      installStubHost(root)
      write(root, 'test/.runtime/common/harness/web.js', `
        import {UnconfirmedTestExit} from './failure.js';
        export function childEnv(){return {}}
        export function ensurePnpmShim(){}
        export async function initProfile(){}
        export async function runDsh(){}
        import {startToFiles,stopOwnedTree} from '../../../../scripts/.build/core/exec.js';
        import {join} from 'node:path';
        let child;
        export async function serveAndCheck(context){
          ${failure === 'tracked-browser' ? "child=startToFiles(process.execPath,['-e','setInterval(()=>{},1000)'],{ownProcessTree:true,stdoutPath:join(context.logDir,'tracked.out'),stderrPath:join(context.logDir,'tracked.err')});throw new Error('browser command cleanup incomplete');" : `throw new UnconfirmedTestExit(${JSON.stringify(failure)});`}
        }
        export async function disposeFixture(){if(child) await stopOwnedTree(child.child)}
      `)
      write(root, 'entry.mjs', `
        import {runL5} from './test/.runtime/runner/l5.js';
        import {loadCommandContext} from './scripts/.build/core/command-context.js';
        try { process.exitCode=await runL5({keep:false,suites:['codex-login','codex-quota']},loadCommandContext({testBrowser:'chromium'},undefined,process.env,'test'),undefined,async()=>0); } finally { await (await import('./test/.runtime/common/harness/web.js')).disposeFixture(); }
      `)
      const result = runToFiles(process.execPath, [join(root, 'entry.mjs')], { timeoutMs: 10000, stdoutPath: join(root, 'out.log'), stderrPath: join(root, 'err.log') })
      assert.equal(result.status, 1, result.stderr)
      const report = JSON.parse(readFileSync(join(root,'.tmp/l5/last-report.json'),'utf8'))
      assert.equal(report.suites.length, 1)
      assert.equal(report.suites[0].report.terminal, true)
      assert.equal(report.suites[0].id, 'codex-login')
    } finally { removeDir(root) }
  })
}


for (const options of [{suites:[]}, {suites:[],noL5Reason:' '}, {suites:['notify-web'],noL5Reason:' '}, {suites:['notify-web'],noL5Reason:'Host only'}]) {
  it('L3 CI rejects absent or conflicting scope before starting environment stages: '+JSON.stringify(options), () => {
    const root=fixture()
    try {
      write(root,'entry.mjs',`import {runCi} from './test/.runtime/runner/ci.js';try{await runCi({keep:false,...${JSON.stringify(options)}});process.exitCode=99}catch(e){console.log(e.message)}`)
      const result=runToFiles(process.execPath,[join(root,'entry.mjs')],{env:{...process.env,DSH_PNPM:join(root,'pnpm/bin/pnpm.cjs')},timeoutMs:10000,stdoutPath:join(root,'out.log'),stderrPath:join(root,'err.log')})
      assert.equal(result.status,0,result.stderr)
      assert.equal(existsSync(join(root,'.tmp/ci')),false)
      assert.match(result.stdout,/select an L5|no-l5-reason/)
    }finally{removeDir(root)}
  })
}

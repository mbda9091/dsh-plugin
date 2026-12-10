import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runtimeFixture } from '../harness/runtime-fixture.js'
import { repoRoot, removeDir } from '../harness/tmp.js'
import { integrationMembers } from '../../../.runtime/runner/l6-scenarios.js'
import { l6ReportFixture } from '../harness/l6-report.js'
import { runToFiles } from '../../../../scripts/.build/core/exec.js'

for (const failure of ['malformed-success', 'partial-failure', 'extra-bundle'] as const) {
  it(`L3 L6 ${failure} retains truthful evidence and owned data`, () => {
    const f = runtimeFixture()
    const write = (path:string,value:string) => {mkdirSync(dirname(join(f.root,path)),{recursive:true});writeFileSync(join(f.root,path),value)}
    try {
      for(const path of ['scripts/.build','test/.runtime','test/contracts'])cpSync(join(repoRoot,path),join(f.root,path),{recursive:true})
      for(const plugin of ['notify-web','codex-login','role-agent']) {
        mkdirSync(join(f.root,'plugins',plugin),{recursive:true});cpSync(join(repoRoot,'plugins',plugin,'package.json'),join(f.root,'plugins',plugin,'package.json'))
      }
      const members=integrationMembers(),browser=l6ReportFixture(f.root,members).browser as {passed:boolean;scenarios:Array<Record<string,unknown>>}
      if(failure==='malformed-success') browser.scenarios=[]
      else {browser.passed=false;browser.scenarios[1]={id:'I2',status:'failed',checks:[],error:'controlled combination conflict'};for(const s of browser.scenarios.slice(2)){s.status='not-run';s.checks=[];s.reason='earlier failure'}}
      write('test/src/integration/l6/browser.mjs',`
        import fs from 'node:fs';import path from 'node:path';
        fs.mkdirSync(process.env.DSH_E2E_ARTIFACTS,{recursive:true});fs.writeFileSync(path.join(process.env.DSH_E2E_ARTIFACTS,'results.json'),${JSON.stringify(JSON.stringify(browser))});
        fs.writeFileSync(${JSON.stringify(join(f.root,'browser-started'))},'started');process.exitCode=${failure==='partial-failure'?1:0};
      `)
      write('scripts/.build/commands/build.js','export async function runBuild(){return 0}')
      write('test/.runtime/common/harness/web.js',`
        import fs from 'node:fs';import path from 'node:path';
        export function ensurePnpmShim(){}
        export function childEnv(){return process.env}
        export async function initProfile(){}
        const bundles=[];
        export async function runDsh(c,label,args){
          if(args.includes('--dump-config'))return {stdout:${JSON.stringify(members.map(m=>`- id: ${m.name.split('/').at(-1)}\n  name: '${m.name}'\n`).join(''))}};
          const target=args.at(-1),name=target.includes('test/fixtures')?target.endsWith('web-ui-support')?'@mbda9091/web-ui-support':target.endsWith('web-hello')?'@mbda9091/web-hello':'@mbda9091/role-agent-contract':JSON.parse(fs.readFileSync(path.join(target,'package.json'),'utf8')).name;
          bundles.push(name);const dir=path.join(c.home,'profiles/web');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dsh:{profile:{bundles:[...bundles,${failure==='extra-bundle'?"'@unexpected/bundle'":"...[]"}]}}}));return {stdout:''};
        }
        export async function serveAndCheck(c,label,check){return check('http://127.0.0.1:1/','')}
      `)
      write('entry.mjs',`
        import {runL6} from './test/.runtime/runner/l6.js';import {loadCommandContext} from './scripts/.build/core/command-context.js';
        process.exitCode=await runL6({keep:false},loadCommandContext({testBrowser:'chromium'},undefined,process.env,'test'));
      `)
      const result=runToFiles(process.execPath,[join(f.root,'entry.mjs')],{timeoutMs:10000,stdoutPath:join(f.root,'out.log'),stderrPath:join(f.root,'err.log')})
      assert.equal(result.status,1,result.stderr)
      const report=JSON.parse(readFileSync(join(f.root,'.tmp/l6/last-report.json'),'utf8'))
      assert.equal(report.ok,false);assert.ok(existsSync(report.lifecycle.home));assert.match(report.cleanup,/retained failure/)
      if(failure==='extra-bundle') {assert.equal(existsSync(join(f.root,'browser-started')),false);assert.ok(report.installedBundles.includes('@unexpected/bundle'))}
      if(failure==='partial-failure') {assert.equal(report.browser.scenarios[0].status,'passed');assert.equal(report.browser.scenarios[1].status,'failed');assert.equal(report.browser.scenarios[2].status,'not-run')}
      if(failure==='malformed-success')assert.equal(report.lifecycle.steps.at(-1).name,'integration')
    } finally {removeDir(f.root)}
  })
}

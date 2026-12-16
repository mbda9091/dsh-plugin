import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture, sourceRoot, snapshot } from '../../../scripts/.build/test/harness/environment.js'
import { prepareDevelopment } from '../dev/development.js'
import { packageEnvironment, preparePackageEnvironment } from '../../../scripts/.build/test/harness/package-environment.js'
import { startToFiles, sleep, stopChild, waitForExit, waitForHttpClosed } from "../../../scripts/.build/shared/exec.js"

export function prepareIsolation(f: ReturnType<typeof fixture>, real = false) {
  const d = prepareDevelopment(f)
  if (real) {
    assert.ok(process.env.DSH_ENV_TEST_PNPM, 'real suite requires --pnpm-script')
    const dependency = join(f.root, 'node_modules/@deepseek-ai/dsh')
    rmSync(dependency, { recursive: true })
    symlinkSync(realpathSync(join(sourceRoot, 'node_modules/@deepseek-ai/dsh')), dependency, process.platform === 'win32' ? 'junction' : 'dir')
    d.env.DSH_PNPM = process.env.DSH_ENV_TEST_PNPM!
  } else {
    writeFileSync(d.entry, `const fs=require('node:fs'),path=require('node:path');
      if(process.argv.includes('--dump-config')){fs.mkdirSync(process.env.DSH_PROFILE_DIR,{recursive:true});console.log('@deepseek-ai/dsh-base @deepseek-ai/dsh-web-app')}
      else {const server=require('node:http').createServer((req,res)=>res.end('ready'));server.listen(0,'127.0.0.1',()=>console.log('dsh web: http://127.0.0.1:'+server.address().port+'/'));}`)
  }
  f.writeLegacySentinel()
  const development = join(f.root, '.local/dsh-dev'); mkdirSync(development, { recursive: true }); writeFileSync(join(development, 'sentinel'), 'persistent')
  // Explicit simulated system package settings are shared across all runs in this fixture.
  // DSH personal files remain protected by the read audit below.
  const shared = join(f.root, '.shared-package'); preparePackageEnvironment(shared)
  const env: NodeJS.ProcessEnv = { ...packageEnvironment(d.env, shared), DSH_PATCH: f.paths.patch, DSH_WEB_PORT: '1', DSH_STORE: f.personal }
  mkdirSync(join(shared, 'config/pnpm'), { recursive: true })
  writeFileSync(join(shared, 'config/pnpm/config.yaml'), 'networkConcurrency: 7\n')
  const audit = join(f.root, 'read-audit.cjs')
  writeFileSync(audit, `const fs=require('node:fs'),path=require('node:path');
    const check=p=>{if(typeof p==='string'&&path.resolve(p).startsWith(${JSON.stringify(f.personal)}))throw new Error('personal read blocked: '+p)};
    for(const name of ['readFileSync','readFile','openSync','open']){const orig=fs[name];fs[name]=function(p,...args){check(p);return orig.call(this,p,...args)}}
    for(const name of ['readFile','open']){const orig=fs.promises[name];fs.promises[name]=function(p,...args){check(p);return orig.call(this,p,...args)}}
    require('node:module').syncBuiltinESMExports();`)
  Object.assign(env, { NODE_OPTIONS: `--require ${JSON.stringify(audit)}` })
  const script = join(f.root, 'isolation-worker.mjs')
  const runtime = (name: string) => JSON.stringify(pathToFileURL(join(sourceRoot, 'scripts/.build/test/harness', `${name}.js`)).href)
  const mod = (name: string) => JSON.stringify(pathToFileURL(join(sourceRoot, 'scripts/.build', `${name}.js`)).href)
  writeFileSync(script, `
    import fs from 'node:fs'; import {dirname,join} from 'node:path';
    import {loadCommandContext,configuredDsh} from ${mod('command-context')};
    import {startWork,finishWork} from ${mod('test/test-storage')};
    import {childEnv,ensurePnpmShim,initProfile,runDsh,serveAndCheck} from ${runtime('web')};
    import {runToFilesAsync,sleep} from ${mod('shared/exec')};
    const [root,id,mode]=process.argv.slice(2), runDir=startWork(root,id), home=join(runDir,'home');
    const settings={...loadCommandContext({},root,process.env,'test'),workDir:runDir};
    const control=new AbortController(), {signal}=control;
    process.once('SIGINT',()=>control.abort()); process.once('SIGTERM',()=>control.abort());
    const c={settings,runner:configuredDsh(settings,true),runDir,home,logDir:runDir,signal,options:{timeoutMs:60000}};
    const result={ok:false,runDir:dirname(runDir),home};
    try {
      fs.mkdirSync(home);ensurePnpmShim(c);await initProfile(c,'init',home);
      const env=childEnv(c,c.home);
      if(mode==='probe') {
        const store=await runToFilesAsync(process.execPath,[settings.config.tools.pnpmScript,'store','path'],{cwd:c.runDir,env,timeoutMs:30000,stdoutPath:join(c.logDir,'store.out'),stderrPath:join(c.logDir,'store.err')});
        if(store.status!==0||!store.stdout.trim().startsWith(env.pnpm_config_store_dir))throw new Error('pnpm ignored shared store: '+store.stdout+store.stderr);
        const config=await runToFilesAsync(process.execPath,[settings.config.tools.pnpmScript,'config','get','network-concurrency'],{cwd:c.runDir,env,timeoutMs:30000,stdoutPath:join(c.logDir,'config.out'),stderrPath:join(c.logDir,'config.err')});
        if(config.status!==0||config.stdout.trim()!=='7')throw new Error('pnpm ignored shared system configuration');
        result.pnpmChecked=true;
      }
      fs.writeFileSync(join(root,id+'.env.json'),JSON.stringify({home:env.DSH_HOME,profile:env.DSH_PROFILE_DIR,store:env.pnpm_config_store_dir,userconfig:env.npm_config_userconfig,globalconfig:env.npm_config_globalconfig,config:env.XDG_CONFIG_HOME,patch:env.DSH_PATCH,web:env.DSH_WEB_URL}));
      if(mode==='install-fail') await runDsh(c,'install',['plugin','--profile','web','add',join(root,'missing-package.tgz')],home);
      if(mode==='start-fail') c.runner.build=()=>[c.runner.source,'web','--host','not-a-real-host.invalid'];
      await serveAndCheck(mode==='timeout'?{...c,options:{timeoutMs:1}}:c,'server',async url=>{
        fs.writeFileSync(join(root,id+'.ready'),JSON.stringify({runDir:c.runDir,home:c.home,url:url.replace(/\\?.*$/,''),pid:process.pid}));
        if(mode==='interrupt') {process.emit('SIGINT'); c.signal.throwIfAborted()}
        if(mode==='hold') while(!fs.existsSync(join(root,id+'.release'))){c.signal.throwIfAborted();await sleep(50)}
        if(mode==='check-fail') throw new Error('fake http://localhost/?token=FAKE_TOKEN Bearer FAKE_BEARER');
        return 'HTTP ready';
      });
      result.ok=true;
    } catch(error) {result.error=String(error);process.exitCode=1}
    result.cleanup=signal.aborted?'interrupted':result.ok?'passed':'failed';
    finishWork(root,id,result.cleanup);
    fs.writeFileSync(join(root,id+'.report.json'),JSON.stringify(result));
  `)
  return { script, env, development, shared }
}

export async function isolationWorker(root: string, prepared: ReturnType<typeof prepareIsolation>, id: string, mode = 'success') {
  const started = startToFiles(process.execPath, [prepared.script, root, id, mode], {
    cwd: root, env: prepared.env, stdoutPath: join(root, `${id}.out`), stderrPath: join(root, `${id}.err`),
  })
  const finish = async () => {
    try { await waitForExit(started.child, 120_000) } finally { await stopChild(started.child) }
    assert.ok(existsSync(join(root, `${id}.report.json`)), readFileSync(join(root, `${id}.err`), 'utf8'))
    const report = JSON.parse(readFileSync(join(root, `${id}.report.json`), 'utf8'))
    assert.equal(started.child.exitCode, report.ok ? 0 : 1)
    const ready = join(root, `${id}.ready`)
    if (existsSync(ready)) await waitForHttpClosed(JSON.parse(readFileSync(ready, 'utf8')).url, 5000)
    return report
  }
  const ready = async () => {
    for (let i = 0; i < 1200; i++) {
      const path = join(root, `${id}.ready`)
      if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'))
      if (started.child.exitCode !== null) throw new Error(readFileSync(join(root, `${id}.err`), 'utf8'))
      await sleep(100)
    }
    throw new Error('worker readiness timeout')
  }
  return { started, finish, ready, release: () => writeFileSync(join(root, `${id}.release`), '') }
}

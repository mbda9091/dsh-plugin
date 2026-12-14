import assert from 'node:assert/strict'
import { it } from 'node:test'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { artifactFixture, packageFixture, tarball, verificationFixture } from '../harness/artifacts.js'
import { runtimeFixture } from '../harness/runtime-fixture.js'
import { l5ReportFixture } from '../harness/l5-report.js'
import { l6ReportFixture } from '../harness/l6-report.js'
import { removeDir } from '../harness/tmp.js'
import { newBatch, describeArtifact, publishManifest, sourceState, loadArtifacts } from '../../../../scripts/.build/core/artifacts.js'
import type { ArtifactSet } from '../../../../scripts/.build/core/artifacts.js'
import { scopedPackageCoverage, scopedFeatureCoverage, validateVerification, validateLegacyVerification } from '../../../../scripts/.build/core/verification-contract.js'
import type { ScopedVerification } from '../../../../scripts/.build/core/verification-contract.js'
import { artifactIntegrationMembers, compatibleIntegrationMembers } from '../../../../scripts/.build/core/l6-contract.js'
import { resolveTarget } from '../../../../scripts/.build/core/targets.js'

function batch(root:string,host:string):ArtifactSet {
  const {batch,directory}=newBatch(root),target=resolveTarget({surface:'web'})
  const packages=compatibleIntegrationMembers(target).map((member,i)=>{
    const p=packageFixture(),manifest={...p.manifest,name:member.name,version:member.version,exports:{...p.manifest.exports,...(member.client?{'./client':'./client.js'}:{})},dsh:{...p.manifest.dsh,...(member.client?{client:{platform:'web'}}:{})}}
    p.files['package.json']=JSON.stringify(manifest);if(member.client)p.files['client.js']='// controlled fixed-client data fixture'
    p.files['cordis.patch.yml']=`- insert:\n    - id: ${member.name.split('/').at(-1)}\n      name: '${member.name}'\n`
    const file=`fixture-${i}.tgz`;writeFileSync(join(directory,file),tarball(p.files));return describeArtifact(join(directory,file),file)
  })
  const path=publishManifest(root,{version:1,batch,createdAt:new Date().toISOString(),source:sourceState(root),tools:{node:process.version,pnpm:'11.28.5',dsh:host},packages})
  return loadArtifacts(root,path)
}
function scopedRecord(set:ArtifactSet,host:string,ids:string[]):ScopedVerification {
  const target=resolveTarget({surface:'web'}),base=verificationFixture(set),l5=ids.length?l5ReportFixture(set.root,ids):undefined
  if(l5){
    l5.manifestSha256=set.hash
    for(const suite of l5.suites){
      const pkg=set.manifest.packages.find(p=>p.name===suite.owner)!
      suite.ownerVersion=pkg.version;suite.ownerSha256=pkg.sha256
      for(const step of suite.report.steps){if(step.name==='build'){step.name='package-contracts';step.detail=set.hash}if(step.name==='install-owner')step.detail=JSON.stringify([{name:pkg.name,sha256:pkg.sha256,actual:'fixed-copy'}])}
    }
  }
  const members=artifactIntegrationMembers(set,target),l6=members?l6ReportFixture(set.root,members):undefined
  if(l6){
    l6.host=host;l6.manifestSha256=set.hash
    for(const step of l6.lifecycle.steps){if(step.name==='build'){step.name='package-contracts';step.detail=set.hash}if(step.name==='install-all')step.detail=JSON.stringify(members!.map(p=>({name:p.name,sha256:p.sha256,actual:'fixed-copy'})))}
  }
  return {...base,tools:{...base.tools,dsh:host},requestedSuites:ids,functions:{l4:base.functions.l4,...(l5?{l5}:{})},
    integration:l6?{status:'passed',report:l6}:{status:'not-run',reason:'partial batch'},
    environment:[base.functions.l4!,...(l5?[l5]:[])].map(r=>({kind:r.kind,cleanup:r.cleanup,steps:['context','profile-init','install-artifacts','cleanup']})),
    coverage:scopedPackageCoverage(set,target,host,ids),featureCoverage:scopedFeatureCoverage(set,target,ids),finishedAt:new Date().toISOString()}
}
it('L3 v2 coverage requires full-batch L6, keeps features separate and rejects forged combination evidence',()=>{
  const f=runtimeFixture()
  try {
    const host=JSON.parse(readFileSync(join(f.root,'package.json'),'utf8')).devDependencies['@deepseek-ai/dsh'] as string
    const set=batch(f.root,host),target=resolveTarget({surface:'web'}),ids=set.manifest.packages.some(p=>p.name==='@mbda9091/codex-login')?['codex-quota']:['notify-web']
    const good=scopedRecord(set,host,ids)
    assert.doesNotThrow(()=>validateVerification(set,good,target,host,[]))
    const check=(value:unknown)=>validateVerification(set,value,target,host,[])
    const mutate=(fn:(v:typeof good)=>void)=>{const v=structuredClone(good);fn(v);assert.throws(()=>check(v))}
    mutate(v=>{v.integration={status:'not-run',reason:'skipped'}})
    mutate(v=>{if(v.integration.status==='passed')v.integration.report.manifestSha256='wrong'})
    mutate(v=>{if(v.integration.status==='passed')v.integration.report.members.pop()})
    mutate(v=>{if(v.integration.status==='passed')v.integration.report.lifecycle.steps.find(s=>s.name==='install-all')!.detail='[]'})
    mutate(v=>{if(v.integration.status==='passed')v.integration.report=v.functions.l5 as never})
    mutate(v=>{v.featureCoverage.push({id:'unrequested-feature',owner:'@mbda9091/notify-web',sha256:'wrong',status:'passed'})})
    mutate(v=>{v.requestedSuites.push(v.requestedSuites[0]!);v.functions.l5!.requestedSuites=[...v.requestedSuites]})
    mutate(v=>{v.requestedSuites=[];delete v.functions.l5;v.environment=v.environment.filter(e=>e.kind!=='l5');v.featureCoverage=scopedFeatureCoverage(set,target,[]);v.coverage=scopedPackageCoverage(set,target,host,[])})
    mutate(v=>{v.contracts=[]})
    mutate(v=>{v.environment=[]})
    mutate(v=>{v.requestedSuites=['codex-login']})
    assert.throws(()=>check({...good,version:1}),/legacy/)
    if(ids[0]==='codex-quota')assert.throws(()=>validateVerification(set,good,target,host,['@mbda9091/codex-login']),/uncovered artifact package/)
  } finally{removeDir(f.root)}
})
it('L3 partial fixed batch cannot borrow L6 and legacy evidence is explicit historical validation only',()=>{
  const f=runtimeFixture()
  try{
    const set=artifactFixture(f.root),target=resolveTarget({surface:'web'}),host='0.2.1-rc.2',good=scopedRecord(set,host,[])
    assert.doesNotThrow(()=>validateVerification(set,good,target,host,['@mbda9091/alpha']))
    const members=compatibleIntegrationMembers(target)
    assert.throws(()=>validateVerification(set,{...good,integration:{status:'passed',report:l6ReportFixture(f.root,members)}},target,host,[]),/partial batch/)
    assert.throws(() => validateLegacyVerification(set, { ...good, version: 1 }, target, host, []), /incompatible/)
    for (const node of ['v24.16.0', 'v26.15.1', process.versions.node]) {
      // Rebind the sample to the new manifest hash, so a stale hash cannot mask a version bug.
      writeFileSync(set.path, JSON.stringify({ ...set.manifest, tools: { ...set.manifest.tools, node } }))
      const other = loadArtifacts(f.root, set.path)
      const sample = scopedRecord(other, host, [])
      assert.throws(() => validateVerification(other, sample, target, host, []), /incompatible/)
      sample.tools.node = node
      sample.functions.l4!.node = node
      assert.throws(() => validateVerification(other, sample, target, host, []), /incompatible/)
      if (node === 'v24.16.0') {
        const legacy = { ...sample, version: 1 }
        assert.doesNotThrow(() => validateLegacyVerification(other, legacy, target, host, ['@mbda9091/alpha']))
        assert.throws(() => validateVerification(other, legacy, target, host, ['@mbda9091/alpha']), /legacy/)
      }
    }
  }finally{removeDir(f.root)}
})

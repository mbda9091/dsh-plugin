import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { integrationMembers } from '../../../../test/.runtime/runner/l6-scenarios.js'
import { assertL6Report } from '../../../../scripts/.build/core/l6-contract.js'
import { resolveTarget } from '../../../../scripts/.build/core/targets.js'
import { artifactFixture } from '../harness/artifacts.js'
import { l6ReportFixture } from '../harness/l6-report.js'
import { l5ReportFixture } from '../harness/l5-report.js'
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

it('L3 L6 discovers the compatible active roster and rejects incomplete fixed batches without source fill', () => {
  const root = makeTempDir('l6-roster')
  try {
    const target = resolveTarget({ surface: 'web' })
    const members = integrationMembers(undefined, target)
    assert.ok(members.some(m => m.name === '@mbda9091/notify-web'))
    for (const plugin of ['notify-web', 'codex-login', 'role-agent']) {
      mkdirSync(join(root,'plugins',plugin),{recursive:true}); cpSync(join(repoRoot,'plugins',plugin,'package.json'),join(root,'plugins',plugin,'package.json'))
    }
    mkdirSync(join(root,'plugins','added'),{recursive:true})
    const added = { name: '@fixture/added', version: '1.0.0', dsh: { bundle: {patch:'./cordis.patch.yml'}, targets: { surfaces: ['web'], platforms: [target.platform] } } }
    writeFileSync(join(root,'plugins/added/package.json'),JSON.stringify(added))
    assert.ok(integrationMembers(undefined,target,root).some(m=>m.name===added.name))
    const set = artifactFixture(root)
    assert.throws(()=>integrationMembers(set,target,root),/manifest missing compatible combination member/)
    assert.equal(set.manifest.packages.length,1)
  } finally { removeDir(root) }
})

it('L3 L6 rejects independent reports, missing members/scenarios, fake applicability and failed cleanup', () => {
  const root=makeTempDir('l6-report')
  try {
    const members=integrationMembers(),good=l6ReportFixture(root,members)
    assert.doesNotThrow(()=>assertL6Report(good,members,{host:good.host,target:resolveTarget({surface:'web'})}))
    assert.throws(()=>assertL6Report(l5ReportFixture(root),members,{host:good.host,target:resolveTarget({surface:'web'})}))
    const mutate=(fn:(value:typeof good)=>void)=>{const value=structuredClone(good);fn(value);assert.throws(()=>assertL6Report(value,members,{host:good.host,target:resolveTarget({surface:'web'})}))}
    for (const node of ['v24.16.0', 'v26.15.1', process.versions.node]) {
      mutate(v => { v.node = node; v.lifecycle.node = node })
    }
    mutate(v => { v.lifecycle.node = 'v26.15.1' })
    mutate(v=>{v.installedMembers.pop()})
    mutate(v=>{v.installedBundles.push('@unexpected/plugin')})
    mutate(v=>{v.lifecycle.home=''})
    mutate(v=>{v.host='unavailable'})
    mutate(v=>{v.manifestSha256='invented'})
    mutate(v=>{v.members.pop()})
    mutate(v=>{v.lifecycle.steps.splice(4,1)})
    mutate(v=>{v.lifecycle.terminal=true})
    mutate(v=>{v.cleanup='failed'})
    mutate(v=>{v.target.platform='not-this-platform'})
    const noEvidence=structuredClone(good);for(const scenario of (noEvidence.browser as {scenarios:Array<Record<string,unknown>>}).scenarios) delete scenario.evidence;assert.throws(()=>assertL6Report(noEvidence,members,{host:good.host,target:resolveTarget({surface:'web'})}))
    const browser=good.browser as {scenarios:Array<{id:string;status:string;checks:string[]}>;errors:string[]}
    for(const change of ['missing','skipped','wrong-check','console-error']) {
      const value=structuredClone(good), b=value.browser as typeof browser
      if(change==='missing') b.scenarios.pop()
      if(change==='skipped') b.scenarios[0]!.status='not-applicable'
      if(change==='wrong-check') b.scenarios[0]!.checks=[]
      if(change==='console-error') b.errors.push('slot crashed')
      assert.throws(()=>assertL6Report(value,members,{host:good.host,target:resolveTarget({surface:'web'})}))
    }
  } finally {removeDir(root)}
})

it('L3 L6 rejects legacy or wrong-host fixed manifests before creating a test profile', async () => {
  const {runtimeFixture}=await import('../harness/runtime-fixture.js')
  const {loadCommandContext}=await import('../../../../scripts/.build/core/command-context.js')
  const {runL6}=await import('../../../../test/.runtime/runner/l6.js')
  const {existsSync}=await import('node:fs')
  const f=runtimeFixture()
  try {
    const set=artifactFixture(f.root),settings=loadCommandContext({},f.root,f.env,'test')
    await assert.rejects(runL6({keep:false,artifacts:set},settings),/exact declared DSH host/)
    set.manifest.tools.dsh='0.0.0-wrong'
    await assert.rejects(runL6({keep:false,artifacts:set},settings),/exact declared DSH host/)
    assert.equal(existsSync(join(f.root,'.tmp/l6')),false)
  } finally {removeDir(f.root)}
})

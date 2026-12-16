import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function checkRecovery({ api, bank, report, wait, restart, restoreBackup, poll }) {
 await api(`/v1/default/banks/${bank}`,'PUT',{name:'Synthetic recovery acceptance'})
 const operation=randomUUID(),items=[0,1,2,3].map(i=>({document_id:'recovery-'+i,content:Array.from({length:20},(_,n)=>`合成恢复记录${i}-${n}：星舟第${i}组第${n}次会议决定把阅读辅助子项目${n}的负责人设为测试人物${i}-${n}，下次讨论将在星期四进行。`).join('\n'),tags:['scope:conversation']}))
 await api(`/v1/default/banks/${bank}/memories`,'POST',{async:true,operation_id:operation,items})
 let observed
 for(let n=0;n<600;n++){
  const list=await api(`/v1/default/banks/${bank}/operations?limit=100&exclude_parents=true`)
  const running=list.operations?.find(x=>x.status==='processing')
  observed=running?'processing':(await api(`/v1/default/banks/${bank}/operations/${operation}`)).status
  if(running){report.observedProcessingChild=running.id;break}
  if(observed==='completed')break
  await wait(100)
 }
 assert.equal(observed,'processing','Did not observe an in-flight operation; cannot claim crash recovery')
 await restart(); await poll(bank, operation)
 report.checks.inFlightCrashRecovered=true;console.log('in-flight crash recovery PASS')
 const query={query:'阅读辅助项目下一次讨论的日期是什么？',budget:'low',max_tokens:2000}
 const before=await api(`/v1/default/banks/${bank}/memories/recall`,'POST',query)
 assert.ok(before.results.some(r=>r.document_id?.startsWith('recovery-')))
 const ids=before.results.map(r=>r.id).sort()
 const replay=await api(`/v1/default/banks/${bank}/memories`,'POST',{async:true,operation_id:operation,items});assert.equal(replay.operation_id,operation);await poll(bank,operation)
 const after=await api(`/v1/default/banks/${bank}/memories/recall`,'POST',query)
 assert.deepEqual(after.results.map(r=>r.id).sort(),ids)
 report.checks.recoveredOperationReplayNoNewFacts=true
 await restoreBackup()
 const restored=await api(`/v1/default/banks/${bank}/memories/recall`,'POST',query)
 assert.deepEqual(restored.results.map(r=>r.id).sort(),ids)
 report.checks.backupRestoreRetainsSources=true;console.log('backup/restore PASS')
}

export async function checkLoad({ api, loadBank, report, poll, sampleResources, status }) {
  await api(`/v1/default/banks/${loadBank}`,'PUT',{name:'Synthetic index-only capacity acceptance'})
  await api(`/v1/default/banks/${loadBank}/config`,'PATCH',{updates:{retain_extraction_mode:'chunks',enable_observations:false,enable_auto_consolidation:false}})
  let count=0
  for(const target of [1000,10000]){
   const start=performance.now(),resources=[]
   while(count<target){
    const batch=Array.from({length:Math.min(500,target-count)},(_,i)=>{const n=count+i;return{document_id:`load-${n}`,content:`合成索引容量记录${n}。第${n}号阅读项目本周关注无障碍标注与段落导航，下一阶段验证语音朗读，项目编号M3-${n}。`}})
    const op=randomUUID();await api(`/v1/default/banks/${loadBank}/memories`,'POST',{async:true,operation_id:op,items:batch});await poll(loadBank,op,900);count+=batch.length;console.log(`load indexed ${count}/${target}`)
    resources.push(await sampleResources())
   }
   const times=[]
   for(let q=0;q<20;q++){const t=performance.now();await api(`/v1/default/banks/${loadBank}/memories/recall`,'POST',{query:`项目M3-${q*37}下一阶段关注什么？`,budget:'low',max_tokens:2000});times.push(performance.now()-t)}
   times.sort((a,b)=>a-b)
   const stats=await status()
   report.load.push({documents:count,mode:'chunks, no generation; capacity only, not extraction quality',incrementalIndexMs:Math.round(performance.now()-start-times.reduce((a,b)=>a+b,0)),queries:20,p50Ms:Math.round(times[9]),p95Ms:Math.round(times[18]),resources,resourceScope:'Sample after each batch, not a continuous peak measurement',composeStatus:stats})
   console.log(`load ${count} p50=${Math.round(times[9])} p95=${Math.round(times[18])}`)
  }
}

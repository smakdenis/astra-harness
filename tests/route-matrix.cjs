'use strict'
// Exercise the same self-test used in the remote client's active profile.
// The nine slots use example capabilities. No provider SDK or endpoint.
const assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {policy}=require(root+'core.ts')
const {routeAudit}=require(root+'selftest.ts')
const {inspect,passModels}=require(root+'catalog.ts')
async function run(){
  const ids=[...passModels],p=policy({discover:true,plans:['vercel'],maxRequests:8})
  assert.equal(ids.length,9)
  const totals={masks:2**ids.length,scenarios:0,planned:0,blocked:0,reviews:0,requests:0}
  for(let mask=0;mask<totals.masks;mask++){
    const models=ids.map((id,i)=>({
      id,providerID:'vercel',enabled:!!(mask&(1<<i)),limit:{context:96000,output:8192},
      capabilities:{input:/kimi|5\.4/.test(id)?['text','image']:['text'],output:['text'],tools:true}
    }))
    const {pool}=await inspect({models,providers:[{id:'vercel'}],connection:async()=>({type:'credential',method:'key'}),
      quota:async()=>'ready',cooldown:new Map()},p)
    const enabled=new Set(models.filter(m=>m.enabled).map(m=>'vercel/'+m.id))
    const audit=routeAudit(pool,p)
    assert.equal(audit.models,enabled.size)
    assert.equal(audit.issues,0,'unexpected routing issue mask '+mask)
    for(const row of audit.rows){
      assert(!row.blocked||!row.routes.length,row.id)
      assert(row.routes.every(r=>r==='local'||enabled.has(r.split('#')[0])),row.id+' disabled slot mask '+mask)
      if(row.stages.includes('review'))totals.reviews++
      if(row.blocked)totals.blocked++
      else totals.planned++
    }
    totals.scenarios+=audit.count
    totals.requests+=audit.requests
  }
  assert.equal(totals.requests,0)
  assert.equal(totals.scenarios,15360)
  assert.equal(totals.planned+totals.blocked,totals.scenarios)
  console.log('PASS route matrix',JSON.stringify(totals))
}
run().catch(e=>{console.error(e.message);process.exitCode=1})

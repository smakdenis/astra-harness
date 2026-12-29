'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {main,choose,plan}=require('../tools/astra-pilot.cjs')
const {VERSION}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const ids=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna','gpt-6.3-astra-fast']
function fixture(){
  const models=ids.map(model=>({model,provider:'openai',status:'eligible',connection:'oauth',enabled:true,input:['text'],
    variants:['low','medium','high','xhigh'],context:96000,tools:true}))
  return {version:VERSION,cliVersion:'2.6.7',filter:'openai',mode:'catalog-only',requests:0,maxRequests:8,models,
    eligible:models.flatMap(m=>m.variants.map(e=>'openai/'+m.model+'#'+e))}
}
function home(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-unit-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  return {base,dir:path.join(base,'run'),env:{HOME:base,XDG_CONFIG_HOME:path.join(base,'config')}}
}
test('automatic control arms require active distinct enabled models and explicit supported efforts',()=>{
  const c=fixture()
  assert.deepEqual(choose(c),{fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.2-sol#high',reviewer:'openai/gpt-6.1-terra#high'})
  c.models[0].enabled=false
  c.models[2].variants=['medium']
  assert.deepEqual(choose(c),{fixed:'openai/gpt-6.2-sol#high',secondFixed:'openai/gpt-6.1-terra#medium',reviewer:'openai/gpt-6-luna#high'})
  c.models[3].connection='active'
  assert.throws(()=>choose(c),/three distinct/)
  assert.throws(()=>choose({...fixture(),maxRequests:2}),/Policy/)
  assert.throws(()=>choose({...fixture(),requests:1}),/catalog/)
  assert.throws(()=>choose({...fixture(),eligible:['openai/gpt-6.3-astra#high','openai/gpt-6.3-astra#medium','openai/gpt-6.3-astra#low']}),/distinct/)
})
test('one locked workload with two controls, no calls in preflight, exact ceiling and no silent drift',async t=>{
  const {base,dir,env}=home(t),catalog=fixture()
  let launches=0
  const deps={env,inspect:async()=>catalog,execute:async()=>{launches++;throw Error('interrupted')}}
  const prepare=['--prepare',dir,'--seed','21021']
  const live=['--run',dir,'--meter-root',base,'--authorize-subscription-calls']
  const saved=await main(prepare,deps)
  assert.equal(launches,0)
  assert.deepEqual([saved.turns,saved.limit,saved.maxRequests,saved.requiredReviewTasks,saved.requestCeiling],[14,12,3,4,78])
  assert(saved.equalReview&&saved.chatgptOnly&&saved.dryRun)
  assert.deepEqual(saved.allowedRoutes,catalog.eligible.filter(x=>!x.includes('-fast')).sort())
  assert.equal(saved.suiteHash,'36e3db943144e0c25d583ffcf20c1278d0f882be99bcd1ab755ba004618f5277')
  assert.deepEqual(saved,await plan(fixture(),21021,env))
  const file=path.join(dir,'plan.json')
  if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o077,0)
  await assert.rejects(main(prepare,deps),/new pilot/)
  await assert.rejects(main(live.slice(0,-1),deps),/authorization/)
  await assert.rejects(main([...live,'--seed','1'],deps),/authorization/)
  catalog.cliVersion='2.6.8'
  await assert.rejects(main(live,deps),/changed/)
  catalog.cliVersion='2.6.7'
  catalog.eligible.push('openai/gpt-6.3-astra#none')
  await assert.rejects(main(live,deps),/changed/)
  catalog.eligible.pop()
  const stale=path.join(dir,'summary.json')
  fs.writeFileSync(stale,'{}')
  await assert.rejects(main(live,deps),/already started/)
  fs.unlinkSync(stale)
  const changed={...saved,requestCeiling:100}
  fs.writeFileSync(file,JSON.stringify(changed))
  await assert.rejects(main(live,deps),/changed/)
  fs.writeFileSync(file,JSON.stringify(saved))
  const cfg=path.join(env.XDG_CONFIG_HOME,'opencode')
  fs.mkdirSync(cfg,{recursive:true})
  const policy=path.join(cfg,'astra-auto-policy.json')
  fs.writeFileSync(policy,'{}')
  await assert.rejects(main(live,deps),/changed/)
  fs.unlinkSync(policy)
  await assert.rejects(main(live,deps))
  assert.equal(launches,0)
  assert(!fs.existsSync(path.join(dir,'started.json')))
  // Only test path validation. No external code from this fake module is run.
  const pkg=path.join(base,'node_modules/js-tiktoken')
  fs.mkdirSync(path.join(pkg,'dist'),{recursive:true})
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'js-tiktoken',version:'1.0.21'}))
  fs.writeFileSync(path.join(pkg,'dist/index.cjs'),'throw Error("unexpected import")')
  const concurrent=await Promise.allSettled([main(live,deps),main(live,deps)])
  assert(concurrent.every(x=>x.status==='rejected'))
  assert(concurrent.some(x=>x.reason.message==='interrupted'))
  assert.equal(launches,1)
  await assert.rejects(main(live,deps),/already started/)
  assert.equal(launches,1)
  assert(!fs.existsSync(path.join(dir,'summary.json')))
})

'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {inspect}=require(root+'catalog.ts')
const {policy,inventory,analyse,preview,wantsReview}=require(root+'core.ts')
const model=(providerID,id,extra={})=>({providerID,id,enabled:true,capabilities:{input:['text'],output:['text'],tools:true},
  limit:{context:64000,output:8192},...extra})
const astra=model('single','gpt-6.3-astra',{variants:[{id:'max'}]}),sol=model('pair','gpt-6.2-sol'),terra=model('pair','gpt-6.1-terra')
const p=policy({providers:['single','pair']})
const task=analyse([{text:'Придумай необычную входную группу жилого дома'}])
const view=(models,rule=p,t=task)=>preview(inventory(models,rule),t,rule)
const source=(models,extra={})=>({models,providers:[{id:'single'},{id:'pair'}],
  connection:async()=>({type:'credential',method:'key'}),quota:async()=>'ready',cooldown:new Map(),...extra})

test('an optional review can use a complete pair before any prompt leaves the controller',()=>{
  assert(wantsReview(task)&&!task.independent)
  assert.deepEqual(view([astra,sol,terra]).stages,[{stage:'execution',route:'single/gpt-6.3-astra#max'}])
  const peer={...astra,providerID:'pair',id:'gpt-6.2-astra'}
  for(const models of [[astra,sol,terra,peer],[peer,terra,astra,sol]]){
    const x=view(models)
    assert.equal(x.blocked,false)
    assert.deepEqual(x.stages.map(r=>r.stage),['execution','review'])
    assert(x.stages.every(r=>r.route.startsWith('pair/')))
    assert.notEqual(x.stages[0].route,x.stages[1].route)
  }
  const cross=view([astra,sol,terra],{...p,crossProviderReview:true})
  assert.equal(cross.stages[0].route,'single/gpt-6.3-astra#max')
  assert.equal(cross.stages[1].stage,'review')
})
test('a voluntary second opinion preserves pins, provider priority, local execution and single-model operation',()=>{
  const catalog=[astra,sol,terra]
  for(const x of [view([astra]),view(catalog,{...p,maxRequests:1}),view(catalog,{...p,prefer:['single']}),
    view(catalog,p,analyse([{text:task.last+'. Используй Astra'}])),
    view([{...astra,settings:{baseURL:'http://127.0.0.1:9000'}},sol,terra],{...p,discover:true})]){
    assert(!x.blocked)
    assert.deepEqual(x.stages,[{stage:'execution',route:'single/gpt-6.3-astra#max'}])
  }
  const strict=analyse([{text:task.last+'. Нужна независимая проверка.'}])
  assert(view([astra],p,strict).blocked)
  assert(view([astra,{...astra,id:'alias',modelID:astra.id}],p,strict).blocked)
  assert(view(catalog,{...p,maxRequests:1},strict).blocked)
  assert.equal(view([astra],p,analyse([{text:'Переведи: hello'}])).stages.length,1)
})
test('one malformed catalog entry cannot hide a valid model or invent support',async()=>{
  for(const malformed of [null, {...sol,modelID:42}, {...sol,variants:{low:{}}}, {...sol,variants:[null]},
    {...sol,capabilities:{input:'text',output:'text'}},{...sol,variants:[{id:8}]}]){
    const {pool}=await inspect(source([malformed,astra],{providers:[null,{id:'single'},{id:'pair'}]}),p,true)
    assert.deepEqual(pool.map(c=>c.ref.id),[astra.id])
  }
})
test('an unresponsive provider cannot hang the entire catalog or re-enter after the deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let done
  const pending=new Promise(resolve=>{done=resolve})
  const check=inspect(source([astra,sol],{connection:async provider=>provider.id==='single'?pending:{type:'env'}}),p,true)
  t.mock.timers.tick(10000)
  const {pool,rows}=await Promise.race([check,new Promise((_,reject)=>setImmediate(()=>reject(Error('catalog did not settle'))))])
  done({type:'credential',method:'key'})
  await Promise.resolve()
  assert.deepEqual(pool.map(c=>c.ref.id),[sol.id])
  assert.equal(rows.find(r=>r.provider==='single').connection,'unknown')
})

test('an unconfirmed plan remains excluded when quota lookup stalls alongside a usable provider',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const pend=new Promise(()=>{})
  const vercel=model('vercel','zai/glm-5.4')
  const check=inspect(source([vercel,sol],{providers:[{id:'vercel'},{id:'pair'}],quota:()=>pend}),
    policy({providers:['pair'],plans:['vercel']}))
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(10000)
  const {pool,rows}=await Promise.race([check,new Promise((_,reject)=>setImmediate(()=>reject(Error('quota lookup did not settle'))))])
  assert.deepEqual(pool.map(c=>c.ref.id),[sol.id])
  assert.equal(rows.find(r=>r.provider==='vercel').status,'plan-unavailable')
})

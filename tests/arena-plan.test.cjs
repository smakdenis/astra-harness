'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {arenaCommand,arenaPreview,planArena}=require(root+'arena-plan.ts')
const {inventory,policy}=require(root+'core.ts')
const p=policy({providers:['fixture','other'],maxRequests:8})
const make=(id,change={})=>({id,providerID:'fixture',enabled:true,capabilities:{input:['text'],output:['text']},
  limit:{context:64000,output:8192},variants:['low','high','xhigh','max'].map(id=>({id})),...change})
const models=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra'].map(id=>make(id))
const brief='Придумай выразительную концепцию фасада отеля'
const cmd=arenaCommand('Astral: арена '+brief)
const route=(rows,opts={},input=cmd)=>arenaPreview(input,planArena(input,{...p,...opts},inventory(rows,p)))

test('the only trigger is an explicit command, preview works in either position and carries no brief',()=>{
  for(const name of ['Astral','Astra','Астра','Астрал','Astral Harness']){
    for(const flags of ['проекты','pro план','план pro','preview pro']){
      const x=arenaCommand(name+': arena '+flags+' '+brief)
      if(flags==='проекты'){assert.equal(x.pro,false);continue}
      assert.deepEqual(x,{text:brief,preview:true,pro:true})
      const result=route(models,{},x)
      assert(!result.blocked)
      assert.equal(result.requests,0)
      assert.equal(result.maxRequests,7)
      assert(!JSON.stringify(result).includes(brief))
    }
  }
  for(const s of ['Это плохой ответ, переделай','Пример: Astra: арена ...','arena','Astral: аренада','Astra: диагностика'])assert.equal(arenaCommand(s),undefined)
})
test('routing reserves a different best-fit judge, avoids aliases, ignores disabled models and never crosses connections',()=>{
  const ready=route(models)
  assert(!ready.blocked)
  assert.equal(ready.maxRequests,3)
  assert(!ready.sameAuthor)
  assert.equal(ready.candidates[0],'fixture/gpt-6.3-astra#max')
  assert.match(ready.judge,/sol#xhigh/)
  assert.deepEqual(ready,route([...models].reverse()))
  const reduced=route(models,{disabledModels:['fixture/'+models[2].id]})
  assert(reduced.sameAuthor)
  assert.notEqual(reduced.candidates[0],reduced.judge)
  assert.equal(route([models[0],make('shadow',{modelID:models[0].id})]).code,'ARENA_ROUTES')
  assert.equal(route([models[0],make('other-1',{providerID:'other'})],{crossProviderReview:true,crossProviderParallel:true}).code,'ARENA_ROUTES')
  assert.equal(route([models[0],make('off',{enabled:false})]).code,'ARENA_ROUTES')
  const unknown=[make('alpha'),make('beta'),make('gamma')]
  assert(route(unknown).blocked)
  assert(route(models,{disabledModels:['fixture/'+models[0].id]}).blocked)
  assert(route([make(models[0].id,{variants:[{id:'xhigh'}]}),...models.slice(1)]).blocked)
  assert.equal(route(models,{preferByKind:{creative:['fixture/'+models[2].id]}}).candidates[0],ready.candidates[0])
  const alternate=route(unknown,{},{...cmd,text:'Объясни причины дефицита мест в отеле'})
  assert(!alternate.blocked&&!alternate.sameAuthor)
  assert.equal(new Set([...alternate.candidates,alternate.judge]).size,3)
})
test('no silent downgrade, no tools, no strict output, no incidental charging for missing evidence or a tiny context',()=>{
  for(const opts of [{maxRequests:2},{maxParallel:1}])assert.equal(route(models,opts).code,'ARENA_BUDGET')
  assert.equal(route(models,{maxRequests:6},{...cmd,pro:true}).code,'ARENA_BUDGET')
  assert.equal(planArena(cmd,p,inventory(models,p),true).code,'ARENA_TASK')
  const small=models.map(x=>make(x.id,{limit:{context:7000,output:1024}}))
  assert.equal(route(small).code,'ARENA_ROUTES')
  for(const text of ['Вычисли: 123 × 456','Создай файл index.html с кнопкой','Дай только JSON с двумя полями','Придумай концепцию без субагентов','--agents 100 '+brief,'а'.repeat(5000)]){
    assert.equal(route(models,{},{...cmd,text}).code,'ARENA_TASK',text.slice(0,60))
  }
})

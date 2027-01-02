'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,policy,inventory,upstream,canReview,matchesRequest}=require(root+'core.ts')
const {teamPreview}=require(root+'parallel.ts')
const {measurement}=require(root+'research.ts')
const p=policy({providers:['fixture','other'],maxRequests:10,crossProviderReview:true})
function model(id,options={}){
  return {id,providerID:'fixture',enabled:true,limit:{context:96000,output:8192},
    capabilities:{tools:true,input:['text','image'],output:['text']},
    variants:['low','medium','high','xhigh','max'].map(id=>({id})),...options}
}
const [astra,sol,terra,luna]=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-5.6-luna']
const all=inventory([astra,sol,terra,luna].map(id=>model(id)),p)
const read=(text,pool=all,options={})=>teamPreview(pool,analyse([{text,...options}]),p)
const debug='Разбери сбой между сервисами и найди причину дубликатов'
const conflict='Два отчёта противоречат друг другу. Объясни причины'
test('complex diagnoses merit separate review, quoted text and literal transforms do not escalate',()=>{
  for(const [text,work] of [[debug,'systems-debug'],[conflict,'evidence-conflict'],
    ['Debug a race across two services','systems-debug'],['Reconcile contradictory sources','evidence-conflict']]){
    const v=read(text)
    assert.equal(v.workload,work)
    assert.equal(v.reviewRequired,true)
    assert.deepEqual(v.stages.map(x=>x.route),['fixture/'+astra+'#xhigh','fixture/'+sol+'#xhigh'])
    assert.equal(v.plannedCalls,2)
  }
  for(const text of ['Переведи: '+debug,'Сократи: '+conflict,'Что значит «сбой между сервисами»?']){
    const v=read(text)
    assert.ok(!['systems-debug','evidence-conflict'].includes(v.workload))
    assert.equal(v.reviewRequired,false)
  }
  assert.equal(read(debug+'. Используй Terra Low').stages[0].route,'fixture/'+terra+'#low')
})
test('simple profiles stay within the catalog, including image input and supported effort levels',()=>{
  for(const [text,work,id,effort] of [
    ['Извлеки даты из текста: 12.11','bounded-text',luna,'low'],
    ['Исправь опечатки: отбразить','bounded-text',luna,'low'],
    ['Объясни архитектуру API','code-explanation',sol,'medium'],
    ['Придумай уникальный фасад отеля','creative',astra,'max']
  ]){
    const v=read(text)
    assert.equal(v.workload,work)
    assert.equal(v.stages[0].route,'fixture/'+id+'#'+effort)
  }
  const image={files:[{uri:'data:image/png;base64,AAAA',name:'img.png'}]}
  const q='Что видно на скриншоте?'
  assert.equal(read(q,all,image).stages[0].route,'fixture/'+terra+'#medium')
  assert.notEqual(read(q).workload,'visual-read')
  const slim=inventory([model(terra,{capabilities:{input:['text'],output:['text']}}),
    model(sol,{variants:[{id:'medium',enabled:false},{id:'high'}]}),model(astra,{enabled:false})],p)
  assert.equal(read(q,slim,image).stages[0].route,'fixture/'+sol+'#high')
  assert.equal(read('Вычисли: 321 × 123').plannedCalls,0)
})
test('a different provider, transport or effort does not create an independent expert',()=>{
  const snapshot='deepseek/deepseek-v4.1-flash-1214'
  const ids=['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek/deepseek-v4.1-flash']
  for(const name of ids)assert.equal(upstream(name),upstream(snapshot))
  const alias=inventory([model(ids[3]),model(snapshot,{providerID:'other'})],p)
  const task=analyse([{text:conflict}])
  assert.equal(canReview(alias[0],alias.at(-1),task,p),false)
  assert.equal(read(conflict,alias).blocked,true)
  assert.equal(read(conflict,alias).plannedCalls,0)
  assert.equal(read(conflict,[...alias,...inventory([model('zai/glm-5.4')],p)]).blocked,false)
  assert.notEqual(upstream('deepseek-v4.1-flash-1017'),upstream(snapshot))
  assert.equal(matchesRequest({...task,choice:{alias:'deepseek-v4.1-flash',required:true}},alias[0]),true)
  const both=inventory([model(ids[3]),model(snapshot)],p)
  assert.ok(read('Переведи: hello',both).stages[0].route.includes(snapshot))
})
test('only enabled GLM routes apply, with a working fallback on other catalogs',()=>{
  for(const enabled of [true,false]){
    const pool=inventory([model('zai/glm-5.3'),model('zai/glm-5.4',{enabled}),model('moonshotai/kimi-k3.1-pro')],p)
    assert.ok(read('Спроектируй архитектуру API',pool).stages[0].route.includes(enabled?'glm-5.4':'glm-5.3'))
    assert.ok(read(conflict,pool).stages[0].route.includes('kimi-k3.1-pro'))
  }
})
test('only admitted calls count, including retries within a stage and missing provider usage',()=>{
  const sent={role:'worker',stage:'execution',requests:2,retries:1,requested:'a/b',actual:'a/b',tokens:null}
  const a=measurement('code',true,[{...sent,requests:0},sent],123)
  assert.equal(a.retries,1)
  assert.equal(a.requests,2)
  assert.equal(a.tokens,null)
  for(const output of [-2,NaN,0.5,undefined,Number.MAX_SAFE_INTEGER+1]){
    const tokens={input:11,output,reasoning:0,cache:{read:0,write:0}}
    assert.equal(measurement('text',true,[{...sent,tokens}],0).tokens,null)
  }
})
test('a vendor nickname works symmetrically for exclusion and soft preferences without trusting a misleading display ID',()=>{
  const pool=inventory([model('deepseek/deepseek-v4.1-flash-1214'),model(terra)],p)
  const avoid=read('Не используй DeepSeek V4.1 Flash. Переведи: hello',pool)
  assert.ok(avoid.stages.every(x=>!x.route.includes('deepseek')))
  assert.ok(avoid.stages.length)
  const strict=read('Используй только DeepSeek V4.1 Flash. Переведи: hello',pool)
  assert.equal(strict.blocked,true)
  const only=read('Используй DeepSeek V4.1 Flash. Переведи: hello',pool)
  assert.ok(only.stages[0].route.includes('1214'))
  const misleading=inventory([model('glm-5.4',{modelID:'deepseek-v4.1-flash'})],p)
  assert.equal(read('Используй только GLM 5.4. Переведи: hello',misleading).blocked,true)
})
test('unmarked parts and complex diagnoses require specific findings, including on recovery',()=>{
  const {briefChecks,planTeam}=require(root+'parallel.ts')
  const {requirements,reviewVerdict,siteReviewPoints}=require(root+'core.ts')
  for(const text of ['Придумай концепцию фасада отеля и предложи архитектуру API каталога',
    'Придумай концепцию фасада отеля; предложи архитектуру API каталога',debug,conflict]){
    const original=analyse([{text}]),team=planTeam(all,original,p)
    const t=team.serial??original
    const points=siteReviewPoints(t,requirements([{role:'user',text}]))
    const split=!!t.pairedBrief
    const checks=briefChecks(t,points,split)
    assert.equal(checks.length,2,text)
    assert.deepEqual(briefChecks(original,points,split),checks)
    assert.equal(reviewVerdict('{"verdict":"pass","defects":[]}',checks.length,'Только фасад'),false)
    if(split)assert.match(checks[1],/API/)
  }
})

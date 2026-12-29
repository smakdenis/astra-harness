'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,canReview,inventory,missingBasis,policy,reviewVerdict,select}=require(root+'core.ts')
const {inspect}=require(root+'catalog.ts')
const {briefChecks,planTeam,teamPreview}=require(root+'parallel.ts')
const p=policy({providers:['fixture','other'],maxRequests:8,crossProviderReview:true})
const model=(id,extra={})=>({id,providerID:'fixture',enabled:true,capabilities:{input:['text'],output:['text'],tools:true},
  limit:{context:64000,output:8192},variants:[{id:'low'},{id:'high'},{id:'max'}],...extra})
const task=(...texts)=>analyse(texts.map(text=>({text})))
const astra='gpt-6.3-astra',sol='gpt-6.2-sol',terra='gpt-6.1-terra'
const pool=inventory([astra,sol,terra,'neutral','backup'].map(id=>model(id)),p)
const compound='Параллельно: Придумай концепцию фасада отеля; предложи архитектуру API каталога'
test('a budget or missing specialist never silently removes mandatory checks for an admitted brief',()=>{
  const t=task(compound)
  for(const maxRequests of [1,2,3]){
    const settings={...p,maxRequests}
    const plan=planTeam(pool,t,settings)
    assert.equal(plan.reason,'budget')
    assert(plan.serial.independent&&plan.serial.splitBrief)
    assert.deepEqual(briefChecks(plan.serial,[],plan.serial.splitBrief),['Придумай концепцию фасада отеля','предложи архитектуру API каталога'])
    const view=teamPreview(pool,t,settings)
    assert.equal(view.reviewRequired,true)
    assert.equal(view.blocked,maxRequests===1)
    assert.deepEqual(view.stages.map(x=>x.stage),maxRequests===1?[]:['execution','review'])
  }
  for(const settings of [p,{...p,maxRequests:3}]){
    const same=inventory([model('a'),model('a-fast')],settings)
    const v=teamPreview(same,t,settings)
    assert(v.blocked&&v.reviewRequired&&!v.plannedCalls)
  }
  const unknown=inventory([model('a'),model('b')],p)
  assert(teamPreview(unknown,t,p).parallel.enabled)
  assert.equal(teamPreview(unknown,task('Привет'),p).plannedCalls,1)
  assert.equal(teamPreview([],task('Вычисли: 7 × 12'),p).plannedCalls,0)
})
test('every excluded family remains excluded from review, lanes and synthesis, including after reload',()=>{
  for(const deny of ['Не используй Astra. Не используй Sol.', 'Не используй Astra и Sol.', 'Не используй Astra, Sol.',
    'Не используй модель Astra или Sol.', 'Do not use model Astra or Sol.',
    "Don't use Astra or Sol.",'Do not use GPT-6.3 Astra and Sol.', 'Не используй fixture/gpt-6.3-astra, fixture/gpt-6.2-sol.']){
    const t=task(compound+'. '+deny)
    for(const input of [t,{...t,avoid:JSON.parse(JSON.stringify(t.avoid))}]){
      const view=teamPreview(pool,input,p)
      assert(view.parallel.enabled,deny)
      assert.equal(view.stages.length,4)
      assert(view.stages.every(x=>!/astra|sol/.test(x.route)),deny)
    }
  }
  const t=task('Придумай фасад. Не используй Astra.','Сделай его теплее. Не используй Sol.')
  assert.equal(t.startIndex,0)
  assert(!select(pool,t,p).ranked.some(x=>/astra|sol/.test(x.key)))
  assert(!task(t.goal,'Новая задача: Придумай название бренда.').avoid)
  assert(!task('Переведи: Не используй Astra и Sol.').avoid)
  assert(!task('Поясни «Не используй Astra и Sol».').avoid)
})
test('per-effort exclusions and native slash IDs retain other usable levels',()=>{
  const ids=['vendor.deep/alpha.release','deepseek/deepseek-v4.1-flash-1214','kimi-k3.1-pro',astra]
  const candidates=inventory(ids.map(id=>model(id)),p)
  const t=task('Не используй fixture/vendor.deep/alpha.release, DeepSeek V4.1 Flash, Kimi K3.1 Pro и Astra Max. Придумай фасад.')
  const ranked=select(candidates,t,p).ranked.map(x=>x.key).sort()
  assert.deepEqual(ranked,['fixture/'+astra+'#high','fixture/'+astra+'#low'])
})
test('a current model block overrides a stale inventory, nicknames and an exact pin without banning other providers',async()=>{
  const raw=[model('personal',{modelID:'actual'}),model('personal',{modelID:'actual',providerID:'other'}),model('judge')]
  const stale=inventory(raw,p),current=policy({...p,disabledModels:['fixture/actual']})
  const allowed=['other/personal','fixture/judge']
  for(const rows of [stale,inventory(raw,current)]){
    const ranked=select(rows,task('Привет'),current).ranked
    assert.deepEqual(new Set(ranked.map(x=>x.key.split('#')[0])),new Set(allowed))
    assert(teamPreview(rows,task('Используй только fixture/personal#high. Привет.'),current).blocked)
    assert(teamPreview(rows,task('Используй только модель fixture/personal. Привет.'),current).blocked)
    assert(teamPreview(rows,task('Use only model fixture/personal. Hello.'),current).blocked)
    const deny=task('Не используй fixture/actual. Привет.')
    assert(!select(rows,deny,p).ranked.some(x=>x.key.startsWith('fixture/personal#')))
  }
  const snapshot=await inspect({models:raw,providers:p.providers.map(id=>({id})),connection:async()=>({type:'env'}),
    cooldown:new Map(),quota:async()=>{throw Error('not required')}},current)
  assert.equal(snapshot.rows[0].status,'policy-disabled')
  assert(snapshot.pool.every(c=>c.ref.providerID!=='fixture'||c.ref.id!=='personal'))
})
test('an OAuth route with a standard local name cannot hide a restricted upstream tier',async()=>{
  const raw=['fast','ultrafast','pro','flex','persistent'].map((suffix,i)=>
    model('alias'+i,{providerID:'openai',modelID:astra+'-'+suffix}))
  raw.push(model(sol,{providerID:'openai'}))
  const snapshot=await inspect({models:raw,providers:[{id:'openai'}],connection:async()=>({type:'credential',method:'oauth'}),
    cooldown:new Map(),quota:async()=>{throw Error('not required')}},policy({discover:true}))
  assert(snapshot.rows.slice(0,-1).every(row=>row.status==='nonstandard-oauth'))
  assert(snapshot.pool.length&&snapshot.pool.every(c=>c.ref.id===sol))
})
test('a stale identity cannot review its own address and invalid context metadata never grants access',()=>{
  const t=task('Привет'),one=pool[0],other={...pool[1],alias:'another'}
  assert(!canReview(one,other,t,p))
  for(const prop of ['context','maxInput','output'])for(const value of [Infinity,NaN,'99999',-1,null]){
    assert.equal(select([{...one,[prop]:value}],t,p).ranked.length,0)
  }
})
test('explicit negative or partial verdicts veto both checklists and quoted rationales without an approval retry',()=>{
  const answer='Доход составил 200, расходы 125.'
  const pass={verdict:'pass',defects:[]}
  const check=evidence=>JSON.stringify({...pass,checks:[{id:1,ok:true,evidence}]})
  const basis=reason=>JSON.stringify({...pass,basis:[{quote:'Доход составил 200',reason:'Доход 200 подтверждён суммой поступлений.'},{quote:'расходы 125',reason}]})
  for(const reason of ['Пункт 1 выполнен только частично.','Критерий выполнен не полностью.','Не все пункты выполнены.',
    'Проверка не пройдена.','Проверка не проводилась.','Доказательств нет.','The first check failed.',
    'The answer is incomplete.','One criterion is not met.','Partial success','Not all requirements are met.']){
    for(const [text,n] of [[basis(reason),0],[check(reason),1]]){
      assert(!reviewVerdict(text,n,n?undefined:answer),reason)
      assert(!missingBasis(text,n,answer),reason)
    }
  }
  for(const filler of ['Все требования выполнены','Checked successfully','All checks passed'])assert(!reviewVerdict(check(filler),1),filler)
  for(const evidence of ['Отмечена строка «Проверка не пройдена».','The text “The first check failed” was translated.','Ошибок нет, расчёт даёт 75.'])
    assert(reviewVerdict(check(evidence),1),evidence)
})

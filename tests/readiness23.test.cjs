'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {policy,inventory,analyse,validate,reviewVerdict,reviewPrompt,requirements,missingBasis,reviewInstructions,exact}=require(root+'core.ts')
const {reviewedRoute,reviewSample,reviewScope,efficiency,measurement}=require(root+'research.ts')
const [a,b,j]=['fixture/gpt-6.3-astra#max','fixture/gpt-6.2-astra#max','fixture/gpt-6.2-sol']
const p=policy({providers:['fixture'],maxRequests:4,preferByKind:{code:[j]}})
const t=analyse([{text:'Придумай название для отеля у озера.'}])
const pool=inventory([a,b,j].map(route=>({id:route.split('/')[1].split('#')[0],providerID:'fixture',enabled:true,
  variants:route===j?[]:[{id:'max'}],
  capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}})),p)
function sample(key,id,total,bad=false,cache=0){
  const pair=[{stage:'execution',role:'worker',requested:key,actual:key,requests:1,tokens:{
    input:total-cache-3,output:1,reasoning:0,cache:{read:cache,write:0}}},
    {stage:'review',role:'review',requested:j,actual:j,requests:1,tokens:{
      input:1,output:1,reasoning:0,cache:{read:0,write:0}}}]
  const trace=[{ref:key,result:'format-pass'},{ref:j,result:bad?'review-veto':'review'}]
  const reviewed=reviewSample(t,p,pool,pair,trace,!bad,bad,'session-'+id)
  assert(reviewed)
  return {...measurement('creative',!bad,pair,10+id),reviewed}
}
const set=(key,total,bad=0,cache=0)=>Array.from({length:5},(_,i)=>sample(key,(key===a?0:10)+i,total,i>=5-bad,cache))
const pick=rows=>reviewedRoute(t,p,pool,rows)
test('a same-effort verified peer needs five separate sessions, comparable review and two independent usage meters',()=>{
  const base=set(a,100),candidates=set(b,80),rows=base.concat(candidates)
  assert.equal(pick(rows)?.to,b)
  assert.equal(pick(rows)?.reason,'review-token-tie')
  assert.equal(pick(set(a,100,2).concat(set(b,100)))?.reason,'review-rework')
  assert(!pick(set(a,100,2).concat(set(b,167))),'quality cannot justify higher cost per accepted turn')
  assert(!pick(set(a,100,2,70).concat(set(b,60))),'uncached costs must stay bounded too')
  assert(!pick(set(a,100,1).concat(candidates)))
  assert(!pick(base.concat(set(b,81))))
  assert(!pick(set(a,100,0,50).concat(candidates)))
  assert(!pick(base.concat(set(b,70,1))))
  assert(!pick(base.concat([...set(b,90).slice(0,4),sample(b,14,10)])),'one short answer cannot move the median')
  assert(!pick(rows.slice(1)))
  assert(!pick(base.concat(Array(5).fill(candidates[0]))))
  assert(!pick(rows.concat({...rows.at(-1),tokens:null})))
  assert(!pick(rows.concat({...rows.at(-1),reviewed:{...rows.at(-1).reviewed,outcome:'withdraw'}})))
  assert(!pick(rows.concat(Array(200).fill({}))))
  assert(!reviewedRoute(t,p,pool.slice(0,2),rows))
  assert(!reviewedRoute(t,p,pool.map((c,i)=>i===1?{...c,modelID:'replacement'}:c),rows))
  assert(!reviewedRoute(t,{...p,disabledModels:[b.split('#')[0]]},pool,rows))
  assert(!reviewedRoute(t,{...p,prefer:[a]},pool,rows))
  assert.doesNotMatch(JSON.stringify(rows),/fixture|astra|озера|session-|название/i)
})
test('unverified steps, duplicate identities, manual choices and tool use cannot build reviewer evidence',()=>{
  const first={role:'worker',stage:'execution',requested:a,actual:a,requests:1}
  const critic={role:'review',stage:'review',requested:j,actual:j,requests:1}
  const checks=[{ref:a,result:'format-pass'},{ref:j,result:'review'}]
  for(const delta of [{actual:null},{actual:b},{requests:2},{retries:1},{role:'review'},{stage:'parallel-1'}])
    assert(!reviewSample(t,p,pool,[{...first,...delta},critic],checks,true,false,'x'))
  assert(!reviewSample(t,p,pool,[first,{...critic,actual:a,requested:a}],[checks[0],{ref:a,result:'review'}],true,false,'x'))
  assert(!reviewSample(t,p,pool,[first,critic],[checks[0],{ref:j,result:'review-veto'}],false,false,'x'))
  for(const delta of [{risk:true},{choice:{required:true}},{avoid:{}},{tools:true},{historyOnly:true},
    {stopped:true},{modalities:['image']},{pairedBrief:true},{solo:true},{goal:'prior task'}])assert(!reviewScope({...t,...delta},p))
  assert(!reviewScope(t,{...p,research:false}))
  assert(!reviewScope(t,{...p,adaptiveRouting:false}))
  assert.throws(()=>policy({adaptiveRouting:'yes'}),/adaptiveRouting/)
})
test('rejected turns cost tokens, incomplete usage is unknown, totals hide text and identifiers',()=>{
  const yes=sample(a,0,100),no=sample(b,1,80,true)
  const report=efficiency([yes,no])
  assert.equal(report.total.allPerAccepted,180)
  assert.equal(report.total.p95ms,11)
  assert.equal(report.total.p50ms,10)
  assert.equal(report.total.reviewRework,1)
  assert.equal(report.byKind.creative.reviews,2)
  assert.equal(report.savingsPct,null)
  for(const x of [null,-1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
    assert.equal(efficiency([yes,{...no,tokens:x}]).total.allPerAccepted,null)
  assert.equal(efficiency([no]).total.uncachedPerAccepted,null)
  assert.equal(efficiency([yes,...Array(200).fill(no)]).total.accepted,0)
})
test('one-turn numbered reviews keep the brief once, corrections and synthetic checklists keep full labels',()=>{
  const list=['Сверь цену оборудования до применения скидки','Проверь требуемый срок доставки']
  const q='1. '+list[0]+'\n2. '+list[1],user={role:'user',text:q}
  assert.deepEqual(requirements([user]),list)
  const msg=reviewPrompt([user],'Ответ.')
  assert.equal(msg.split(list[0]).length,2)
  assert.equal(JSON.parse(msg.split('\n').at(-1)).task,q)
  assert(msg.includes('Всего 2,')&&msg.includes('evidence'))
  assert(reviewPrompt([user],'Ответ.',undefined,[...list,'Условие проверяющего']).includes('Условие проверяющего'))
  assert(reviewPrompt([user,{role:'user',text:'Отмени второе условие'}],'Ответ.').includes('поправк'))
  assert(reviewInstructions(list).includes(list[0]))
})
test('a repeated explanation and unverified or omitted criteria cannot turn into a pass',()=>{
  const response=(...facts)=>JSON.stringify({verdict:'pass',defects:[],checks:facts.map((evidence,i)=>({id:i+1,ok:true,evidence}))})
  assert(!reviewVerdict(response('Пункт 1. Результат указан в ответе.','Пункт 2. Результат указан в ответе!'),2))
  assert(reviewVerdict(response('0','0'),2))
  for(const s of ['Требование не реализовано','Ответ не дан','Пункт 2 пропущен.','Item 1 was skipped','The requirement is missing','Cannot verify the result']){
    assert(!reviewVerdict(response(s),1),s)
    assert(!missingBasis(response(s),1,'Текст'),s)
  }
  assert(reviewVerdict(response('В цитате «Пункт 2 пропущен» заменено слово.','Сумма равна 200.'),2))
  assert(!validate({...t,strict:'json'},'{"total":1e9999}').ok)
})
test('an explicit statement of absent or partial verification cannot pass a required item',()=>{
  const response=evidence=>JSON.stringify({verdict:'pass',defects:[],checks:[{id:1,ok:true,evidence}]})
  for(const evidence of ['Проверка не выполнялась.','Результаты не проверены.','Тесты не запускались.',
    'Проверено частично.','Could not confirm the result.','The requirement has not been met.',
    'Acceptance criterion was not satisfied.','The tests were not run.']){
    assert(!reviewVerdict(response(evidence),1),evidence)
    assert(!missingBasis(response(evidence),1,'Тестов не было.'),evidence)
  }
  for(const evidence of ['Дубликатов нет: сверено 54 строки.','Тесты прошли, ошибки не обнаружены.',
    'Из файла удалена строка «Проверка не выполнялась».','The tests did not find any duplicate rows.',
    'The requirement is met. The output contains no empty values.'])
    assert(reviewVerdict(response(evidence),1),evidence)
})
test('decimal arithmetic and explicit area quotes are exact or fall back as a whole',()=>{
  for(const [text,answer] of [
    ['Стоимость: 376,3 м² × 5 000 ₽/м²','1881500 ₽'],
    ['Стоимость: 20.25 м2 * 1250 ₽/м2. Только число.','25312.5'],
    ['Вычисли: 0.1 + 0.2','0.3'],['Compute: 2.5 / 4','0.625'],['Вычисли: 2,5 − 3','-0.5'],
    ['Вычисли: 376,3 × 5000','1881500']]){
    assert.equal(exact(text),answer,text)
    assert.equal(analyse([{text}]).expected,answer,text)
  }
  for(const text of ['Стоимость: 20 м² × 5 000 ₽/м','Стоимость: 20 м² × 5 000 ₽/м² и НДС',
    'Стоимость: 0.01 м² × 0.01 ₽/м²','Вычисли: 2,5 + 2.5','Вычисли: 1.1 / 3','Compute: 0.2 / 0',
    'Вычисли: 2,5 × 5. Только целое число.','Вычисли: 1,000 + 5','Вычисли: 0,1 × 5 и запиши файл'])
    assert.equal(exact(text),undefined,text)
  for(let i=1;i<=200;i++){
    const q='Вычисли: '+i+',25 × 4'
    assert.equal(exact(q),String(i*4+1))
  }
})

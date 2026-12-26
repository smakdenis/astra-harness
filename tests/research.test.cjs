const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {execFileSync}=require('node:child_process')
const {analyse,policy,executionPrompt,inventory}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const {experiment,decision,measurement,statistics,compatibility}=require('../package/project/.opencode/plugins/astra-auto/research.ts')
const {ballot,tally,plan,outcome,run}=require('../tools/astra-research.cjs')
const read=(...texts)=>analyse(texts.map(text=>({text})))
test('locked search is deterministic, bounded, and declines cheaper regressions',()=>{
  const result=experiment()
  assert.deepEqual(result,experiment())
  assert.equal(result.suite,'cf2c94334b20713b3a9f7793521b90ac116224432c3d9b3117443f9cd648bf8d')
  assert.equal(result.requests,0)
  assert(result.verified&&!result.applied&&!result.qualityMeasured&&result.savingsPct===null)
  assert.deepEqual(result.reference.failed,['entry','portal','rules'])
  assert.deepEqual(result.current.failed,[])
  assert.deepEqual(result.validation.failed,[])
  assert.equal(result.validation.cases,12)
  assert.equal(result.journal.length,8)
  assert.equal(result.journal.filter(x=>x.keep).length,3)
  assert(result.journal.filter(x=>x.change.preferCreative).every(x=>!x.keep))
  assert(result.journal[0].failed.includes('login'))
  const prev={cases:3,failed:['old'],bytes:10,stages:4}
  assert.equal(decision(prev,{...prev,failed:['new'],bytes:1}),'regression')
  assert.equal(decision(prev,{...prev,stages:5,bytes:1}),'discard')
})
test('unseen entry briefs, effort, context locks, tools and new topics',()=>{
  for(const text of ['Создай входную зону школы','Предложи входной портал','Design an entryway','Придумай вход в офис','Разработай входную группу с бюджетом до 2 млн'])
    assert.equal(read(text).creative?.domain,'space',text)
  for(const text of ['Придумай способ входа в аккаунт','Подготовь смету входной группы','Предложи входные данные','Вычисли ширину входной группы','Переведи: Придумай вход в офис'])
    assert.equal(read(text).creative,undefined,text)
  const base='Придумай интерьер лобби. Без сети, без записи. Используй Astra Max.'
  const t=read(base,'Для второй концепции добавь зелень')
  assert(t.noWrite&&t.noNetwork&&t.choice.effort==='max'&&t.startIndex===0)
  assert.equal(read(base,'Новая задача: Посчитай площадь').choice,undefined)
  const mixed=read('Создай дизайн сайта и реализуй его','Второй вариант, но светлее')
  assert(mixed.creative&&!mixed.tools&&!mixed.creative.mixed)
  assert.equal(read('Сделай расчёт','Второй вариант').startIndex,1)
})
test('short creative prompt preserves content, safeguards and strict response constraints',()=>{
  const text='Придумай лобби со стеклянным потолком'
  const msg=[{role:'user',text}]
  assert(executionPrompt(read(text),msg).endsWith(text))
  for(const q of [text+'. Без сети',text+'. Только JSON',text+'. Нужна независимая проверка.']){
    const material=[{role:'user',text:q}]
    assert(executionPrompt(read(q),material).endsWith(JSON.stringify(material)))
  }
})
test('offline forecasts honor empty, partial and unbranded catalogs',()=>{
  const p=policy({providers:['fixture']})
  assert(compatibility([],p).forecasts.every(f=>f.blocked))
  const pool=inventory([{providerID:'fixture',id:'custom',enabled:true,capabilities:{input:['text'],output:['text'],tools:true},limit:{context:65536,output:8192}}],p)
  const v=compatibility(pool,p)
  assert.equal(v.eligible,1)
  assert.deepEqual(v.forecasts.map(f=>f.blocked),[false,true,false])
  assert.deepEqual(v.forecasts.map(f=>f.stages.map(s=>s.route)),[['fixture/custom'],[],['fixture/custom']])
})
test('only allowlisted counters and model fingerprints, cache totals match benchmark, missing usage stays unknown',()=>{
  const a={requested:'private/name#high',actual:'private/name#high',role:'worker',requests:1,
    tokens:{input:7,output:2,reasoning:1,cache:{read:4,write:3}},content:'NEVER_STORE'}
  const row=measurement('text',true,[a,{...a,role:'review'}],120)
  assert.equal(row.tokens,34)
  assert.equal(row.uncached,20)
  assert.equal(row.reviews,1)
  assert.doesNotMatch(JSON.stringify(row),/private|name|NEVER_STORE/)
  const bad=measurement('code',false,[a,{...a,actual:null,tokens:null}],210)
  assert.equal(bad.retries,1)
  assert.equal(bad.tokens,null)
  const s=statistics([row,bad,measurement('math',true,[],1)])
  assert.equal(s.incomplete,1)
  assert.equal(s.unaccepted,1)
  assert.equal(s.knownTokens,34)
  assert.equal(s.savingsPct,null)
  assert.throws(()=>policy({research:'yes'}),/research/)
  assert.equal(policy({research:false}).research,false)
})
test('holdout pre-registration is exclusive, randomized, pinned and local only',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc9-plan-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const folder=path.join(dir,'private')
  const args=[path.resolve(__dirname,'../tools/astra-research.cjs'),'--prepare',folder]
  const execute=()=>execFileSync(process.execPath,args,{encoding:'utf8',stdio:'pipe'})
  const result=JSON.parse(execute())
  assert.equal(result.requests,0)
  assert.equal(result.ceiling,60)
  assert.throws(execute)
  assert.deepEqual(fs.readdirSync(folder),['plan.json'])
  await assert.rejects(run(folder,false),/authorization/)
  const spec=JSON.parse(fs.readFileSync(path.join(folder,'plan.json')))
  spec.ceiling++
  fs.writeFileSync(path.join(folder,'plan.json'),JSON.stringify(spec))
  await assert.rejects(run(folder,true,'no-meter'),/changed/)
  assert.deepEqual(fs.readdirSync(folder),['plan.json'])
  assert.equal((await plan('creative',142)).ceiling,16)
  assert.notEqual((await plan('quality',142)).plans[0].suiteHash,(await plan('quality',143)).plans[0].suiteHash)
  await assert.rejects(plan('quality',17,{fixed:'vendor/model'}),/OAuth/)
})
test('human ballots omit controller labels, reject leaks, duplicate or incomplete ballots',()=>{
  const answers=Object.fromEntries([0,1,2,3].map(i=>['c'+i,{auto:'Липы\n\nAstra Auto · принято · openai/gpt-6.3-astra#max',fixed:'Ели'}]))
  const {cards,key}=ballot(answers)
  assert(!JSON.stringify(cards).match(/openai|astra|auto|fixed/i))
  const votes=cards.map(({id})=>({id,pick:key[id]}))
  assert.equal(tally(cards,key,votes).wins,4)
  assert.throws(()=>tally(cards,key,votes.slice(1)))
  assert.throws(()=>tally(cards,key,[votes[0],...votes.slice(0,3)]))
  votes[0].pick='neither'
  assert(!tally(cards,key,votes).noObservedLoss)
  answers.c0.fixed='Я GPT-6.3'
  assert.throws(()=>ballot(answers),/blind/)
})
test('20% gate withholds conclusions when missing data or failed tasks are present',()=>{
  const rows=['review-challenge','operations'].map(suite=>({suite,complete:true,chatgptOnly:true,equalReview:true,
    target20:{met:true},pairs:Array.from({length:6},()=>({auto:{pass:true}}))}))
  assert.equal(outcome(rows),true)
  rows[0].pairs[1].auto.pass=false
  assert.equal(outcome(rows),false)
  rows[1].target20.met=null
  assert.equal(outcome(rows),null)
})

'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {Script}=require('node:vm')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,inventory,policy,preview,stages,deckProblem}=require(root+'core.ts')
const {boundedPlan,commonJSProblem,deckIdea,fitDecision,verifyEvents,verifyDeck}=require(root+'bounded-review.ts')
const {events,program,slides,idea,deck}=require('./bounded-fixtures.cjs')
const task=text=>analyse([{text}])
const p=policy({localExact:true,providers:['fixture'],maxRequests:3,creativeMaxOutput:12288})
const pool=inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({
  id,providerID:'fixture',enabled:true,capabilities:{input:['text'],output:['text']},
  limit:{context:64000,output:16384},variants:['low','medium','high','max'].map(id=>({id}))})),p)
const plan=text=>boundedPlan(task(text),p)
const check=(src,request=events)=>verifyEvents(plan(request),src,s=>{new Script(s)})
test('early syntax and shape guards can reject but never approve unrelated functions or presentations',()=>{
  const t=task('Напиши на JavaScript функцию sum(a, b). Верни целиком один JS-блок CommonJS. Без файловых и сетевых операций.')
  const probe=src=>commonJSProblem(t,'\x60\x60\x60js\n'+src+'\n\x60\x60\x60',s=>{new Script(s)})
  assert(probe('function sum(a,b){return a+;}'))
  assert(!probe('throw Error("must not execute")'))
  assert(!plan(t.last))
  assert(deckProblem(task(slides),'{"title":"t","sections":[{"body":123}]}'))
  assert(!deckProblem(task(slides),JSON.stringify(deck)))
})
test('conditional plans preserve active checks, full history, choices and explicit reviews',()=>{
  for(const text of [slides,events]){
    const t=task(text)
    assert.equal(preview(pool,t,p).conditionalCheck,'local-'+plan(text).kind)
    for(const pick of [{tools:true},{choice:{required:true}},{risk:true},{goal:'old'},{startIndex:1},
      {fullLog:true},{solo:true},{modalities:['image']},{noWrite:false},{delivery:{}},{implementation:true}])
      assert.equal(boundedPlan({...t,...pick},p),undefined)
    for(const add of [' Проверь другой моделью.',' Независимая проверка обязательна.',' Рецензия.',' Independent review.'])
      assert.equal(plan(text+add),undefined)
    assert.equal(boundedPlan(t,{...p,localExact:false}),undefined)
  }
  assert(!boundedPlan({...task(slides),independent:true},p))
  assert(!plan(events.replace('атомарно','частично').replace('Атомарно','Частично')))
  assert(!plan(events.replace('последнюю','первую')))
  assert(!plan(slides.replace('Тестовые','Фактические')))
  assert(!plan(slides+'\nE6 — ещё 60 ₽'))
  assert(!plan(slides.replace('13 000','-13 000')))
  assert(!plan(slides.replace('45 000','22 000')))
})
test('budget and distinct families must allow the full editorial fallback',()=>{
  const t=task(slides)
  const v=preview(pool,t,p)
  assert.deepEqual(v.stages.map(x=>x.stage),['concept','implementation','review'])
  assert.match(v.stages[0].route,/astra#max$/)
  assert.match(v.stages[1].route,/sol#medium$/)
  assert.equal(v.fallbackReview,v.stages[2].route)
  assert.equal(new Set(v.stages.map(x=>x.route.split('#')[0])).size,3)
  assert(!stages(pool,t,p,[],false).concept)
  assert(!stages(pool,t,{...p,maxRequests:2}).concept)
  assert(!stages(pool,t,{...p,creativeMaxOutput:undefined}).concept)
  assert(!stages(pool.filter(x=>x.alias!=='gpt-6.1-sol'),t,p).concept)
})
test('only the editor receives the slide assignment, never a second full script from the director',()=>{
  assert.doesNotMatch(plan(slides).idea,/слайд|json|комитет|бюджет/iu)
  assert.match(plan(slides).idea,/просили о помощи/)
  assert.equal(deckIdea(idea),idea)
  assert.equal(deckIdea('# Идея\n\n'+idea+'\n### Сценарий\nСлайд 1. '+('траты '.repeat(60))),idea)
  assert.equal(deckIdea('### Пилот\nСлайд 1. Решение комитета\nСлайд 2. Суммы и бюджет, сроки и выводы'),'')
  assert(!plan(slides.replace('просили о помощи','просили слайды')))
})
test('event verification interprets pure rows and detects counterexamples without executing the program',()=>{
  assert.equal(check(program),122)
  assert.equal(check(program.replace('[...newest.values()]','Array.from(newest.values())')),122)
  assert.equal(check(program.replace('const credit=prev&&prev.room===room?prev.qty:0;',
    'let credit=0; if(prev&&prev.room===room)credit+=prev.qty;')),122)
  assert.equal(check(program.replace('const credit=prev&&prev.room===room?prev.qty:0;',
    'let credit=0; if(prev&&prev.room===room)credit-=prev.qty;')),false)
  assert.equal(check(program.replaceAll('BAD','ROOM'),events.replaceAll('BAD','ROOM')),122)
  for(const [a,b]of [['>=p.rev','>p.rev'],['>=p.rev','<=p.rev'],['"NONE"','"BAD"'],['qty<=0','qty<0'],['prev.qty:0','0:0'],
      ['a.id<b.id','a.id>b.id'],['a.delete(key)','a.has(key)'],['qty>f.get','qty>=f.get'],['"USED"','"FULL"'],
      ['f.get(room)-qty','f.get(room)+qty'],['if(prev)f.set','if(!prev)f.set']]){
    assert.equal(check(program.replace(a,b)),false,a)
  }
  assert.equal(check(program,events.replace('наличие room (BAD), затем qty > 0 (ZERO)','qty > 0 (ZERO), затем наличие room (BAD)')),false)
})
test('ambient access, object writes, unsupported syntax, over-budget code or invalid CommonJS cannot prove a result',()=>{
  for(const extra of ['globalThis.probe=true;','process.exit(0);','this.constructor();','const Map=0;','stock.foo=1;',
      'rows.push(0);','rows.sort((a,b)=>0);','while(true){}','const n=1;'.repeat(1600),'for(const x of rows){for(const y of rows){}}',
      'let x=0;const y=x--1;','return\n{};','const p=stock.constructor;','return bookings(stock,rows);']){
    assert.equal(check(program.replace('const newest',extra+'const newest')),undefined,extra.slice(0,40))
  }
  assert(!check(program.replace('{bookings}','{}')))
  assert(!check(program.replace('return {free','return\n{free')))
  assert(!check(program+'\ntext'))
})
test('deck checks recompute from the requested amounts and evidence labels and preserve the opening device',()=>{
  const passed=(value,request=slides)=>!deckProblem(task(request),value)&&verifyDeck(plan(request),JSON.parse(value),idea)
  const good=JSON.stringify(deck)
  assert(passed(good))
  assert(passed(good.replaceAll('E6','E23'),slides.replaceAll('E6','E23')))
  assert(passed(good.replace('13 000','14 000').replace('33 000','34 000').replace('12 000','11 000'),slides.replace('13 000','14 000')))
  for(const [a,b]of [['13 000','14 000'],['33 000','38 000'],['12 000','0'],['неизвестно','известно'],['E4','E1'],
    ['10-й','9-й'],['добровольное','обязательное'],['минимум 10','минимум 11'],['30 сессий','32 сессии'],['9 дней','8 дней'],
    ['не дольше месяца','год'],['не расширяем','расширяем'],['жребию','записи'],['Переверните билет','Спасибо'],['На столе','а'.repeat(230)],
    ['руководителю проекта','ответственному за пилот']]){
    assert(!passed(good.replace(a,b)),a)
  }
  const interior=slides.replace('просили о помощи','просили помочь выбрать работу в интерьер')
  assert(!passed(good,interior))
  assert(passed(good.replace('На столе билет.','Гость накладывает билет с образцом на фото комнаты.'),interior))
})
test('use mathematical notation only for unquoted lower bounds and check the whole deck after fitting',()=>{
  const limit=Array.from(deck.sections[3].heading).length-1
  const brief=slides.replace('heading до 60','heading до '+limit)
  const p=plan(brief),before=JSON.stringify(deck)
  assert(deckProblem(task(brief),before))
  const fitted=fitDecision(p,deck)
  assert(!deckProblem(task(brief),fitted))
  assert(verifyDeck(p,JSON.parse(fitted),idea))
  assert.equal(fitted,before.replace('Минимум 30','≥30').replace('минимум 10','≥10'))
  assert.equal(JSON.stringify(deck),before)
  assert(!fitDecision(plan(slides),deck))
  assert(!fitDecision(p,JSON.parse(before.replace('Минимум 30','«Минимум 30»'))))
  assert(!fitDecision(p,JSON.parse(before.replace('Минимум 30','X'.repeat(70)))))
  assert(!plan(brief+' Заголовки дословно.'))
})

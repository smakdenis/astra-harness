'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,meritDomain,meritCriteria,policy,inventory,preview,critics,reviewPrompt,
  reviewOverhead,reviewVerdict,missingBasis,wantsReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const task=text=>analyse([{text}])
const queries={
  architecture:'Describe a software architecture for a message broker. It must handle lost acknowledgements and concurrent retries across three servers.',
  design:'Предложи макет панели зафиксированной ширины 360 px. Умести в строку кнопку, две метки и отступы по 12 px. Кнопка должна занимать не меньше 140 px.',
  analysis:'В первом потоке из 240 визитов было 48 заказов, во втором из 60 визитов было 24. Какова общая конверсия и можно ли утверждать, что она равна 30%? Покажи расчёт в двух предложениях.'
}
const sample=require('./merit-architecture.cjs')[0]
const p=policy({providers:['fixture'],maxRequests:4,maxOutput:1024})
const pool=inventory(['one','two'].map(id=>({id,providerID:'fixture',enabled:true,variants:[{id:'low'}],
  capabilities:{input:['text'],output:['text']},limit:{context:16384,output:1024}})),p)
const answer='Было 72 заказа на 300 визитов. Общая конверсия равна 24%, а не 30%.'
const first={quote:'72 заказа на 300 визитов',reason:'48 + 24 заказа приходятся на 240 + 60 посещений.'}
const second={quote:'равна 24%',reason:'Деление 72 на 300 даёт 0,24, а среднее двух долей не учитывает размеры потоков.'}
const pass={verdict:'pass',defects:[]}
const vote=(basis=[first,second],rest={})=>JSON.stringify({...pass,basis,...rest})

test('a constrained brief requires an eligible second model and the corresponding criteria',()=>{
  for(const [domain,text]of Object.entries(queries)){
    const t=task(text),plan=preview(pool,t,p)
    assert.equal(meritDomain(t),domain)
    assert(t.independent&&wantsReview(t)&&plan.reviewRequired&&plan.merit===domain)
    assert.deepEqual(plan.stages.map(x=>x.stage),['execution','review'])
    assert.notEqual(plan.stages[0].route,plan.stages[1].route)
    assert(preview(pool.slice(0,1),t,p).blocked)
    assert(preview(pool,t,{...p,maxRequests:1}).blocked)
    const prompt=reviewPrompt([{role:'user',text}],answer,undefined,[],domain)
    for(const criterion of meritCriteria(domain))assert(prompt.includes(criterion))
    assert(!prompt.includes('checks'))
  }
})
test('exercises the released examples without overriding sensitive requests',()=>{
  for(const domain of Object.keys(queries)){
    for(const item of require('./merit-'+domain+'.cjs')){
      const t=task(item.prompt)
      if(['analysis-latency','design-dialog'].includes(item.id)){
        assert(t.risk&&t.independent)
        assert.equal(meritDomain(t),undefined)
      }else assert.equal(meritDomain(t),domain,item.id)
    }
  }
})
test('brief descriptions, transformations, quoted data, strict, solo and tool requests keep their routes',()=>{
  const q=sample.prompt
  for(const text of ['Опиши макет интерфейса.','Переведи на английский: '+q,'Без делегирования. '+q,
    'Верни только JSON. '+q,'Создай файл input.txt. '+q,'Проанализируй текст:\n> '+q,
    'Напиши аннотацию книги. «'+q+'»'])assert.equal(meritDomain(task(text)),undefined,text)
  for(const flags of [{historyOnly:true},{modalities:['image']},{strict:'number'},{stopped:true},
    {statusOnly:true},{choice:{required:true}},{risk:true},{implementation:true}])
    assert.equal(meritDomain({...task(q),...flags}),undefined)
  assert(reviewVerdict(JSON.stringify(pass)))
  assert(!reviewVerdict(vote()))
})
test('the original brief is counted once in a long, multibyte review',()=>{
  const text=sample.prompt+' Примечание. '.repeat(300)
  const t=task(text),full=reviewPrompt([{role:'user',text}],sample.b,undefined,[],meritDomain(t))
  const extra=reviewOverhead(t,full)
  const {technical,reviewer}=critics(pool,t,p,[],pool[0],extra,2)
  assert(preview(pool,t,p).reviewRequired)
  assert.equal(technical.bytes,Buffer.byteLength(full))
  assert.equal(reviewOverhead(t,'x'),0)
  assert(reviewer)
  assert(!critics(pool,t,p,[],pool[0],Buffer.byteLength(full),2).reviewer)
})
test('the reviewer must justify both checks from the current draft and keep the user checklist',()=>{
  assert(reviewVerdict(vote(),0,answer))
  assert(reviewVerdict(vote(),0,answer.replace('на 300','на\n300')))
  assert(!reviewVerdict(vote(),0,'Предыдущий ответ о конверсии 30%.'))
  const checks=[{id:1,ok:true,evidence:'Учтены оба потока с разным числом визитов.'}]
  assert(reviewVerdict(vote(undefined,{checks}),1,answer))
  assert(!reviewVerdict(vote(),1,answer))
  assert(!reviewVerdict(JSON.stringify({...pass,checks}),1,answer))
  assert(missingBasis(JSON.stringify({...pass,checks}),1,answer))
  assert(!missingBasis(vote(undefined,{checks:[{...checks[0],ok:false}]}),1,answer))
  assert(!missingBasis(vote(),0,answer))
})
test('missing evidence may be repaired, while explicit vetoes and malformed votes cannot be retried as approvals',()=>{
  for(const basis of [undefined,[],[first],[first,second,second],[first,first],
    [first,{...second,reason:first.reason}],[first,{...second,quote:first.quote}],
    [first,{...second,reason:'Всё правильно.'}],[first,{...second,reason:'По существу согласен.'}],
    [first,{...second,quote:'В первом потоке'}],[first,{...second,reason:42}]]){
    const json=JSON.stringify({...pass,basis})
    assert(!reviewVerdict(json,0,answer),json)
    assert(missingBasis(json,0,answer),json)
  }
  for(const json of [vote([first,{...second,reason:'Задание вообще не выполнено.'}]),
    vote(undefined,{defects:['Неправильный знаменатель.']}),vote(undefined,{verdict:'fail'}),
    vote(undefined,{extra:'pass'}),'{"verdict":"fail","verdict":"pass","defects":[]}',vote()+'x']){
    assert(!reviewVerdict(json,0,answer),json)
    assert(!missingBasis(json,0,answer),json)
  }
})
test('short exact answers can support two different reasons without lengthening the answer',()=>{
  const proof=quote=>vote([{quote,reason:'Из 200 посетителей оплатили 10.'},
    {quote,reason:'Доля 10 / 200 равна 0,05, значение выражено в процентах.'}])
  assert(reviewVerdict(proof('5%'),0,'5%'))
  assert(!reviewVerdict(proof('5%'),0,'15%'))
  assert(!reviewVerdict(proof(''),0,''))
})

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
const pool=inventory(['gpt-6.3-astra','two'].map(id=>({id,providerID:'fixture',enabled:true,variants:[{id:id==='two'?'low':'max'}],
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

test('a positive label cannot supersede a negative judgment or invite a second vote',()=>{
  for(const statement of ['Первый критерий не выполнен.','**Критерий №2** не соблюдён.',
    'Сумма верна, но ответ неверен.','В ответе нет расчётов, ошибок несколько.',
    'В ответе нет обязательного сравнения.','Ошибка','Ничего не сделано.',
    'Не выполнено важное условие.','Not verified: no source.',
    'Answer does not satisfy the requirements.','The second criterion is not met.',
    'The response is wrong.','The sum is correct. The solution fails the other check.']){
    const basis=vote([first,{...second,reason:statement}])
    const checks=vote(undefined,{checks:[{id:1,ok:true,evidence:statement}]})
    for(const [json,n] of [[basis,0],[checks,1]]){
      assert(!reviewVerdict(json,n,answer),statement)
      assert(!missingBasis(json,n,answer),statement)
    }
  }
})

test('negated defects and quotes from the source can support a proper decision',()=>{
  for(const statement of ['В ответе нет повторов и арифметических ошибок.',
    'В ответе ошибка не обнаружена.','Исходный вывод «Ответ неверен» исправлен.',
    'Пользователь написал «Да. Критерий не выполнен». Это учтено.',
    'Текст “The answer is wrong” переведён дословно.',
    'Сохранена строка \x60Error: the solution is wrong\x60 в исходных данных.',
    'No evidence of duplicates in the input.','The answer does not repeat the error.',
    'The error is zero. Error: 0.','Ошибка: 0 процентов.']){
    const json=vote([first,{...second,reason:statement}],{checks:[{id:1,ok:true,evidence:statement}]})
    assert(reviewVerdict(json,1,answer),statement)
  }
  const quote='Пункт не выполнен'
  assert(reviewVerdict(vote([{quote,reason:'Сохранено точное исходное сообщение.'},second]),0,quote+'. '+answer))
})
test('detailed reviews avoid a redundant call only when every extra citation and finding checks out',()=>{
  const third={quote:'Общая конверсия',reason:'Размеры двух групп различны, поэтому нужно делить суммарные заказы на суммарные визиты.'}
  assert(reviewVerdict(vote([first,second,third]),0,answer))
  for(const extra of [first,{...third,quote:'Подмена'},{...third,reason:first.reason},{...third,reason:'В расчёте допущена ошибка.'}]){
    assert(!reviewVerdict(vote([first,second,extra]),0,answer))
  }
})

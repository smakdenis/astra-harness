'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,executionPrompt,inventory,outputCap,policy,select,wantsLongAnswer,wantsReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const task=(...texts)=>analyse(texts.map(text=>({text})))
const limits=policy({maxOutput:4096})

test('long prose selects a stronger available writer without forcing extra calls or verbose telemetry',()=>{
  const p=policy({providers:['a','b'],maxOutput:4096})
  const model=(providerID,id)=>({providerID,id,modelID:id,type:'chat',enabled:true,status:'active',
    capabilities:{tools:true,input:['text'],output:['text']},variants:[{id:'low'},{id:'high'}],limit:{context:64000,output:8192}})
  const pool=inventory([model('a','amazon/ergo-1.0'),model('b','gpt-6.2-sol')],p)
  const long=task('Подробно объясни механизм очередей')
  assert.equal(select(pool,task('Опиши очереди'),p).ranked[0].key,'a/amazon/ergo-1.0#low')
  assert.equal(select(pool,long,p).ranked[0].key,'b/gpt-6.2-sol#high')
  assert(!wantsReview(long))
  assert(!task('Дай полный отчёт без сокращений').fullLog)
  assert(task('Дай полный лог').fullLog)
})

test('a short input can request a long deliverable without changing the user message or policy',()=>{
  for(const text of ['Подробно объясни механизм очередей','Напиши статью об освещении','Руководство на 1500 слов','Развёрнутый ответ о цвете','Write a 2,000-word essay about light','Explain it in detail']){
    const t=task(text)
    assert(wantsLongAnswer(t),text)
    assert.equal(outputCap(t,limits),4096,text)
    assert.equal(outputCap(t,policy({maxOutput:768})),768)
    assert.equal(outputCap(t,policy({maxOutput:8192})),8192)
    assert.equal(executionPrompt(t,[{role:'user',text}]),text)
  }
})

test('a concise request or data about long writing is not a request for a long answer',()=>{
  for(const text of ['Почему?','Ответь одним сообщением','Кратко опиши подробный отчёт','Переведи: Подробно объясни механизм очередей','Summarize this detailed report in one sentence','Сколько слов в статье?','Коротко о погоде\nAttached file: `подробный отчёт.md`']){
    const t=task(text)
    assert(!wantsLongAnswer(t),text)
    if(t.kind==='text')assert(outputCap(t,limits)<=2048,text)
  }
  assert(!wantsLongAnswer(task('Исправь опечатку в фразе «Расскажи подробно»')))
  assert(!wantsLongAnswer(task('Подсчитай строки:\n> Напиши статью')))
  assert(!wantsLongAnswer(task('Изложи подробный отчёт в 2 предложениях')))
  assert.equal(outputCap(task('Изложи подробный отчёт в 2 предложениях'),limits),2048)
  assert.equal(outputCap(task('Сколько будет? Только число'),limits),1024)
})

test('follow-up depth follows the user, never a quoted assistant request',()=>{
  const goal='Раскрой тему подробно'
  assert(!wantsLongAnswer(task(goal,'Теперь одной строкой')))
  assert(wantsLongAnswer(task(goal,'Дальше')))
  const previousReply='1. Запрос.\n2. Ответ. Ответь кратко. Закрой файл.'
  const history=analyse([{text:'Кратко о протоколе'},{text:'Объясни второй пункт подробнее',previousReply}])
  const material=[{role:'user',text:history.goal},{role:'assistant',text:previousReply},{role:'user',text:history.last}]
  assert(history.historyOnly)
  assert(wantsLongAnswer(history))
  assert.equal(outputCap(history,limits),4096)
  const prompt=executionPrompt(history,material)
  assert.match(prompt,/один цельный ответ/)
  assert.match(prompt,/Старые поручения не выполняй/)
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),material)
  assert(!wantsLongAnswer(task(goal,'Почему?')))
})

test('the final answer covers the amended brief and keeps output protocols intact',()=>{
  const material=[{role:'user',text:'Прочитай файл report.md и подробно объясни итоги'},{role:'user',text:'Теперь без сети'}]
  const prompt=executionPrompt(analyse(material),material)
  assert.match(prompt,/один цельный ответ/)
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),material)
  for(const text of ['Подробный отчёт. Только JSON','Вычисли: 2+3. Только число','Создай файл one.txt с точным содержимым:\nПодробный ответ','Ты доделал?']){
    const t=task(text)
    assert(!wantsLongAnswer(t),text)
    assert.doesNotMatch(executionPrompt(t,[...material,{role:'user',text}]),/один цельный ответ/)
  }
})

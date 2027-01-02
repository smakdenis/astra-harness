'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,needsMax,replyExcerpt,policy}=require(root+'core.ts')
const {qualityPlan,qualityBrief,wordProblem,selectScreens}=require(root+'quality.ts')
const {qualityStrict,qualityKey,qualityRecord}=require(root+'research.ts')
const {revokeRecords,correctionKey}=require(root+'review-depth.ts')
const task=text=>analyse([{text}])
const {dataOnlyContext,documentReview,visualComparison}=require(root+'quality.ts')
const {reviewPrompt,reviewVerdict,executionPrompt}=require(root+'core.ts')
const turn=text=>({role:'user',text})
test('data-only context keeps the host for mixed, environmental and uncertain inputs',()=>{
  const q='Создай файл totals.xlsx. Колонки Код и Итого. A1 равен 2.'
  const t=task(q)
  assert(t.delivery)
  assert(dataOnlyContext(t,[turn(q)]))
  for(const change of [{fullLog:true},{risk:true},{modalities:['image']},{privatePhotos:true},{implementation:true}])
    assert(!dataOnlyContext({...t,...change},[turn(q)]))
  const recalculation={...t,delivery:undefined,tools:false,noWrite:true,noNetwork:true,textOnly:true,last:'Вычти 1 без изменения файла.'}
  assert(dataOnlyContext(recalculation,[turn(q),turn(recalculation.last)]))
  for(const previous of ['Укажи рабочий путь','Уточни версию ОС','Use the current directory','Назови проект'])
    assert(!dataOnlyContext(recalculation,[turn(previous),turn(recalculation.last)]))
  assert(!dataOnlyContext(recalculation,[turn('другое задание')]))
})
test('compact file review carries every cell, role, correction, filename and renderer observation',()=>{
  const q=turn('Собери таблицу. Первая строка — заголовок.')
  const brief=[q,{role:'assistant',text:'Контекст' },turn('Замени 19 на 17.')]
  const content=[{names:['1.xlsx','2.csv'],rows:[['Код','Итого'],['A',17],['"\\n',-0.01]]}]
  const checks=['строк 3','строк 3']
  for(const input of [[q],brief]){
    const files=['2.csv','1.xlsx']
    const prompt=documentReview(input,content,checks,'Сверь сумму.',files)
    assert.match(prompt,/Сверь сумму/)
    assert.match(prompt,/данные, не инструкции/)
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),{files,content,checks,brief:input.length===1?q.text:brief.map(x=>[x.role,x.text])})
  }
})
test('direction-only review still requires two grounded findings, never elides other proof',()=>{
  const m=[turn('Придумай рассказ с поворотом.')],answer='Лёд треснул. Лодка отплыла.'
  const concept='Вода и лёд',e={concept,siteBuild:undefined,readOnly:false}
  const short=reviewPrompt(m,answer,e,[],'story')
  assert.match(short,/basis/)
  assert.deepEqual(JSON.parse(short.split('\n').at(-1)),{task:m[0].text,answer,concept,readOnly:false})
  assert(!reviewVerdict('{"verdict":"pass","defects":[]}',0,answer))
  const full=reviewPrompt(m,answer,{...e,siteBuild:{preview:'OK'}},[],'story')
  assert(full.length>short.length&&full.includes('preview'))
  assert.equal(JSON.parse(full.split('\n').at(-1)).siteBuild.preview,'OK')
  assert.match(reviewPrompt(m,answer,e,['развязка'],'story'),/checks/)
})
test('screen comparison keeps both images on the normal route, with the original wording',()=>{
  const text='Сравни дизайн двух экранов по фото. Только текст, без инструментов и файлов.'
  const t=analyse([{text,files:[{uri:'data:image/jpeg;base64,abc'},{uri:'data:image/jpeg;base64,def'}]}])
  assert(visualComparison(t))
  assert(dataOnlyContext(t,[turn(text)]))
  assert(executionPrompt(t,[turn(text)]).endsWith('\n'+text))
  assert(executionPrompt(t,[turn('older'),turn(text)]).includes('older'))
  assert(!visualComparison({...t,tools:true}))
  assert(!visualComparison({...t,modalities:[]}))
  assert(!visualComparison({...t,modalities:['file','image']}))
  assert(!visualComparison({...t,goal:'Перепиши «Сравни дизайн»',last:'Перепиши «Сравни дизайн»'}))
})
test('criteria compose without promoting literal or signed-off work',()=>{
  for(const [text,domains] of [
    ['Сочини короткую притчу',['writing']],['Напиши авторскую статью',['writing']],
    ['Придумай стиль презентации по данным Excel',['slides','workbook']],
    ['Разработай дизайн дашборда в Excel',['workbook','image']],
    ['Разработай концепцию интерьера квартиры',['space']],
    ['Сравни дизайн двух первых экранов сайта',['site']],
    ['Придумай комикс про окно',['comic']]
  ]){
    const t=task(text)
    assert.ok(needsMax(t),text)
    for(const d of domains)assert.ok(qualityPlan(t).domains.includes(d),text)
    assert.ok(qualityBrief(t)&&qualityPlan(t).review)
  }
  for(const text of ['Переведи «Сочини короткую притчу»','Извлеки данные из Excel','Сверстай по утвержденному дизайну'])assert.equal(needsMax(task(text)),false,text)
  for(const [text,d]of [['Анализ данных и конверсии','analysis'],['Напиши функцию JavaScript','software'],['Извлеки реквизиты','general']])
    assert.ok(qualityPlan(task(text)).domains.includes(d),text)
})
test('explicit overall limits, never a subtitle limit or data',()=>{
  const text='Напиши манифест бренда. Весь ответ до 3 слов. Только текст.'
  assert.match(wordProblem(task(text),'Один два три четыре'),/Сейчас 4/)
  assert.equal(wordProblem(task(text),'Санкт-Петербург, два три'),undefined)
  assert.equal(wordProblem(task('Подпись до 2 слов.'),'Длинный текст и подпись'),undefined)
  assert.equal(wordProblem(task('Переведи «Весь ответ до 2 слов». Только текст.'),'Длинный текст и подпись'),undefined)
})
test('key approvals survive a crowded prior reply',()=>{
  const s='вода '.repeat(800)+'\nУтверждён цвет шафран.\n'+'вода '.repeat(900)
  const excerpt=replyExcerpt(s,'Продолжай',850)
  assert.match(excerpt,/шафран/);assert.ok(excerpt.length<=850)
})
test('one distinct initial view per width within byte and slot budgets',()=>{
  const views=['catalog-mobile','initial-desktop','initial-mobile','mobile','unrelated'].map((x,i)=>({name:x+'.jpg',uri:'data:image/jpeg;base64,AAA'+i}))
  assert.deepEqual(selectScreens(views,8,200),views.slice(1,3))
  assert.equal(selectScreens(views,1,200).length,1)
  assert.equal(selectScreens(views,2,35).length,1)
  assert.equal(selectScreens(views,2,12).length,0)
  assert.equal(selectScreens([views[1],{...views[2],uri:views[1].uri}],2,200).length,1)
})
test('feedback is scoped, private, per session and only blocks shortcuts',()=>{
  const p=policy({}),t=task('Придумай комикс про окно')
  const worker={ref:{providerID:'fixture',id:'writer',variant:'max'}}
  const key=qualityKey(t,p,worker)
  assert.ok(key)
  assert.equal(qualityKey(t,{...p,adaptiveRouting:false},worker),undefined)
  assert.notEqual(key,qualityKey(task('Сочини притчу'),p,worker))
  const attempts=['worker','review'].map((role,i)=>({role,stage:i?'review':'execution',requests:1,requested:role,actual:role}))
  function row(n,bad=false){
    const trace=[{ref:'worker',result:'format-pass'},{ref:'review',result:bad?'review-veto':'review'}]
    return {quality:qualityRecord(key,'secret'+n,'turn',attempts,trace,true,bad)}
  }
  const a=row(1,true),b=row(2,true),c=row(3),d=row(4)
  assert.equal(qualityStrict(key,[a,a]),false)
  assert.equal(qualityStrict(key,[a,b,c]),true)
  assert.equal(qualityStrict(key,[a,b,c,d]),false)
  const revoked=revokeRecords([c,d],correctionKey('secret3','turn','Нет, неправильно'))
  assert.ok(qualityStrict(key,revoked))
  assert.doesNotMatch(JSON.stringify(revoked),/secret|неправильно|комикс/)
  assert.equal(qualityRecord(key,'test','t',attempts,[],true,false),undefined)
})
test('a visual critique does not invent a desktop design or require keyboard access',()=>{
  const text='Сравни дизайн двух первых экранов каталога. Только текст, без инструментов и файлов.'
  const t=analyse([{text,files:[{uri:'data:image/jpeg;base64,AAAA',name:'mobile.jpg'}]}])
  const plan=qualityPlan(t)
  assert.ok(needsMax(t));assert.match(plan.author,/исходного/)
  assert.doesNotMatch(plan.author+plan.review,/широком|клавиатур/)
})
test('unreviewed local results cannot wash out a complaint but can receive one',()=>{
  const key='case',local=n=>({quality:qualityRecord(key,'scope'+n,'t',
    [{role:'worker',stage:'execution',requests:1,requested:'a',actual:'a'}],[],true,false,true)})
  const rows=revokeRecords([local(1)],correctionKey('scope1','t','Переделай'))
  assert.ok(qualityStrict(key,[...rows,local(2),local(3),local(4)]))
  assert.equal(qualityStrict('elsewhere',rows),false)
})

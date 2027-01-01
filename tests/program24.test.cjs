'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {stockCounter}=require(root+'reconcile.ts')
const {stockJob,executeLedger,verifyProgram,creativeChecks}=require(root+'program.ts')
const {task,plan,rules}=require('./program-fixtures.cjs')
test('bound dataset stays local and contradictory or ambiguous instructions never become programs',()=>{
  const job=stockJob(task,stockCounter(task),true)
  assert.ok(job.compile.prompt.includes(rules))
  assert.ok(job.compile.prompt.endsWith('Без инструментов.'))
  assert.ok(!job.compile.prompt.includes('unit0'))
  assert.equal(stockJob(task,stockCounter(task),false).compile,undefined)
  assert.equal(stockJob(task+' Учти скидку.',job.reference,true).compile,undefined)
  for(const delta of [{filter:'before'},{price:'average'},{extra:'override'},{month:'2025-02'},{opening:{T:1}},{order:['id','date']},{revision:'min'},{includeOpening:true}]){
    assert.equal(executeLedger(job.compile,JSON.stringify({...plan,...delta})),undefined)
  }
  for(const bad of ['null','[]','{"month":true,'+JSON.stringify(plan).slice(1),'[not json]'])assert.equal(executeLedger(job.compile,bad),undefined)
  assert.equal(verifyProgram(job,'{}').status,'unknown')
  assert.equal(verifyProgram(job,'not json').status,'unknown')
})
test('independent exact reducer agrees under ties, time boundaries, reversal and rejection conflicts',()=>{
  for(let n=0;n<40;n++){
    const q=task.replace('unit0;1;', 'unit1;1;').replace('unit2;1;2025-03-15;SALE','unit1;2;2025-04-15;SALE')
      .replace('unit3;1;2025-03-15;SALE;T;1;', 'unit3;1;2025-03-20;REF;T;'+n+';')
      .replace('unit4;1;2025-03-15;SALE;T;1;8','unit4;1;2025-03-20;REF;X;0;-1')
      .replace('unit5;1;2025-03-15;SALE','unit5;1;2025-03-15;VOID')
      .replace('unit6;1;2025-03-15;SALE','unit6;1;2025-03-15;REF')
    const reference=stockCounter(q),job=stockJob(q,reference,true)
    const result=executeLedger(job.compile,JSON.stringify(plan))
    assert.deepEqual(JSON.parse(result),reference)
    assert.equal(verifyProgram(job,result).status,'pass')
    assert.equal(verifyProgram(job,result.replace('"inc":','"inc":1.0,"inc":')).status,'unknown')
  }
})
test('objective constraints check locations and word count without inferring artistic merit',()=>{
  const gate=creativeChecks('История из 3 кадров. В кадре 2 Зоя дословно говорит «Стой!»')
  const proofs=[]
  assert.match(gate('1. «Стой!»\n2. Тень\n3. Ветер',proofs),/кадр 2/)
  assert.equal(gate('1. Тень\n2. «Стой!»\n3. Ветер',proofs),undefined)
  assert.equal(gate('Нет нумерации',proofs),undefined)
  const caption=creativeChecks('Подпись до 2 слов')
  assert.match(caption('Подпись: «Вода и ветер»',proofs),/подпись/)
  assert.equal(caption('Подпись: «Северо-запад — ветер»',proofs),undefined)
  assert.equal(caption('Подпись для интерьера: «Тихая вода»',proofs),undefined)
  assert.equal(gate('| **1.** Тень | **2.** «Стой!» | **3.** Ветер |',proofs),undefined)
  assert.deepEqual(proofs.map(x=>x.status),['veto','pass','unknown','veto','pass','pass','pass'])
})
test('visual checks reject missing support, swapped titles, shared labels and made-up prices',()=>{
  const {screenPlan}=require(root+'quality.ts'),{analyse}=require(root+'core.ts')
  const {screenProof}=require(root+'program.ts')
  const q='Сравни дизайн двух экранов. Во вложениях сначала A, затем B. Ширина 380, высота 780. Выбери лучший, опиши преимущество второго, правку и условие приёмки. Подпись до 6 слов. Весь ответ до 100 слов. Только текст, без инструментов и файлов.'
  const t=analyse([{text:q,files:['x','y'].map(n=>({name:n+'.jpg',uri:'data:image/jpeg;base64,AAAA'}))}])
  const plan=screenPlan(t)
  assert.ok(plan)
  for(const delta of [{risk:true},{noShell:true},{independent:true},{tools:true},{choice:{}},{privatePhotos:true},{startIndex:1},{historyOnly:true},{visualFeedback:true},{strict:'json'}])assert(!screenPlan({...t,...delta}))
  for(const extra of [' Требуется вторая модель.',' Проверь контраст.',' Без распознавания.',' Нужна экспертная оценка.',' Выполни аудит.']){
    assert(!screenPlan({...t,last:q+extra,goal:q+extra}),extra)
  }
  const a='A: «Открыть архив»\nB: «Зимний лес»\nВыбираю B. На светлом фоне видны тонкие тени. Две рамы помещаются рядом. Преимущество A — сразу видна цена 25 000 ₽.\nПравка: вынести стоимость под работы.\nПриёмка: при 380×780 обе работы и стоимость видны без прокрутки.\nПодпись: «Тени двух рам».'
  const ocr=['Общий заголовок Открыть архив Выбор коллекции 25000р','Общий заголовок Зимний лес и парк Фотографии']
  const valid=(answer,ocrRows=ocr)=>{
    const checks=[]
    creativeChecks(q)(answer,checks)
    return screenProof(plan,answer,ocrRows,checks)
  }
  assert.ok(valid(a))
  assert(!valid(a,ocr.slice().reverse()))
  for(const [what,replacement] of [['Зимний лес','Общий заголовок'],['25 000','24 000'],['380','390'],['Приёмка','Планы'],['Выбираю B','Выбираю B, выбираю A'],['Тени двух рам','Вода и свет на краю новой рамы']]){
    assert(!valid(a.replace(what,replacement)),what)
  }
})

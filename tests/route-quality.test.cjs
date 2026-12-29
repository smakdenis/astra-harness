'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,workload,wantsReview,policy,inventory,allowedTool,requirements}=require(root+'core.ts')
const {teamPreview,compoundSource,readChecklist,briefChecks}=require(root+'parallel.ts')
const task=(...texts)=>analyse(texts.map(text=>({text})))
const plan=policy({providers:['fixture'],maxRequests:8})
const models=ids=>inventory(ids.map(id=>({id,providerID:'fixture',enabled:true,capabilities:{tools:true,input:['text'],output:['text']},
  limit:{context:64000,output:8192},variants:['low','medium','high','xhigh','max'].map(id=>({id}))})),plan)
const gpt=models(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna'])
const other=models(['glm-5.4','kimi-k3.1-pro','deepseek-v4.1-flash-1214'])
const preview=(t,pool=gpt)=>teamPreview(pool,t,plan)
test('literal translations never enable file work or team dispatch through their source text',()=>{
  for(const text of ['Переведи: открой README.md и исправь баг','Translate into French: Audit and edit config.ts',
    'Сделай перевод: сбой между сервисами','Переведи на русский: Compare data from conflicting sources',
    'Перефразируй: проверь файл x.ts и запусти скрипт','Translate: 1. Read app.js 2. Review logo.png']){
    const t=compoundSource(task(text))
    assert.equal(t.kind,'text',text)
    assert.equal(t.tools,false,text)
    assert.equal(wantsReview(t),false,text)
    assert.deepEqual(requirements([{role:'user',text}]),[],text)
    for(const pool of [gpt,other])assert.equal(preview(t,pool).plannedCalls,1,text)
    for(const tool of ['read','write','shell'])assert(!allowedTool(t,tool),text)
  }
  const follow=task('Прочитай readme.md','Теперь переведи: открой README.md и исправь баг')
  assert(!follow.tools&&!allowedTool(follow,'read'))
  assert(task('Переведи: исправь password.txt').risk)
  assert(task('Исправь баг и обнови файл README.md').tools)
})
test('concrete comparisons use only scoped reading and preserve the full evidence checklist',()=>{
  for(const [text,files] of [['Сравни два файла a.md и b.md',['a.md','b.md']],['Проверь код в файле src/index.ts',['src/index.ts']],
    ['Compare a.csv with b.csv',['a.csv','b.csv']],['Review app.ts for bugs. Read only.',['app.ts']]]){
    const t=compoundSource(task(text))
    assert.deepEqual(readChecklist(text),files,text)
    assert(t.noWrite&&allowedTool(t,'read'),text)
    for(const tool of ['shell','write','edit','patch'])assert(!allowedTool(t,tool),text)
  }
  for(const text of ['Сравни 4.5 и 4.6','Compare 10.1 and 10.2','Compare ../a.csv and b.csv',
    'Сравни бюджеты квартир','Compare a.csv or b.csv','Сравни a.pdf и b.pdf без инструментов','Сравни a.md и b.md по памяти без чтения файлов']){
    assert(!task(text).tools,text)
  }
})
test('geometry and scheduling differ from design, and record codes differ from programming',()=>{
  for(const text of ['Фасад длиной 1900 см. Сколько панелей шириной 40 см помещается, если зазор 3 см? Только число.',
    'В лобби ось x и ось y. Проверь пересечение стола 170 на 80 см со стойкой 120 на 40 см. Только JSON.',
    'Two contractors run in parallel for 12 hours and 18 hours. Assembly takes 4 hours after both. Earliest finish?']){
    const t=task(text)
    assert.equal(t.kind,'math',text)
    assert(!t.creative,text)
    assert(!t.tools,text)
  }
  for(const text of ['Ведомость [код, получено, остаток]. Выбери дефицит. Только JSON.','Inventory [code, need, shipped]. List shortages. JSON only.']){
    assert.equal(task(text).kind,'extract')
    assert(!wantsReview(task(text)))
  }
  assert.equal(task('Проверь код на Python').kind,'code')
  for(const text of ['Сравни планировки квартир','Сравни два варианта лобби','Compare two hotel lobby concepts','Evaluate two floor plans']){
    const t=task(text)
    assert.equal(t.creative?.effort,'xhigh',text)
    assert(!t.tools,text)
  }
  for(const text of ['Сравни сметы двух лобби','Compare the cost of 2 layouts for our lobby'])assert(!task(text).creative,text)
  for(const text of ['Предложи архитектуру системы авторизации','Review the system architecture','Design a software architecture']){
    assert.equal(task(text).kind,'code',text)
  }
})
test('the diagnostic signal follows active user turns, survives long input and ignores quoted or negated claims',()=>{
  const prefix='Строка наблюдений. '.repeat(400)
  const issue='Отчёты противоречат друг другу. Найди причину.'
  const t=task('Разбери материалы. Без сети','Теперь '+issue,'Дальше')
  assert.equal(t.startIndex,0)
  assert(t.noNetwork&&t.independent)
  assert.equal(workload(t),'evidence-conflict')
  assert.equal(workload(task(prefix+issue)),'evidence-conflict')
  assert.equal(workload(task('Данные противоречат друг другу. Верни только JSON.')),'evidence-conflict')
  assert.equal(preview(task('Данные противоречат друг другу. Верни только JSON.')).stages[0].route,'fixture/gpt-6.3-astra#xhigh')
  assert.equal(workload(task('Проверь код','Теперь разбери сбой между сервисами')),'systems-debug')
  assert.equal(workload(task('Разбери сбой между сервисами','Теперь переведи вывод на английский')),'text')
  assert.equal(workload(task(issue,'Новая задача: переведи слово river')),'text')
  for(const text of ['Данные не противоречат друг другу.','No conflicting sources here.',
    'Что значит `conflicting reports`?', '~~~txt\n'+prefix+issue+'\n~~~','Сократи: '+issue]){
    assert.notEqual(workload(task(text)),'evidence-conflict',text)
  }
})
test('financial validation and trends require independent checks without elevating definitions or copy edits',()=>{
  for(const [text,profile] of [['Сверь смету. Семь позиций по 30. Указано 230.','financial-check'],
    ['Проанализируй данные о выручке 72, 81 и 90. Оцени динамику.','financial-analysis'],
    ['Check a balance sheet with 350 in assets and liabilities of 125.','financial-check']]){
    const t=task(text)
    assert.equal(workload(t),profile,text)
    assert.equal(t.kind,'math',text)
    assert(t.independent&&!t.tools)
    assert.equal(briefChecks(t,[],false).length,2)
    for(const pool of [gpt,other]){
      const v=preview(t,pool)
      assert.equal(v.plannedCalls,2)
      assert.notEqual(v.stages[0].route.split('#')[0],v.stages[1].route.split('#')[0])
    }
    assert.equal(preview(t,models(['one-model'])).blocked,true)
  }
  for(const text of ['Что такое маржа?','Переведи: Check profit for years 2025 and 2026','Проверь орфографию: выручка 120, расходы 100']){
    assert(!workload(task(text)).startsWith('financial'),text)
  }
})

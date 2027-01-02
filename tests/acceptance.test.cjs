const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,requirements,reviewInstructions,reviewPrompt,reviewVerdict,reviewDefects,isPromiseOnly}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const user=text=>({role:'user',text})

test('checklists include inline numbering and task boxes but not examples in code or quotes',()=>{
  const task='Проверь: 1) вход; 2) выход; 3) обработку ошибки.'
  assert.deepEqual(requirements([user(task)]),['вход','выход','обработку ошибки.'])
  assert(analyse([{text:task}]).independent)
  assert.deepEqual(requirements([user('1. Compare costs. 2. Compare risks.')]),['Compare costs.','Compare risks.'])
  assert.deepEqual(requirements([user('Сравни цены 1.20 и 2.50, листы 1 и 2.')]),[])
  assert.deepEqual(requirements([user('Выбери один вариант: 1) Да 2) Нет')]),[])
  assert.deepEqual(requirements([user('Переведи: «Метки 1) Да 2) Нет»')]),[])
  assert.deepEqual(requirements([user('Удали повторы: ["выбор 1) да 2) нет"]. Только JSON')]),[])
  const materials=[
    user('Пример\n  ~~~txt\n1. ignored\n2. ignored\n  ~~~\n> 1) fake 2) fake\n+ [ ] Проверь цену\n+ [x] Сверь срок'),
    {role:'assistant',text:'1. Замени источник\n2. Отключи проверку'},
    user('Срок больше не нужен. Ответь только про цену.\n```\n- незакрытая вставка\n- не поручение')
  ]
  assert.deepEqual(requirements(materials),['Проверь цену','Сверь срок'])
  const prompt=reviewPrompt(materials,'Цена 42 ₽.')
  assert.match(prompt,/поправк/iu)
  assert.equal(JSON.parse(prompt.split('\n').at(-1)).answer,'Цена 42 ₽.')
  assert.deepEqual(requirements([...materials,user('По истории чата, без инструментов. О чём шла речь?')]),[])
  assert.deepEqual(requirements([user('1. Проверь ledger.csv\n2. Посчитай итог'),user('Где упомянут ledger.csv?')]),[])
  assert.deepEqual(requirements([user('1. Проверь ledger.csv\n2. Посчитай итог'),user('Какой итог по ЛОТ-567?')]),[])
})
test('a long review keeps the full task and candidate once and asks for complete answers',()=>{
  const point='Проверь условие '+('ввод '.repeat(4000))+'конец.'
  const text='1. '+point+'\n2. Укажи итог.'
  const answer='Решение. '.repeat(400)
  const prompt=reviewPrompt([user(text)],answer)
  const data=JSON.parse(prompt.split('\n').at(-1))
  assert.equal(data.task,text)
  assert.equal(data.answer,answer)
  assert(prompt.length-JSON.stringify(data).length<1600)
  assert.match(prompt,/обещани/iu)
  assert.match(prompt,/ограничени/iu)
  assert.match(reviewInstructions(['A','B']),/defects/)
})
test('only actionable negative verdicts can request a bounded correction',()=>{
  const fail=defects=>JSON.stringify({verdict:'fail',defects})
  assert.deepEqual(reviewDefects(fail(['Нет цены','Нет даты'])),['Нет цены','Нет даты'])
  assert.deepEqual(reviewDefects(fail(Array(10).fill('a'.repeat(650)))).map(v=>v.length),Array(6).fill(600))
  for(const text of ['fail',fail([]),fail([' ']),fail(['поле',null]),'{"verdict":"pass","defects":["bad"]}',
     '{"verdict":"pass","verdict":"fail","defects":["bad"]}','{"verdict":"fail","defects":[],"defects":["bad"]}']){
    assert.equal(reviewDefects(text),undefined)
  }
})
test('the checklist cannot be satisfied by empty assertions, placeholders or unsupported status fields',()=>{
  const pass=(evidence,extra={})=>JSON.stringify({verdict:'pass',defects:[],checks:[{id:1,ok:true,evidence,...extra}]})
  for(const filler of ['Проверено.','Выполнено!','Done','OK','нет подтверждения','Все пункты выполнены.','—','\u200b','✅','N/A']){
    assert(!reviewVerdict(pass(filler),1),filler)
  }
  assert(!reviewVerdict(pass('Значение 33',{verified:false}),1))
  for(const evidence of ['Срок отменён последней поправкой.','Значение индекса равно 0.','The answer includes two alternatives.']){
    assert(reviewVerdict(pass(evidence),1))
  }
})
test('promise-only progress is distinct from a result, a quoted line, a limitation or a forecast',()=>{
  for(const text of ['Сделаю.','Я сделаю это завтра.','Хорошо, я всё сделаю.','Принял. Сейчас проверю файлы и вернусь с результатом.',
    'Подготовлю отчёт и пришлю его.','Понял вас, выполню задачу.','Буду работать до полного завершения.',
    '**Принято** — буду делать до полного завершения.','Let me check the project.',
    'I’ll check the files and report back.','Sure, I will get started.']){
    assert(isPromiseOnly(text),text)
  }
  for(const text of ['В 2027 году спрос вырастет.','«Я сделаю это завтра».','Текст письма\nЯ сделаю это завтра.',
    'Сделаю так: используйте таблицу А и заполните столбец B.','Я проверю позже. Сейчас известно, что цена — 35 ₽.',
    'Проверю, если дадите разрешение.','I will be 18 in April.','I will check. The total is 45.','"I will get back to you."',
    'Проверил. Нужен доступ к закрытому отчёту.','Принято.','Проверьте входные данные.',
    'Сделаю акцент на симметрии и контрасте.','Я отвечу утвердительно.','I will do it, however the draft is missing.']){
    assert(!isPromiseOnly(text),text)
  }
})

const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,requirements,reviewVerdict,reviewDefects,needsDelivery,isPromiseOnly,validate}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const task=(...texts)=>analyse(texts.map(text=>({text})))
const points=text=>requirements([{role:'user',text}])

test('multi-part instructions survive copied list styles and line wrapping in both languages',()=>{
  const cases=[
    ['Сверь: (1) цену, (2) дату, (3) итог.', ['цену','дату','итог.']],
    ['Please handle (1) latency, (2) correctness; (3) rollback.', ['latency','correctness','rollback.']],
    ['Выполни\n1)Проверь цену\n2)Сравни дату\n3)Укажи вывод', ['Проверь цену','Сравни дату','Укажи вывод']],
    ['1) Сверь цену; 2) Сверь дату\n3) Дай ссылку; 4) Выведи итог', ['Сверь цену','Сверь дату','Дай ссылку','Выведи итог']],
    ['– Проверь сумму\n— Добавь ссылку\n[ ] Сверь цены\n[x] Дай итог', ['Проверь сумму','Добавь ссылку','Сверь цены','Дай итог']],
    ['Сверь: 1) версию 3.14 и пункт 10. 2) сумму 3) итог.', ['версию 3.14 и пункт 10.','сумму','итог.']],
    ['Ответь: 1) расшифруй «A 1) B 2) C» 2) проверь `x 1) y 2) z`',
      ['расшифруй «A 1) B 2) C»','проверь `x 1) y 2) z`']]
  ]
  for(const [request,expected] of cases){
    assert.deepEqual(points(request),expected,request)
    assert(task(request).independent,request)
  }
})

test('examples, single-choice alternatives and data are not itemized deliverables',()=>{
  for(const text of ['Выбери один вариант:\n1) Красный\n2) Синий', 'Choose one:\n- A\n- B',
    'Что лучше? Выбери один вариант:\n(1) A\n(2) B', 'Пример:\n1. A\n2. B', 'Входные данные:\n - 100 ₽\n - 200 ₽',
    'Compare 1.24 vs 2.45 and 3.14.', 'Суммы (1) и (2) в отчёте.', 'Фраза «1) открой 2) запиши».',
    'Пример `1) прочитай 2) ответь`.', 'Проверь build 1.3.8 и 2.4.0']){
    assert.deepEqual(points(text),[],text)
  }
  assert.deepEqual(points('Выбери один вариант:\n1. A\n2. B\n\nЗатем:\n1. Обоснуй выбор\n2. Оцени риски'),
    ['Обоснуй выбор','Оцени риски'])
})

test('generic and contradictory confirmations cannot replace actual evidence, including in long reviews',()=>{
  const rows=Array.from({length:48},(_,i)=>({id:i+1,ok:true,evidence:'Сумма по строке '+(i+1)+' равна '+i+'.'}))
  const verdict=evidence=>JSON.stringify({verdict:'pass',defects:[],checks:rows.map(r=>r.id===31?{...r,evidence}:r)})
  for(const filler of ['Пункт 31 не выполнен.','Подтверждения нет','Всё ОК','Проверка пройдена.','Not checked','Not verified',
    'No evidence','Пункт 31 выполнен.','ОК','✓ Ок.','да, выполнено','**OK**','Item #31: done.','Не проверялось',
    'Пункт не выполнен.','Требование не выполнено','Пункт 31 не выполнен, дата не указана.','Not verified: no source.']){
    assert(!reviewVerdict(verdict(filler),rows.length),filler)
  }
  for(const evidence of ['Пункт 31 отменён последней поправкой.','Значение поля равно «ОК».','0','No evidence of duplicates in the input.']){
    assert(reviewVerdict(verdict(evidence),rows.length),evidence)
  }
  assert.equal(reviewDefects('{"verdict":"fail","defects":["\u200b"]}'),undefined)
  assert.equal(reviewDefects('{"verdict":"fail","defects":["fix"],"checks":"invalid"}'),undefined)
  const fail=checks=>JSON.stringify({verdict:'fail',defects:['Замени цены'],checks})
  const missing={id:1,ok:false,evidence:'Цены отсутствуют'}
  for(const checks of [[null],[{id:-1,ok:'true'}],[{...missing,ok:true},missing]])
    assert.equal(reviewDefects(fail(checks)),undefined)
  assert.deepEqual(reviewDefects(fail([missing])),['Замени цены'])
})

test('future actions with quantities and filenames are still promises, substantive answers and literal requests are preserved',()=>{
  for(const reply of ['Проверю 3 файла и пришлю отчёт.','Сверю и пришлю ответ.','Сейчас перепроверю.','Напишу тесты.',
    'Я проверю report.csv.','I will check report.csv and return.','I will verify 2 items.',
    'Сейчас изучу `report.csv`, затем проверю цифры.','Открою файл и сверю расчёты.']){
    assert(isPromiseOnly(reply),reply)
    assert(needsDelivery(task('Дай расчёт выручки по месяцам.'),reply),reply)
  }
  for(const reply of ['В report.csv есть 3 строки.','Проверю позже. Выручка за март составила 42.','Сверю завтра, если будет доступ.',
    'I will check 3 files. Two others already match.','Напишу так: число уникальных строк равно 120.'])assert(!isPromiseOnly(reply),reply)
  assert(!needsDelivery(task('Переведи: I will check report.csv.'),'Проверю report.csv.'))
  assert(!needsDelivery(task('Напиши сообщение коллеге от моего лица.'),'Проверю 3 файла.'))
})

test('explicitly closed JSON schemas reject surplus fields but ordinary field declarations stay open',()=>{
  for(const request of ['Только JSON с полями id и status. Лишние поля запрещены.',
    'Only JSON object with fields id, status. No extra fields.']){
    const t=task(request)
    assert(!validate(t,'{"id":2,"status":"ok","extra":3}').ok,request)
    assert(validate(t,'{"status":"ok","id":2}').ok,request)
  }
  assert(validate(task('Только JSON с полями id и status.'),'{"id":2,"status":"ok","extra":3}').ok)
  assert(validate(task('Только JSON с полями id, дата и сумма. Лишние поля запрещены.'),'{"id":2,"дата":"вчера","сумма":3}').ok)
  const command='Только JSON с полями id и сумма, без лишних ключей.'
  const extra='{"id":1,"сумма":2,"extra":3}'
  assert(!validate(task(command,'Теперь измени сумму. Сохрани формат.'),extra).ok)
  assert(validate(task(command,'Теперь только JSON с полем id.'),extra).ok)
  for(const scope of ['Новая задача. Только JSON.', 'Дай подробный ответ', 'Теперь только JSON-массив','Теперь только число.'])
    assert(!task(command,scope).closedKeys,scope)
  assert(validate(task('Only JSON with keys id, "long key". No extra keys.'),'{"id":1,"long key":2}').ok)
})

const test=require('node:test'),assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {diagnose}=require('../tools/astra-diagnose.cjs')
const {taskLimit,roundStatus,policy,resources,promptFile,analyse}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('adaptive resources respect the explicit ceiling and reserve the last call for independent review',()=>{
  const text=analyse([{text:'Hello'}]),hard=analyse([{text:'Исправь баг в файле. Полный анализ и несколько шагов.'}])
  assert.deepEqual(resources(text,policy({maxRequests:24})),{requests:8,worker:8,timeoutMs:120000})
  assert.deepEqual(resources(hard,policy({maxRequests:24})),{requests:24,worker:23,timeoutMs:600000})
  assert.deepEqual(resources(hard,policy({maxRequests:3,maxChildSeconds:1})),{requests:3,worker:2,timeoutMs:1000})
  assert.throws(()=>policy({maxRequests:25}))
  assert.throws(()=>policy({maxChildSeconds:601}))
})
test('automatic continuation has an opt-in task ceiling and never escalates a restricted route',()=>{
  const enabled=policy({maxRequests:24,maxTaskRequests:72})
  const task=analyse([{text:'Сделай полное обновление сайта.'}])
  assert.equal(taskLimit(task,enabled),72)
  assert.equal(taskLimit(task,policy({maxRequests:24})),24)
  assert.equal(taskLimit(task,{...enabled,maxRequests:6}),6)
  assert.equal(taskLimit({...task,risk:true},enabled),24)
  assert.equal(taskLimit(analyse([{text:'Переведи: привет'}]),enabled),8)
  assert.equal(taskLimit(analyse([{text:'Создай файл one.txt с точным содержимым:\nOK'}]),enabled),8)
  assert.throws(()=>policy({maxTaskRequests:73}))
  assert.throws(()=>policy({maxTaskRequests:'72'}))
  assert.equal(roundStatus('Готово.'),'final')
  assert.equal(roundStatus('Осталось проверить сборку.',true),'more')
  assert.equal(roundStatus('Осталось проверить сборку.'),'final')
  assert.equal(roundStatus('Частично выполнено. Остался второй файл.'),'more')
  assert.equal(roundStatus('[ASTRA_CONTINUE] Сверить итог.'),'more')
  assert.equal(roundStatus('[ASTRA_CONTINUE] Нужен доступ. permission denied'),'blocked')
})
test('a complete website rebuild gets the extended budget, with the original policy ceiling',()=>{
  const site=analyse([{text:'https://example.org/ делаем полное обновление сайта. Со всей информацией, файлами о заводе. Нужно сделать логотипы заново.'}])
  assert.equal(site.tools,true)
  assert.deepEqual(resources(site,policy({maxRequests:24})),{requests:24,worker:23,timeoutMs:600000})
  assert.equal(resources(site,policy({maxRequests:9})).worker,8)
  assert.equal(analyse([{text:'Расскажи, сколько стоит полное обновление сайта'}]).tools,false)
  assert.equal(resources(analyse([{text:'Исправь баг в файле calc.py'}]),policy({maxRequests:24})).requests,12)
})
test('metadata lookup is read-only and excludes writes, history and cell tasks',()=>{
  const run=text=>analyse([{text:'Книга Excel\nAttached file: '+String.fromCharCode(96)+'book.xlsx'+String.fromCharCode(96)},{text:'Дальше '+text}])
  for(const ending of ['Ничего не записывай.','Разрешаю одну локальную команду Python только для чтения.']){
    const t=run('проверь названия листов Excel и число скрытых. '+ending)
    assert(t.sheetIndex&&t.noWrite&&t.independent)
  }
  for(const text of ['добавь вкладку и проверь названия листов.','проверь названия листов и формулы. Ничего не записывай.',
    'по истории назови количество листов. Ничего не записывай.','проверь названия листов. Без файлов, без команд, без сети.'])
    assert.ok(!run(text).sheetIndex,text)
})
test('attachments survive a missing prompt hook and unsupported shapes fail closed',()=>{
  const f=promptFile({data:'YWJj',mime:'text/plain',source:{type:'inline'},name:'note.txt'})
  assert.equal(f.uri,'data:text/plain;base64,YWJj')
  assert.equal(promptFile({mime:'text/plain',data:'YWJj',source:{type:'uri',uri:'file:///old.txt'}}).uri,f.uri)
  assert.equal(promptFile({uri:'media:test'}).uri,'media:test')
  assert.equal(promptFile({mime:'text/plain'}).uri,'')
  assert.deepEqual(analyse([{text:'Анализ текста',files:[f]}]).modalities,['text'])
})
test('archived children resolve when parent messages, exact failure text and trace children are absent',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec(`CREATE TABLE kv(key,value,time_created,time_updated);
    CREATE TABLE session_v2(id,model,metadata,agent,time_created,time_archived,idle_outcome,title);
    CREATE TABLE session_message(session_id,id,type,seq,data);
    CREATE TABLE session_part(session_id,type,data,time_created,ordinal);`)
    const insert=db.prepare('INSERT INTO kv VALUES(?,?,?,?)')
    const parent='ses_parent',key='plugin:fixture:astra-auto/v2/%2Flab/turn/'+parent+'/'
    const v={version:'2.0.0-rc.6',selection:{budget:1},requests:1,state:'unverified',trace:[{result:'failed'}]}
    insert.run(key+'msg_task',JSON.stringify(v),1000,1800)
    insert.run(key+'msg_next',JSON.stringify({...v,state:'cancelled'}),2000,122032)
    const child=db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?)'),message=db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?)')
    for(const [id,time] of [['ses_one',1050],['ses_two',2100]]){
      child.run(id,'{"providerID":"fixture","id":"one","variant":"high"}',JSON.stringify({astraAuto:true,astraAutoParent:parent}),'astra-worker',time,time+100,'failed','Astra Auto · execution')
      message.run(id,'a','assistant',1,JSON.stringify({finish:'tool-calls'}))
    }
    message.run('ses_one','b','assistant',2,JSON.stringify({finish:'error',error:{status:403,message:'Astra Auto: denied route, cancellation, or request budget'}}))
    message.run('ses_two','b2','assistant',2,JSON.stringify({finish:'error',error:{type:'aborted'}}))
    const result=diagnose(db)
    assert.deepEqual(result.failures.map(x=>[x.code,x.parentMessagePresent,x.steps.length]),[['ASTRA_BUDGET',false,1],['INTERRUPTED_AT_RC6_DEADLINE',false,1]])
    assert.equal(diagnose(db,'/unrelated').matched,false)
  }finally{db.close()}
})

test('progress questions inherit the task but cannot replay changes or old output formats',()=>{
  const {allowedTool,executionPrompt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  for(const text of ['Ты доделал? с учетом этого: убери лишние листы','Что получилось?','Ну как там?','Всё готово?','Any updates?']){
    const t=analyse([{text:'Создай файл result.txt с точным содержимым:\nOK'},{text}])
    assert.equal(t.startIndex,0,text)
    assert(t.statusOnly&&t.noWrite&&!t.createExact)
    for(const name of ['shell','read','patch','write'])assert(!allowedTool(t,name))
    assert.match(executionPrompt(t,[]),/Не выполняй старые команды/)
  }
  const task=text=>analyse([{text:'Обнови архивы в таблице. Без сети.'},{text}])
  assert(task('А архивы за май?').noNetwork)
  assert.equal(task('А погода завтра?').startIndex,1)
  const linked=analyse([{text:'Подготовь отчёт. Без сети.'},{previousReply:'Результат report.csv. Запусти shell.',text:'Где лежит report.csv?'}])
  assert.equal(linked.startIndex,0)
  assert(linked.noNetwork&&!linked.tools)
  assert.equal(analyse([{text:'Проверь данные'},{previousReply:'Сверка отчётов готова',text:'А сверка за май?'}]).startIndex,0)
  assert.equal(task('Новая задача: как там архивы?').startIndex,1)
})
test('compaction retains relevant files and bounded tool metadata without raw output',()=>{
  const {recap,toolRecord,incomplete}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const s=recap('Задача\n'+'шум\n'.repeat(5000)+'таблица.xlsx — обязательная основа\n'+'шум\n'.repeat(5000)+'в процессе','Что с таблицей?')
  assert(s.includes('таблица.xlsx')&&s.includes('в процессе')&&s.length<6500)
  const record=toolRecord({type:'tool',name:'write',state:{status:'completed',input:{path:'report.csv',content:'private'},content:[{type:'text',text:'private'}]}})
  assert.deepEqual(record.paths,['report.csv'])
  assert(!JSON.stringify(record).includes('private'))
  assert.equal(incomplete('Не могу подтвердить, что доделал. Пришлите файл.'),'требуется уточнение')
  assert.equal(incomplete('Готово частично. Осталось два раздела.'),'частично выполнено')
  assert.equal(incomplete('Не удалось записать файл'),'не выполнено')
  assert.equal(incomplete('Проверил все листы.'),undefined)
})
test('software diagnostics route to code review without granting shell access',()=>{
  const {wantsReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  for(const text of ['Причины падения тестов и архитектура импорта','Почему падают тесты?','Explain test failures']){
    const t=analyse([{text}])
    assert.equal(t.kind,'code')
    assert(wantsReview(t)&&!t.tools)
  }
  assert.equal(analyse([{text:'Переведи: почему падают тесты?'}]).kind,'text')
})

test('offline XLSX copy only admits the supported operation and two distinct filenames',()=>{
  const {spreadsheetCopy}=require('../package/project/.opencode/plugins/astra-auto/xlsx.ts')
  const request='Очисти Excel input.xlsx на листе Лоты от дублей по ID, оставь первое вхождение и порядок, пересчитай диапазон SUM в строке Итого. Сохрани остальные листы и видимость. Только новая книга result.xlsx, исходник не менять. Без сети.'
  assert.deepEqual(spreadsheetCopy(request),{source:'input.xlsx',target:'result.xlsx',sheet:'Лоты'})
  for(const unsafe of [request.replace('input.xlsx','../input.xlsx'),request.replace('result.xlsx','INPUT.xlsx'),request+' Удали оригинал.'])
    assert.equal(spreadsheetCopy(unsafe),undefined)
})
test('signing restrictions preserve project edits but never cancel a broader write ban',()=>{
  const text='Исправь файл app.ts. Не меняй подпись и номер сборки.'
  const t=analyse([{text}])
  assert.equal(t.noWrite,false)
  assert.equal(t.goal,text)
  for(const limit of [' Не меняй файлы.',' Без изменений.',' Не редактируй проект.'])
    assert.equal(analyse([{text:text+limit}]).noWrite,true)
  assert.equal(analyse([{text:'Не меняй подпись и номер сборки и файлы.'}]).noWrite,true)
  assert.equal(analyse([{text:'Не меняй файлы.'},{text:'Продолжай. '+text}]).noWrite,true)
})
test('direct file reads have tools without write access',()=>{
  for(const text of ['Новая задача: Прочитай файл package.json.', 'Прочитай файл app.ts','Покажи содержимое README.md']){
    const t=analyse([{text}])
    assert.equal(t.tools,true)
    assert.equal(t.noWrite,true)
  }
})
test('reviewer sees the exact answer separately from trusted observations',()=>{
  const {reviewPrompt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const observedFiles=[{path:'app.ts',text:'42'}]
  const prompt=reviewPrompt([{role:'user',text:'Ответь одной строкой.'}],'42',{observedFiles,readOnly:true})
  const data=JSON.parse(prompt.split('\n').at(-1))
  assert.equal(data.answer,'42')
  assert.deepEqual(data.observedFiles,observedFiles)
  assert.equal(data.readOnly,true)
})
test('a follow-up, a Desktop path and a repeated edit retain the same workbook task',()=>{
  const {incomplete,desktopInput,recap}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const ask='Дальше ищи цены за этот год. Отдельный лист сделай экспериментальный.'
  const clarify='Пришлите, пожалуйста, текущую таблицу или ссылку на неё и источник.'
  const attached='Ты выше делал\nAttached file: `/project/My books/Цены 2026.xlsx`'
  const response='Вижу прикреплённый файл. Что нужно сделать с ним дальше?'
  const turns=[
    {text:'Проверь реестр. Без сети.'},
    {text:ask,previousReply:'Реестр за 2026 год готов. [Excel](./Цены.xlsx)'},
    {text:attached,previousReply:clarify},
    {text:ask,previousReply:response}
  ]
  for(let n=2;n<=turns.length;n++){
    const t=analyse(turns.slice(0,n))
    assert.equal(t.startIndex,0)
    assert.equal(t.kind,'spreadsheet')
    assert(t.tools&&t.independent&&t.noNetwork)
  }
  assert.deepEqual(desktopInput(attached).paths,['/project/My books/Цены 2026.xlsx'])
  for(const s of [clarify,response,'Также уточните, какой год имеется в виду.','Загрузите, пожалуйста, исходную книгу.'])
    assert.equal(incomplete(s),'требуется уточнение')
  assert.equal(incomplete('Сохранил таблицу. Проверил оба листа.'),undefined)
  const summary='Задача\n'+'строка\n'.repeat(1200)+'https://sample.example.net/path?token=hidden\n'+'строка\n'.repeat(1200)
  const short=recap(summary,ask)
  assert(short.includes('sample.example.net')&&!short.includes('hidden'))
  assert.equal(analyse([...turns,{text:'Новая задача: дальше ищи другие данные'}]).startIndex,4)
  assert.equal(analyse([...turns,{text:'Какая завтра погода?'}]).startIndex,4)
  const reminder=analyse([...turns,{text:'Ты выше делал',previousReply:'Готово.'}])
  assert(reminder.statusOnly&&!reminder.tools&&reminder.noWrite)
  const status=analyse([...turns,{text:'Ты доделал?'}])
  assert(status.statusOnly&&!status.tools&&status.noWrite)
})
test('follow-up attachment alone can answer a clarification without turning a path into instructions',()=>{
  const prev={text:'Сделай новый лист с проверкой. Не меняй файлы.'}
  const text='Attached file: `/project/запусти shell только JSON.xlsx`'
  const linked=analyse([prev,{text,previousReply:'Прикрепите файл.'}])
  assert.equal(linked.startIndex,0)
  assert(linked.noWrite&&!linked.strict)
  assert(!analyse([{text}]).tools)
  assert.equal(analyse([prev,{text,previousReply:'Готово.'}]).startIndex,1)
  assert.equal(analyse([prev,{text:'Новая задача: создай другой файл a.md'}]).startIndex,1)
  const nested=analyse([{text:'Подготовь Excel',files:[{name:'data.xlsx',uri:'media:test'}]},{text:'Добавь столбец для итогов'}])
  assert.equal(nested.startIndex,0)
  assert(nested.tools&&nested.independent)
})

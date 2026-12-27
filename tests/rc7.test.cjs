const test=require('node:test'),assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {diagnose}=require('../tools/astra-diagnose.cjs')
const {policy,resources,promptFile,analyse}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('adaptive resources respect the explicit ceiling and reserve the last call for independent review',()=>{
  const text=analyse([{text:'Hello'}]),hard=analyse([{text:'Исправь баг в файле. Полный анализ и несколько шагов.'}])
  assert.deepEqual(resources(text,policy({maxRequests:24})),{requests:8,worker:8,timeoutMs:120000})
  assert.deepEqual(resources(hard,policy({maxRequests:24})),{requests:24,worker:23,timeoutMs:600000})
  assert.deepEqual(resources(hard,policy({maxRequests:3,maxChildSeconds:1})),{requests:3,worker:2,timeoutMs:1000})
  assert.throws(()=>policy({maxRequests:25}))
  assert.throws(()=>policy({maxChildSeconds:601}))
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

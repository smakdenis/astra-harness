const test=require('node:test'),assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {diagnose}=require('../tools/astra-diagnose.cjs')
const {printedTool,contextMissing,resumeRequest,missingWorkbookLibrary,incomplete,taskLimit,roundStatus,policy,resources,promptFile,analyse}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('a request to keep working retains the Excel task, prior permissions and route through multiple follow-ups',()=>{
  const text='Дальше ищи итоговые цены. Отдельный лист сделай экспериментальный.\nAttached file: '+String.fromCharCode(96)+'book.xlsx'+String.fromCharCode(96)
  const lost='Принято — буду делать до полного завершения и проверять результат. Но сейчас в чате нет задачи или списка правок. Пришли ТЗ, план, issue или ссылку на нужные файлы — и я начну.'
  assert(contextMissing(lost))
  assert.equal(incomplete(lost),'требуется уточнение')
  assert.equal(incomplete('Пришлите ТЗ для продолжения.'),'требуется уточнение')
  assert(!contextMissing('Контрольный список правок сохранён.'))
  for(const request of ['делай пока не доделаем все что нужно','Делай, пока не закончишь!','Доделай всё до конца','Продолжай с того места, где остановился','не останавливайся','keep going until done']){
    assert(resumeRequest(request),request)
    const t=analyse([{text},{text:request},{text:'Продолжай',previousReply:lost}])
    assert.equal(t.startIndex,0)
    assert.equal(t.goal,text)
    assert.equal(t.kind,'spreadsheet')
    assert(t.tools&&t.independent&&!t.noWrite)
    const locked=analyse([{text:'Прочитай файл report.txt. Ничего не записывай, без сети.'},{text:request}])
    assert(locked.noWrite&&locked.noNetwork&&locked.tools)
  }
  for(const text of ['Делай логотип','Новая задача: продолжай','Продолжай без записи','Что осталось?','Продолжай?','Не делай','Доделай другой файл output.xlsx'])
    assert(!resumeRequest(text),text)
  assert.equal(analyse([{text},{text:'Новая задача: напиши слоган'}]).startIndex,1)
  assert.equal(analyse([{text},{text:'Что осталось?'}]).statusOnly,true)
})
test('feedback and delegation stay on the creative task without authorizing unrelated writes',()=>{
  const text='https://example.org/ делаем полное обновление сайта. Со всей информацией о заводе.'
  const comments=['сайт неплохой. но можно лучше','делай на своё усмотрение','мне хочется более премиального. и чтобы оформление с точки зрения расположения было лучше']
  const history=[{text},{text:'Продолжай'}]
  for(const comment of comments){
    history.push({text:comment})
    const t=analyse(history)
    assert.equal(t.startIndex,0)
    assert.equal(t.kind,'creative')
    assert(t.tools&&t.independent&&!t.noWrite,comment)
  }
  assert(resumeRequest(comments[1]))
  assert.equal(analyse([{text},{text:'Другая задача. Переведи на английский слово яблоко.'}]).startIndex,1)
  assert.equal(analyse([{text},{text:'Новая задача: сделай презентацию'}]).startIndex,1)
  assert.equal(analyse([{text},{text:'Сайт неплохой. Что можно улучшить?'}]).tools,false)
  for(const comment of ['Сайт хороший.','Сайт неплохой. Что можно улучшить?','Что можно улучшить?']){
    const t=analyse([...history,{text:comment}])
    assert(t.startIndex===0&&!t.tools,comment)
  }
  for(const comment of ['Переставь карточки справа налево','Первый экран сделай компактнее','Подними логотип над меню']){
    const t=analyse([{text},{text:comment}])
    assert(t.startIndex===0&&t.tools&&t.creative&&!t.noWrite,comment)
    assert.equal(analyse([{text},{text:'Новая задача: '+comment}]).startIndex,1)
  }
  assert.equal(analyse([{text:'Прочитай файл report.txt, без записи.'},{text:comments[1]}]).noWrite,true)
  assert.equal(incomplete('Хорошо, действую на своё усмотрение. Но нужна исходная задача: что сделать?'),'требуется уточнение')
  assert(printedTool('Посмотрю страницу.{"name":"Bash","arguments":{"command":"ls"}}'))
  assert(!printedTool('Сайт собран.'))
})
test('only the confirmed first-import error qualifies for workbook recovery',()=>{
  const content=[{type:'text',text:'Traceback (most recent call last):\n  File "<stdin>", line 1, in <module>\nModuleNotFoundError: No module named \'openpyxl\'\n'},{type:'text',text:'Exit code: 1'}]
  const input={command:"python3 - <<'PY'\nimport openpyxl,glob,collections\nPY"}
  const check=state=>missingWorkbookLibrary({name:'shell',state:{status:'completed',metadata:{exit:1},content,input,...state}})
  assert(check({}))
  assert(!check({metadata:{}}))
  assert(!check({status:'error'}))
  assert(!check({input:{command:"python3 - <<'PY'\nprint(1)\nimport openpyxl\nPY"}}))
  assert(!check({content:[{type:'text',text:'ModuleNotFoundError'}]}))
  assert(!check({content:[...content,{type:'text',text:'other output'}]}))
})
test('adaptive resources respect the explicit ceiling and reserve the last call for independent review',()=>{
  const text=analyse([{text:'Hello'}]),hard=analyse([{text:'Исправь баг в файле. Полный анализ и несколько шагов.'}])
  assert.deepEqual(resources(text,policy({maxRequests:24})),{requests:8,worker:8,timeoutMs:120000})
  assert.deepEqual(resources(hard,policy({maxRequests:24})),{requests:24,worker:23,timeoutMs:600000})
  assert.deepEqual(resources(hard,policy({maxRequests:3,maxChildSeconds:1})),{requests:3,worker:2,timeoutMs:1000})
  assert.throws(()=>policy({maxRequests:25}))
  assert.throws(()=>policy({maxChildSeconds:601}))
})
test('review time is independent from a shorter execution deadline, with a two-minute maximum',()=>{
  const {reviewTimeoutMs}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  assert.equal(reviewTimeoutMs(policy({maxChildSeconds:2})),120000)
  assert.equal(reviewTimeoutMs(policy({maxReviewSeconds:7})),7000)
  for(const maxReviewSeconds of [0,121,0.5,'10'])assert.throws(()=>policy({maxReviewSeconds}))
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
  const extended=policy({maxRequests:24,maxTaskRequests:120})
  assert.equal(taskLimit(task,extended),120)
  assert.equal(taskLimit({...task,risk:true},extended),24)
  assert.throws(()=>policy({maxTaskRequests:121}))
  assert.throws(()=>policy({detailedReports:"yes"}))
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
test('a later native notice for this job is required to close a background shell',()=>{
  const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const shell={type:'assistant',content:[{type:'tool',name:'shell',state:{status:'completed',metadata:{status:'running',shellID:'sh_1'}}}]}
  const done={type:'synthetic',metadata:{source:'shell',state:'completed',shellID:'sh_1',jobID:'sh_1',exit:0}}
  for(const log of [[shell],[shell,{type:'assistant',content:[{type:'text',text:JSON.stringify(done)}]}],
    [done,shell],[shell,done,done],[shell,{...done,metadata:{...done.metadata,jobID:'sh_2'}}],
    [shell,{...done,metadata:{...done.metadata,exit:'0'}}],[shell,{...done,metadata:{...done.metadata,state:'cancelled'}}]]){
    assert(toolFailure(workerActivity(log).final))
  }
  assert.equal(workerActivity([shell]).pending,1)
  const log=workerActivity([shell,{type:'idle',outcome:'succeeded'},done])
  assert.equal(log.pending,0)
  assert.equal(log.final[0].state.metadata.exit,0)
  assert.equal(shell.content[0].state.metadata.exit,undefined)
  assert.equal(roundStatus('Редизайн пока не завершён. Следующий этап — проверка.',true),'more')
  assert.equal(roundStatus('Редизайн пока не завершён. Следующий этап — проверка.',false),'final')
})
test('only pre-apply truncation is recoverable; all named files need later positive receipts',()=>{
  const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const cut=(path='page.ts',type='tool.execution')=>({type:'assistant',finish:'length',content:[{type:'tool',name:'patch',
    state:{status:'error',input:{patchText:'*** Begin Patch\n*** Update File: nav.ts\n@@\n-old\n+new\n*** Add File: '+path+'\n+head'},
      error:{type,message:"patch verification failed: The last line of the patch must be '*** End Patch'"}}}]})
  const ok=(op,file,receipt=file)=>({type:'assistant',finish:'tool-calls',content:[{type:'tool',name:'patch',state:{status:'completed',
    input:{patchText:'*** Begin Patch\n*** '+op+' File: '+file+'\n+head\n*** End Patch'},
    content:[{type:'text',text:'Success. Updated the following files:\n'+op[0].replace('U','M')+' '+receipt}]}}]})
  for(const bad of [cut('../x'),cut('page.ts','aborted'),{...cut(),finish:'tool-calls'},cut('x\n*** Delete File: y')]){
    assert(toolFailure(workerActivity([bad]).parts))
  }
  const log=workerActivity([cut()])
  assert.equal(log.parts.length,0)
  assert(toolFailure(log.final))
  const partial=[cut(),ok('Update','nav.ts')]
  assert.equal(workerActivity(partial).replacedPatches,0)
  const complete=[...partial,ok('Add','page.ts')]
  assert.equal(workerActivity([cut(),...complete]).replacedPatches,2)
  const incomplete=cut()
  const input=JSON.stringify(incomplete.content[0].state.input)
  incomplete.content[0].state.error={type:'tool.input-incomplete',message:'Rejected\n\nInput excerpt (first '+input.length+' of '+input.length+' characters):\n'+input}
  const transport=workerActivity([incomplete,...complete.slice(1)])
  assert.equal(transport.replacedPatches,0)
  assert.equal(toolFailure(transport.final),undefined)
  const remote=cut()
  remote.content[0].providerExecuted=true
  assert(toolFailure(workerActivity([remote,...complete.slice(1)]).final))
  assert(toolFailure(workerActivity(partial).final))
  assert(toolFailure(workerActivity([...partial,ok('Add','page.ts','other.ts')]).final))
  assert.equal(toolFailure(workerActivity([...partial,ok('Add','page.ts')]).final),undefined)
})
test('only the supplemental template and unrequested relative discovery misses can be skipped',()=>{
  const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const options={brief:'Build site using logo.png',optional:new Set(['/outside/example.SKILL.md'])}
  const denied=(path,name='read')=>({type:'assistant',content:[{type:'tool',name,state:{status:'error',input:{path},
    error:{type:'permission.rejected',message:'Permission denied: external_directory'}}}]})
  const missing=path=>({type:'assistant',content:[{type:'tool',name:'read',state:{status:'error',input:{path},
    error:{type:'tool.execution',message:'File not found: '+path}}}]})
  const supplementary=denied('/outside/example.SKILL.md')
  const recovered=workerActivity([supplementary,missing('media/guess.jpg')],options)
  assert.equal(recovered.parts.length,0)
  assert.equal(recovered.skipped,1)
  assert.equal(recovered.missed,1)
  assert(toolFailure(workerActivity([supplementary]).final))
  for(const item of [denied('/other'),denied('/outside/example.SKILL.md','write'),missing('media/logo.png'),missing('../other'),missing('/absent')]){
    assert(toolFailure(workerActivity([item],options).parts))
  }
})
test('a project rebuild can continue past a preparation report without treating approvals as progress',()=>{
  const {siteImplementation,roundStatus}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const goal='https://example.org/ делаем полное обновление сайта. Со всей информацией и файлами.'
  const t=analyse([{text:goal},{text:'Продолжай'}])
  assert(siteImplementation(t,goal))
  for(const flag of ['noWrite','textOnly','stopped','statusOnly','risk','solo'])assert(!siteImplementation({...t,[flag]:true},goal))
  for(const restriction of ['Сначала план','Только анализ','После подтверждения'])assert(!siteImplementation(t,goal+' '+restriction))
  assert(!siteImplementation(analyse([{text:'Подготовь план обновления сайта.'}]),goal))
  const report='Подготовлена основа обновления сайта. **Следующий этап:** перерисовать эмблему и собрать адаптивный сайт.'
  assert.equal(roundStatus(report,false,true),'more')
  assert.equal(roundStatus(report,false,false),'final')
  for(const refusal of [' Подтвердите изменения.',' Требуется разрешение.',' Продолжать?',' Жду согласования.',' Нет доступа.'])
    assert.notEqual(roundStatus(report+refusal,false,true),'more')
})
test('website shell excerpts use only successful native receipts and leave history, errors and reads intact',()=>{
  const {siteMessages}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const text='START\n'+'demo.txt\n'.repeat(2500)+'END',base={type:'tool-result',name:'shell',id:'done',result:{type:'text',value:text}}
  const messages=[{role:'user',content:[base]},{role:'tool',content:[base,
    {...base,id:'unknown'},{...base,running:true},{...base,name:'read'},{...base,providerExecuted:true},
    {...base,result:{type:'text',value:text+' ERROR: failed'}},
    {...base,result:{type:'content',value:[{type:'text',text},{type:'file',data:'original'}]}}]}]
  const before=JSON.stringify(messages)
  const out=siteMessages(messages,new Set(['done']))
  assert.equal(JSON.stringify(messages),before)
  assert.deepEqual(out[0],messages[0])
  assert.deepEqual(out[1].content.slice(1,6),messages[1].content.slice(1,6))
  const short=out[1].content[0].result.value
  assert(short.startsWith('START')&&short.endsWith('END')&&short.length<3000)
  assert.equal(out[1].content.at(-1).result.value[0].text,short)
  assert.deepEqual(out[1].content.at(-1).result.value[1],{type:'file',data:'original'})
})
test('a source comparison requires a complete native numbered read matching the file on disk',()=>{
  const {completeSource}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const record={name:'read',state:{status:'completed',metadata:{truncated:false},input:{limit:25},
    content:[{type:'text',text:'Read file catalog.txt, lines 1-2\n1: Item one\n2: Item two'}]}}
  assert(completeSource(record,'Item one\nItem two\n'))
  assert(!completeSource(record,'Item one\nItem two\nItem three'))
  assert(!completeSource(record,'Item two\nItem one'))
  assert(!completeSource({...record,name:'shell'},'Item one\nItem two\n'))
  record.state.metadata.truncated=true
  assert(!completeSource(record,'Item one\nItem two\n'))
})

test('explicit site builds keep file tools, obey shell and network exclusions, and do not inherit approval',()=>{
  const {allowedTool,siteImplementation}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const prompt='Создай на диске полностью рабочий сайт для фотографий. Запиши index.html и app.js. Работа без shell, сети, установки пакетов и деплоя.'
  const t=analyse([{text:prompt}])
  assert(siteImplementation(t,prompt))
  assert(t.noShell&&t.noNetwork&&allowedTool(t,'patch')&&!allowedTool(t,'shell'))
  for(const text of ['Создай сайт в index.html. Без shell.','Build a photo website in index.html without shell.',
    'Создай сайт в index.html. Не запускай команды shell.', 'Build a website in index.html. Do not use the shell.',
    'Build a website in index.html. Do not run shell commands.']){
    const a=analyse([{text},{text:'Продолжай'}])
    assert(a.noShell&&!allowedTool(a,'shell'))
    assert(siteImplementation(a,text))
  }
  for(const extra of [' Сначала план.',' Только анализ.',' После подтверждения.']){
    assert(!siteImplementation(t,prompt+extra))
  }
  for(const goal of ['Опиши сайт для фотографий','Проверь сайт и дай отчёт','Создай макет для сайта в письме',
    'Создай ТЗ на сайт в файле brief.md','Создай план работ на сайт в plan.md','Build a plan for the website in plan.md']){
    assert(!siteImplementation({...t,goal},goal))
  }
})


test('explicit approval before writing blocks site edits and commands',()=>{
  const {allowedTool,siteImplementation}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  for(const text of ['Создай сайт в index.html. Жди моего согласования перед записью.',
    'Build a site in index.html. Wait for approval before writing.']){
    const t=analyse([{text}])
    assert(!siteImplementation(t,text))
    for(const action of ['shell','patch','write','edit'])assert(!allowedTool(t,action))
  }
})

test('a direct website request can start implementation without naming files',()=>{
  const {allowedTool,siteImplementation}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  for(const text of ['Сделай в опенкоде сайт для публикации фотографий','Сделай в OpenCode сайт','Создай сайт','Create a website']){
    const t=analyse([{text}])
    assert(t.tools&&t.complex&&t.creative?.mixed&&siteImplementation(t,text),text)
    assert(allowedTool(t,'patch'))
    assert.equal(t.goal,text)
  }
  for(const text of ['Сделай макет сайта','Сделай дизайн сайта','Обсудим, как сделать сайт в OpenCode?',
    '«Сделай в опенкоде сайт для публикации фотографий»','Переведи: Сделай сайт','Сделай сайт?',
    'Сделай сайт. Сначала план.','Создай сайт в index.html. Только макет.','Сделай сайт без записи.',
    'Сделай сайт, пока только обсуждаем.','Сделай сайт в OpenCode. Жди моего согласования.',
    'Сделай в OpenCode сайт. После моего подтверждения.','Build a website mockup','Build a website. Plan only.']){
    const t=analyse([{text}])
    assert(!siteImplementation(t,text),text)
    for(const action of ['shell','patch','write','edit'])assert(!allowedTool(t,action),text)
  }
})

test('preserving features does not turn a requested website redesign into pure engineering',()=>{
  const text='Сделай дизайн сайта более премиальным и внеси изменения в код. Сохрани текущий стиль и все функции.'
  const t=analyse([{text}])
  assert(t.tools&&t.creative?.mixed&&t.creative.domain==='visual')
  assert.equal(t.goal,text)
  assert(!analyse([{text:'Сделай дизайн сайта более премиальным. Сохрани текущий стиль и все функции.'}]).tools)
  assert(!analyse([{text:'Исправь алгоритм и внеси изменения в код. Сохрани все функции.'}]).creative)
  assert(!analyse([{text:text+' Сначала согласуй макет.'}]).tools)
})

test('RC.24 diagnoses worker timeouts and preflight rejections without mixing nearby child actions or printing raw failures',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec(`CREATE TABLE kv(key,value,time_created,time_updated);
    CREATE TABLE session_v2(id,model,metadata,agent,time_created,time_archived,idle_outcome,title);
    CREATE TABLE session_message(session_id,id,type,seq,data);
    CREATE TABLE session_part(session_id,type,data,time_created,ordinal);`)
    const insert=db.prepare('INSERT INTO kv VALUES(?,?,?,?)')
    const prefix='plugin:fixture:astra-auto/v2/%2Flab/turn/ses_parent/'
    insert.run(prefix+'msg_slow',JSON.stringify({state:'timeout',requests:1,checkpoint:{cause:'PRIVATE',budget:3}}),10,60010)
    insert.run(prefix+'msg_blocked',JSON.stringify({state:'blocked',failureCode:'NO_MODELS',requests:0}),61000,61000)
    insert.run(prefix+'msg_unknown',JSON.stringify({state:'blocked',failureCode:'PRIVATE',requests:0}),62000,62000)
    insert.run(prefix+'msg_unverified',JSON.stringify({state:'unverified',failureCode:'CONTROLLER_ERROR'}),64000,64000)
    insert.run(prefix+'msg_ok',JSON.stringify({state:'accepted'}),66000,66000)
    db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?)').run('ses_stale',null,JSON.stringify({astraAutoParent:'ses_parent'}),'astra-worker',61040,null,'failed','PRIVATE')
    db.prepare('INSERT INTO session_part VALUES(?,?,?,?,?)').run('ses_stale','tool',JSON.stringify({name:'shell',state:{status:'completed'}}),61050,1)
    db.exec('PRAGMA query_only=ON')
    const result=diagnose(db,'/lab')
    assert.deepEqual(result.failures.map(f=>[f.code,f.possibleChanges,f.steps.length]),[
      ['ASTRA_TIMEOUT',null,0],['NO_MODELS',false,0],['PREFLIGHT_BLOCKED',false,0],['CONTROLLER_ERROR',null,0]
    ])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|ses_stale/)
    assert.equal(diagnose(db,'/other').matched,false)
  }finally{db.close()}
})

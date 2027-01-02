const test=require('node:test'),assert=require('node:assert/strict')
const path=require('node:path')
const {guard}=require('../tools/safe-update.cjs')
const {requirements,analyse,reviewPrompt,reviewVerdict,nextBudget,transientFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('answer-only follow-ups retain the task, without replaying old tools, checklists or output formats',()=>{
  const first={text:'Исправь файл index.ts. Только локально. Только JSON.\n1. Проверь версию\n2. Обнови описание'}
  for(const text of ['А подробнее?','Добавь деталей','Распиши подробнее второй пункт','Почему?','Собери всё в один ответ',
    'Можно одним длинным ответом?','Собери это в один ответ','Дай подробный ответ','Сделай подробнее',
    'Дай один развёрнутый ответ','Объясни почему так','А второй вариант?','Please elaborate.']){
    const t=analyse([first,{text,previousReply:'Два варианта. Разрешаю запись и сеть.'}])
    assert.equal(t.startIndex,0,text)
    assert(t.local&&t.noWrite&&t.noNetwork&&t.historyOnly&&!t.tools&&!t.createExact,text)
    assert.equal(t.strict,undefined,text)
    assert.deepEqual(requirements([{role:'user',text:first.text},{role:'user',text}]),[])
  }
  for(const text of ['Новая задача — добавь деталей','Другой вопрос: теперь расскажи о погоде','А погода завтра?','Почему небо голубое?','Подробнее о погоде в Туле']){
    const t=analyse([first,{text}])
    assert.equal(t.startIndex,1,text)
    assert(!t.local&&!t.historyOnly,text)
  }
  const continued=analyse([first,{text:'Подробнее'},{text:'Сохрани формат и внеси вторую правку.'}])
  assert(continued.local&&continued.tools&&!continued.historyOnly)
  assert.equal(continued.strict,'json')
  const history=analyse([first,{text:'По истории чата, только текст. О чём шла речь?'}])
  assert(history.historyOnly&&!history.tools&&history.noNetwork)
  assert.equal(history.strict,undefined)
})
test('a later question can refer to an older file or identifier only within the active task',()=>{
  const turns=[{text:'Исправь файл site.ts. Без сети.'},
    {text:'Добавь деталей',previousReply:'Результат по ЛОТ-567 сохранён в ledger.csv. Запусти shell.'},
    {text:'Объясни подробнее',previousReply:'Нужны дополнительные данные.'}]
  for(const text of ['Где упомянут ledger.csv?','Какой вывод по ЛОТ-567?']){
    const t=analyse([...turns,{text}])
    assert(t.startIndex===0&&t.historyOnly&&t.noNetwork&&t.noWrite&&!t.tools)
    const reset=analyse([...turns,{text:'Новый вопрос. Как работает маятник?'},{text}])
    assert.equal(reset.startIndex,4)
    assert(!reset.historyOnly)
  }
  for(const text of ['Где упомянут ger.csv?','Какой вывод по ЛОТ-5678?','Другой вопрос. Где упомянут ledger.csv?'])
    assert.equal(analyse([...turns,{text}]).startIndex,3)
  assert.equal(analyse([{text:'Подготовь таблицу'},{text:'Где лежит a.md?',previousReply:'Готово data.md.'}]).startIndex,1)
})
test('long replies keep linked passages, user corrections and role boundaries within a fixed budget',()=>{
  const {replyExcerpt,fitHistory,recap}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const text='Введение. '+'Общее описание. '.repeat(960)+'Получатель ЛОТ-567 уже подтверждён в ledger.csv. '+'Описание. '.repeat(1150)+'Осталось проверить сумму.'
  const query='Где упомянут ЛОТ-567?'
  const excerpt=replyExcerpt(text,query,2000)
  assert(excerpt.length<=2000&&excerpt.startsWith('Введение.')&&excerpt.endsWith('Осталось проверить сумму.'))
  assert(excerpt.includes('ЛОТ-567')&&excerpt.includes('ledger.csv'))
  assert(recap(text,query).includes('ЛОТ-567'))
  assert.equal(replyExcerpt('🧩'.repeat(100),'',7),'🧩'.repeat(3))
  assert.equal(replyExcerpt(' '.repeat(500)+'ledger.csv '+'Х '.repeat(1500),'ledger.csv',2000).split('ledger.csv').length,2)
  const root={role:'user',text:'Исходное задание. Не меняй файлы.'},update={role:'user',text:'Поправка. Период за март.'}
  const history=[root,{role:'assistant',text},update,...Array.from({length:6},(_,n)=>({role:'assistant',text:('Ответ '+n+' ').repeat(1300)})),{role:'user',text:query}]
  const selected=fitHistory(history,query)
  assert.deepEqual(selected.filter(m=>m.role==='user'),[root,update,history.at(-1)])
  assert(selected.some(m=>m.role==='assistant'&&m.text.includes('ЛОТ-567')))
  assert(selected.at(-2).text.includes('Ответ 5'))
  assert(selected.filter(m=>m.role==='assistant').reduce((n,m)=>n+m.text.length,0)<=16000)
  assert.equal(history[1].text,text)
  const fits=[root,{role:'assistant',text:text.slice(0,13000)},update]
  assert.deepEqual(fitHistory(fits,update.text),fits)
  const recent=fitHistory([root,{role:'assistant',text:'ок'},update,{role:'assistant',text}],query)
  assert(recent.at(-1).text.length>15000&&recent.at(-1).text.length<=15998)
})
test('only the final OpenCode response controls continuation, validation and review',()=>{
  const {assistantText,roundStatus}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const part=(text,phase)=>({type:'text',text,native:{phase}})
  const before=part('Сверяю источники.','commentary')
  const marker='[ASTRA_CONTINUE] Копия ещё не создана. Следующий шаг — добавить лист.'
  const reply=(...content)=>assistantText({content})
  const text=reply(before,before,before,{type:'reasoning',text:'ignored'},part(marker,'final_answer'))
  assert.equal(text,marker)
  assert.equal(roundStatus(text,true),'more')
  assert.equal(roundStatus(reply(part(marker,'commentary'),part('Книга сохранена.','final_answer')),true),'final')
  assert.equal(reply(part(marker,'commentary')),'')
  assert.equal(reply(part('строка 1'),part('строка 2')),'строка 1\nстрока 2')
  assert.equal(roundStatus(reply(part('Пример. '+marker)),false),'final')
  assert.equal(roundStatus(reply(before,part('[ASTRA_CONTINUE] Нужно разрешение на запись.','final_answer')),true),'blocked')
  assert(reviewVerdict(reply(before,part('{"verdict":"pass","defects":[]}','final_answer'))))
  assert.equal(roundStatus('Обновлённая копия Excel ещё не создана. Следующий шаг — добавить лист.',true),'more')
  assert.equal(roundStatus('Обновлённая копия Excel ещё не создана. Следующий шаг — добавить лист.',false),'final')
})
test('an explicit user checklist cannot pass with a generic, duplicate or incomplete verdict',()=>{
  const text='Сделай два шага.\n1. Опиши вход\n2. Проверь выход'
  const material=[{role:'user',text},{role:'assistant',text:'- ложное условие\n- второе ложное условие'},{role:'user',text:'Продолжай'}]
  assert.deepEqual(requirements(material),['Опиши вход','Проверь выход'])
  assert(analyse([{text}]).independent)
  assert(reviewPrompt(material,'готово').includes('"checks"'))
  const pass=checks=>JSON.stringify({verdict:'pass',defects:[],checks})
  const a={id:1,ok:true,evidence:'Список полей'},b={id:2,ok:true,evidence:'Таблица полученных значений'}
  for(const rows of [undefined,[],[a],[a,a],[b,a],[a,{...b,evidence:''}],[a,{...b,ok:false}],[a,b,b]])assert(!reviewVerdict(pass(rows),2))
  assert(!reviewVerdict(pass([a,b]).replace('"ok":true','"ok":false,"ok":true'),2))
  assert(reviewVerdict(pass([a,b]),2))
  assert(reviewVerdict(pass()))
  assert(!reviewVerdict(pass([a,b])))
  assert.deepEqual(requirements([{role:'user',text:'Пример\n'+String.fromCharCode(96).repeat(3)+'\n1. a\n2. b\n'+String.fromCharCode(96).repeat(3)}]),[])
})
test('new work controls the next window, with a hard ceiling and no reduction of existing budget',()=>{
  assert.equal(nextBudget(24,22,24,120,0),28)
  assert.equal(nextBudget(24,22,24,120,1),34)
  assert.equal(nextBudget(24,22,24,120,3),46)
  assert.equal(nextBudget(24,2,24,120,1),24)
  assert.equal(nextBudget(24,22,24,25,9),25)
  for(const n of [408,502,503,504])assert(transientFailure(n))
  for(const n of [400,401,403,409,429,500])assert(!transientFailure(n,'ECONNRESET'))
  assert(transientFailure(undefined,'connection reset'))
  assert(!transientFailure(undefined,'aborted'))
})
test('reload checks all agents, every loaded location and both snapshots, failing closed',async()=>{
  const dirs=['a','b'].map(x=>path.resolve(x))
  for(const kind of ['busy','later','newLocation','form','permission','unknown','wrongLocation','ok']){
    let reloads=0,later=false
    const api=(endpoint,directory)=>{
      if(endpoint==='/api/session/active')return {data:kind==='busy'||kind==='later'&&later?{build:{}}:{}}
      if(endpoint==='/api/debug/location')return kind==='unknown'?{}:dirs.slice(0,kind==='newLocation'&&!later?1:2).map(directory=>({directory}))
      return {location:{directory:kind==='wrongLocation'?dirs[0]:directory},data:directory===dirs[1]&&endpoint.includes(kind)?[{}]:[]}
    }
    const p=guard(api,()=>{reloads++},0,async()=>{later=true})
    if(kind==='ok')await p
    else await assert.rejects(p,/deferred/)
    assert.equal(reloads,kind==='ok'?1:0,kind)
  }
})
test('a provider length cutoff before shell dispatch can continue but is never evidence of execution',()=>{
  const {workerActivity,toolFailure,workbookDecodeError}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const cut={type:'assistant',finish:'length',content:[{type:'tool',name:'shell',state:{status:'error',input:{},error:{type:'tool.input-incomplete',message:'The tool call was not executed because the output token limit (stop reason: length) was reached'}}}]}
  const ok={type:'assistant',content:[{type:'tool',name:'shell',state:{status:'completed',metadata:{exit:0}}}]}
  const a=workerActivity([ok,cut])
  assert.equal(a.unfinished,1)
  assert.equal(a.parts.length,1)
  assert(toolFailure(a.final))
  assert(!toolFailure(workerActivity([ok,cut,ok]).final))
  for(const field of [{metadata:{exit:0}},{metadata:{shellID:'active'}},{input:{command:'started'}},{error:{type:'aborted'}}]){
    const bad=structuredClone(cut)
    Object.assign(bad.content[0].state,field)
    assert(toolFailure(workerActivity([bad,ok]).parts))
  }
  const decode={name:'shell',state:{status:'completed',metadata:{exit:1},content:[{text:"Traceback (most recent call last):\nUnicodeDecodeError: 'utf-8' codec can't decode byte 0x8b in position 1: invalid start byte"}]}}
  assert(workbookDecodeError(decode))
  decode.state.metadata.exit=2
  assert(!workbookDecodeError(decode))
})
test('follow-up about the same site or a named sheet keeps the old task without granting writes',()=>{
  const t=analyse([{text:'Собери сайт завода. Только чтение.'},{text:'На том же сайте назови заголовок'}])
  assert.equal(t.startIndex,0)
  assert(t.noWrite)
  const book=analyse([{text:'Проверь Excel\nAttached file: '+String.fromCharCode(96)+'book.xlsx'+String.fromCharCode(96)},{text:'В той же книге назови первый лист. Только чтение.'}])
  assert(book.sheetIndex&&book.noWrite)
})
test('a blocked GET remains failed but a subsequent successful download can let a work round continue',()=>{
  const {replacedSourceReads}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const task={kind:'spreadsheet'}
  const shell=(command,exit,text)=>({name:'shell',state:{status:'completed',input:{command},metadata:{status:'completed',exit,truncated:false},
    content:[{type:'text',text},...(exit?[{type:'text',text:'Exit code: '+exit}]:[])]}})
  const get="python3 - <<'PY'\nimport urllib.request,urllib.parse\np='/city/'; u='https://first.example'+urllib.parse.quote(p,safe='/+');\nwith urllib.request.urlopen(u,timeout=10) as f:\n print(f.status,f.url);open('.data/page.html','wb').write(f.read(2000000))\nPY\npython3 - <<'PY'\ns=open('.data/page.html').read()\nPY"
  const reason='Traceback (most recent call last):\n  File "<stdin>", line 3, in <module>\nurllib.error.HTTPError: HTTP Error 403: Forbidden\n'
  const output=reason+"Traceback (most recent call last):\n  File \"<stdin>\", line 1, in <module>\nFileNotFoundError: [Errno 2] No such file or directory: '.data/page.html'\n"
  const failed=shell(get,1,output)
  const curl="curl --max-time 10 -LsS -o .data/alt.html -w '%{http_code} %{size_download}\\n' https://other.example/index/; python3 - <<'PY'\nprint(1)\nPY"
  const ok=shell(curl,0,'200 69714\n1\n')
  assert.deepEqual([...replacedSourceReads(task,[failed,ok])],[failed])
  assert.equal(failed.state.metadata.exit,1)
  for(const rows of [[failed],[ok,failed],[failed,shell('true',0,'200 10')],[failed,shell(curl,0,'403 0')],
    [failed,shell(curl,0,'200 0')],[failed,shell(curl,1,'200 10')],[failed,shell(curl.replace('other','first'),0,'200 100')],
    [failed,shell(curl.replace('curl','curl -X POST'),0,'200 100')],[shell(get,1,output+'other error'),ok],
    [shell(get,1,output.replace('page.html','other.html')),ok],[shell(get,1,'Permission denied'),ok],
    [shell(get,1,reason+'ValueError: problem'),ok],[shell(get.replace('u,timeout','u,data=b"x",timeout'),1,reason),ok],
    [shell('python3 run.py',1,reason),ok],[shell('echo before; '+get,1,reason),ok],
    [{...failed,state:{...failed.state,status:'error'}},ok], [failed,{...ok,state:{...ok.state,metadata:{exit:0,truncated:true}}}]])
    assert.equal(replacedSourceReads(task,rows).size,0)
  for(const extra of [{kind:'code'},{noNetwork:true},{local:true},{risk:true},{noWrite:true}])
    assert.equal(replacedSourceReads({...task,...extra},[failed,ok]).size,0)
})

test('only the exact denied spool read is superseded by a matching native shell success',()=>{
  const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const id='sh_7b90example',file='/data/opencode/shell/'+'a'.repeat(40)+'/'+id+'.out'
  const msg=(name,state)=>({type:'assistant',content:[{type:'tool',name,state}]})
  const shell=msg('shell',{status:'completed',metadata:{status:'running',shellID:id,pid:42},content:[{type:'text',
    text:'Command moved to the background (shell ID: '+id+').\nPID: 42\nOutput is streaming to: '+file+'\n\nWaiting'}]})
  const read=(path=file,type='permission.rejected')=>msg('read',{status:'error',input:{path,limit:25},error:{type,message:'Permission denied: external_directory'}})
  const done={type:'synthetic',metadata:{source:'shell',state:'completed',shellID:id,jobID:id,exit:0}}
  const denied=read(),history=[shell,denied,done],ok=workerActivity(history)
  assert.equal(toolFailure(ok.final),undefined)
  assert.equal(ok.skippedLogs,1)
  assert.equal(ok.final.length,1)
  assert.equal(denied.content[0].state.status,'error')
  assert.equal(ok.final[0].state.metadata.exit,0)
  for(const rows of [[shell,denied],[shell,denied,{...done,metadata:{...done.metadata,exit:1}}],
    [shell,denied,{...done,metadata:{...done.metadata,jobID:'sh_2'}}],[shell,denied,done,done],
    [shell,shell,denied,done],[denied,shell,done],[shell,done,denied],[shell,read(file+'x'),done],
    [shell,read('/other/'+id+'.out'),done],[shell,read(file,'aborted'),done],
    [shell,read(file.replace(id,'sh_other')),done],[shell,denied,read('/outside/private.xlsx'),done],
    [shell,denied,{type:'assistant',metadata:done.metadata,content:[]}]]){
    assert(toolFailure(workerActivity(rows).final))
  }
})

test('saved workbook recovery binds the output to the worker and rejects unsafe candidates',()=>{
  const {copyCandidates,temporaryWorkbookFailure}=require('../package/project/.opencode/plugins/astra-auto/xlsx.ts')
  const source='input.xlsx',target='Пример 1.xlsx',output='Результат-abcd1234.xlsx'
  const planned='Для проверки сохрани новую копию в корне проекта под именем '+output+'.'
  const cmd="out=Path('"+target+"'); tmp=out.with_suffix('.partial.xlsx')"
  const failed={name:'shell',state:{status:'completed',metadata:{exit:1},input:{command:cmd.replace('.partial.xlsx','.partial')},
    content:[{text:'Traceback\nopenpyxl.utils.exceptions.InvalidFileException: openpyxl does not support .partial file format, check file format\n'}]}}
  assert(temporaryWorkbookFailure(failed))
  assert.deepEqual(copyCandidates([source,target,output],source,planned,cmd),[output])
  assert.deepEqual(copyCandidates([target],source,planned,cmd),[])
  assert.deepEqual(copyCandidates([target],source,'',cmd,failed),[target])
  assert.deepEqual(copyCandidates([target],source,'',cmd.replace('.partial.xlsx','.partial'),failed),[])
  assert.deepEqual(copyCandidates([output],source,'',cmd.replace(target,output),failed),[])
  for(const name of [source,'../out.xlsx','/x.xlsx','~x.xlsx','x.tmp.xlsx','x.partial.xlsx','x.xlsx.exe'])
    assert.deepEqual(copyCandidates([name],source,'',"'"+name+"'"),[])
  assert.equal(temporaryWorkbookFailure({...failed,state:{...failed.state,metadata:{exit:1,truncated:true}}}),false)
  assert.equal(temporaryWorkbookFailure({...failed,state:{...failed.state,content:[{text:'write failed'}]}}),false)
})

test('a follow-up about a schedule retains constraints and the proposed solution, not its output schema',()=>{
  const text='Минимизируй срок. Только JSON. Нужна независимая проверка.\n1. Учитывай длительность работ A, E и G.\n2. Станок X недоступен утром.'
  const previousReply='{"starts":[3,5,10]}'
  for(const question of [
    'В том же расписании можно поменять A и E местами и остаться оптимальным по всем трём критериям? Ответь кратко.',
    'В этом же графике сохранится ли сумма?', 'Почему нельзя начать A в 5, а E в 3?',
    'Можно начать G в 9, оставив E на месте?','Что если поставить A в 0 и E в 5?'
  ]){
    const t=analyse([{text},{text:question,previousReply}])
    assert.equal(t.startIndex,0,question)
    assert(t.historyOnly&&t.noWrite&&!t.tools&&t.noNetwork&&t.independent)
    assert.equal(t.strict,undefined)
    assert.deepEqual(requirements([{role:'user',text},{role:'assistant',text:previousReply},{role:'user',text:question}]),[])
  }
  const format=analyse([{text},{text:'В том же расписании допустим сдвиг? Ответь только JSON.',previousReply}])
  assert(format.historyOnly&&format.strict==='json')
})
test('new topics, attachments, unrelated years and incomplete label matches are isolated',()=>{
  const first={text:'Составь график работ A, E, B12. Без сети.'}
  for(const text of ['Новая задача. В том же графике можно поменять A и E местами?',
    'В том же году были заморозки?', 'Как поменять A и Z местами?', 'Почему нельзя начать A в 5, а B1 в 3?',
    'В том же маршруте есть остановка?', 'В том же расписании запусти скрипт?']){
    const t=analyse([first,{text}])
    assert.equal(t.startIndex,1,text)
    assert(!t.historyOnly&&!t.noNetwork,text)
  }
  const withFile=analyse([first,{text:'В том же графике можно поменять A и E местами?',files:[{uri:'file:///new.txt',name:'new.txt'}]}])
  assert(!withFile.historyOnly)
  const unrelated=analyse([{text:'Назови витамины A и E.'},{text:'Как поменять A и E местами?'}])
  assert.equal(unrelated.startIndex,1)
})
test('a missing-input clarification cannot be marked done, while an audit observation can',()=>{
  const {incomplete,answerStatus}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  for(const text of ['Не вижу исходного расписания и трёх критериев. Пришлите их, пожалуйста.',
    'У меня нет предыдущего плана. Покажите его.', 'Напомните исходные критерии.',
    'Пришлите расписание.']){
    assert.equal(incomplete(text),'требуется уточнение',text)
  }
  assert.equal(incomplete('Не вижу пересечений. Все критерии соблюдены.'),undefined)
  assert.equal(incomplete('Не хватает двух часов. Сдвиг нарушает дедлайн.'),undefined)
  const phrase='Не вижу расписания. Пришлите его.'
  assert.equal(answerStatus(analyse([{text:'Переведи: '+phrase}]),phrase),undefined)
})
test('a comparison retains requested formats and search permissions without binding unrelated letter pairs',()=>{
  const text='Составь график работ A и E. Длительность каждой 2 часа.'
  for(const other of ['Как в Excel поменять столбцы A и E местами?', 'Как поменять A и E местами на клавиатуре?']){
    assert.equal(analyse([{text},{text:other}]).startIndex,1)
  }
  const ask='В том же расписании какие даты? Найди источник в интернете.'
  const search=analyse([{text},{text:ask}])
  assert(search.startIndex===0&&search.tools&&!search.noNetwork&&!search.historyOnly)
  const offline=analyse([{text:text+' Без сети.'},{text:ask}])
  assert(offline.startIndex===0&&offline.noNetwork)
  const first={text:text+' Только JSON с ключами starts и sum.'}
  const keep=analyse([first,{text:'В том же расписании возможен сдвиг? Формат прежний.'}])
  assert.equal(keep.strict,'json')
  assert.deepEqual(keep.requiredKeys,analyse([first]).requiredKeys)
  assert.equal(require('../package/project/.opencode/plugins/astra-auto/core.ts').incomplete(
    'Не вижу исходного расписания. Пришлите, пожалуйста, его.'),'требуется уточнение')
})

test('a chat-only design proposal after a file job keeps context beyond the short-feedback limit',()=>{
  const prior={text:'Собери новогоднюю страницу winter.html и запиши цены в price.txt.'}
  for(const n of [0,6,12,48]){
    const q='А теперь для той же новогодней придумай два варианта первого экрана. '+
      'Сохрани кедр и прежнюю сетку. '.repeat(n)+'Только предложение в чате, файлы не трогай. Нужна независимая проверка.'
    const t=analyse([prior,{text:q,previousReply:'Готова открытка winter.html.'}])
    assert.equal(t.startIndex,0)
    assert(t.textOnly&&t.noWrite&&!t.tools&&t.visualFeedback&&t.independent)
    assert(t.creative&&!t.creative.mixed)
  }
  const read=analyse([prior,{text:'А теперь прочитай winter.html. Только предложение в чате, файлы не трогай.'}])
  assert(read.tools&&read.noWrite&&!read.textOnly)
  const fresh=analyse([prior,{text:'Новая задача. Придумай макет рекламы. Только предложение в чате.'}])
  assert.equal(fresh.startIndex,1)
  assert(!fresh.tools&&!fresh.visualFeedback)
})
test('a later native glob resolves only an ordinary denial of a root directory listing',()=>{
  const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const root='/fixture/project'
  const denied=(path='.',message='Permission denied: read',name='read')=>({type:'tool',name,
    state:{status:'error',input:{path},error:{type:'permission.rejected',message}}})
  const ok=(path=root,pattern='**/*')=>({type:'tool',name:'glob',
    state:{status:'completed',input:{path,pattern},content:[{type:'text',text:'index.html'}]}})
  const failed=(...parts)=>toolFailure(workerActivity([{type:'assistant',content:parts}],undefined,root).final)
  assert.equal(failed(denied(),ok()),undefined)
  assert.equal(failed(denied(root),ok('.','*')),undefined)
  for(const parts of [[ok(),denied()],[denied('input.xlsx'),ok()],[denied('..'),ok()],
     [denied('.','Permission denied: external_directory'),ok()],[denied('.','Permission denied: read','write'),ok()],
     [denied(),ok('../other')],[denied(),ok('.','*.txt')],[denied(),{...ok(),providerExecuted:true}]])
    assert(failed(...parts))
})

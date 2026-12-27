const test=require('node:test'),assert=require('node:assert/strict')
const path=require('node:path')
const {guard}=require('../tools/safe-update.cjs')
const {requirements,analyse,reviewPrompt,reviewVerdict,nextBudget,transientFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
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

'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {reviewPrompt,reviewVerdict,analyse,selfContained}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const file=(path,text)=>({path,text,sha256:createHash('sha256').update(text).digest('hex')})
const candidate=JSON.stringify({name:'Детали',value:'x'.repeat(300)})
const proofs=(suffix='')=>({
  observedFiles:[file('out.json',candidate+suffix)],
  sourceFiles:[file('orders.csv','id,amount\nA13,1000\n'),file('events.csv','id,status\nA13,posted\n')],
  steps:[{operations:[{tool:'read',paths:['orders.csv'],reply:1,matchesFile:true},
    {tool:'read',paths:['events.csv'],reply:1,matchesFile:true},{tool:'patch',paths:['out.json'],reply:2}]}],
  workerModel:'fixture/writer#high',readOnly:false
})
function packet(e,text='Сверь orders.csv и events.csv, запиши out.json.',answer=candidate){
  return JSON.parse(reviewPrompt([{role:'user',text}],answer,e).split('\n').at(-1))
}
test('an exact file duplicate is sent once with a reversible line ending and intact source data',()=>{
  for(const suffix of ['','\n','\r\n']){
    const e=proofs(suffix),copy=structuredClone(e)
    const p=packet(e)
    assert.equal(p.answer,candidate)
    assert.deepEqual(p.observedFiles,[{path:'out.json',textFrom:'answer',suffix}])
    assert.equal(p.answer+p.observedFiles[0].suffix,e.observedFiles[0].text)
    assert.deepEqual(p.sourceFiles,e.sourceFiles.map(({path,text})=>({path,text})))
    assert.equal(p.workerModel,e.workerModel)
    assert.deepEqual(p.steps,e.steps)
    assert.deepEqual(e,copy)
  }
})
test('real differences remain visible, including whitespace, missing data and lookalike keys',()=>{
  for(const suffix of [' ', '\n\n', '\r', '0','\u200b']){
    const e=proofs(suffix),p=packet(e)
    assert.equal(p.observedFiles[0].text,candidate+suffix)
    assert.equal(p.answer,candidate)
  }
  const e=proofs()
  const changed=candidate.replace('Детали','Ошибка')
  const mismatch=packet(e,undefined,changed)
  assert.equal(mismatch.observedFiles[0].text,candidate)
  assert.equal(mismatch.answer,changed)
  assert(!reviewVerdict('{"verdict":"fail","defects":["Неверная сумма"]}'))
})
test('digest claims, scripts, recovery, unknown file fields and richer receipts keep full evidence',()=>{
  const e=proofs()
  for(const args of [[e,'Проверь SHA-256'],[e,'Сверь хэш'],[e,undefined,candidate+' checksum'],
    [{...e,steps:[{operations:[{matchesFile:true,sha256:'abc'}]}]}],
    [{...e,steps:[{operations:[],timeout:true}]}],
    [{...e,steps:[{operations:[],beforeContinue:'partial'}]}],
    [{...e,observedFiles:[{...e.observedFiles[0],extra:'keep'}]}],
    [{...e,siteBuild:{checks:true}}],[{...e,readOnly:true}],
    [{...e,sourceFiles:[file('input.csv','expected sha256')]}]]){
    const p=packet(...args)
    assert.deepEqual(p.observedFiles,args[0].observedFiles)
    assert.deepEqual(p.sourceFiles,args[0].sourceFiles)
    assert.deepEqual(p.steps,args[0].steps)
  }
})
test('an explicit no-file rule is not a request about the host',()=>{
  const text='Реши без инструментов и действий с файлами. Только JSON.'
  const check=text=>selfContained(analyse([{text}]),[{role:'user',text}])
  assert(check(text))
  for(const extra of [' Покажи текущую папку.',' Какой путь?',' Верни cwd.',' Назови файл.'])assert(!check(text+extra))
})
test('OpenCode absolute file headers require an exact project boundary and relative native receipt',()=>{
  const {patchEvidence,toolRecord}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const root='/private/tmp/demo 1'
  const patch=path=>'*** Begin Patch\n*** Add File: '+path+'\n+{}\n*** End Patch\n'
  const input={patchText:patch(root+'/result.json')}
  const receipt='Success. Updated the following files:\nA result.json'
  const tool={type:'tool',name:'patch',state:{status:'completed',input,content:[{type:'text',text:receipt}]}}
  assert.deepEqual(toolRecord(tool,root).paths,['result.json'])
  assert.deepEqual(toolRecord(tool).paths,[])
  assert.deepEqual(patchEvidence(input.patchText,receipt,root+'/'),['result.json'])
  for(const name of [root+'2/result.json','/other/result.json',root+'/../result.json',
    root+'/./result.json',root+'//result.json',root+'/sub/../result.json',root+'/sub/result.json'])
    assert.equal(patchEvidence(patch(name),receipt,root),undefined)
  for(const out of [receipt.replace('A ','M '),receipt+'\nA other',receipt.replace('result.json',root+'/result.json')])
    assert.equal(patchEvidence(input.patchText,out,root),undefined)
  assert.equal(patchEvidence(patch('/result.json'),receipt,'/'),undefined)
  tool.state.status='error'
  assert.deepEqual(toolRecord(tool,root).paths,[])
})
test('source preservation authorizes only an explicit, separate root output',()=>{
  const {allowedTool,executionPrompt,reviewTask,reviewWithoutHost}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const ask='Прочитай rooms.csv и bookings.csv. Создай в корне только result.json, '
  for(const scope of ['исходники не меняй','исходники должны остаться неизменными','не меняй исходные файлы',
    'исходные файлы не трогай','сохрани исходники без изменений','сохрани исходники в прежнем виде',
    'исходные таблицы неприкосновенны','оригиналы не изменяй','в исходные файлы ничего не записывай',
    'перезапись исходников запрещена','оставь исходные CSV как есть','исходники оставь нетронутыми']){
    const text=ask+scope+'. Без shell и сети.'
    const t=analyse([{text}])
    assert.equal(t.newOutput,'result.json',scope)
    assert(t.independent&&t.noShell&&!t.noWrite)
    assert.deepEqual(['read','patch','write','edit','shell','glob'].filter(k=>allowedTool(t,k)),['read','patch','write'])
    assert(executionPrompt(t,[{role:'user',text}]).includes(text))
    assert(!reviewWithoutHost(t))
    assert(reviewWithoutHost(reviewTask(t)))
    assert(!reviewWithoutHost(reviewTask({...t,last:'Назови путь к рабочей папке'})))
    assert(!reviewWithoutHost(reviewTask({...t,fullLog:true})))
  }
  const task=ask+'исходники не меняй.'
  for(const ban of ['Без записи.','Ничего не записывай.','Не создавай файлы.','Только чтение.',
    'Дождись моего разрешения на запись.','Запись запрещена.','Без инструментов.','Не меняй файлы.']){
    const t=analyse([{text:task+' '+ban}])
    assert.equal(t.newOutput,undefined,ban)
    assert(t.noWrite&&!allowedTool(t,'write')&&!allowedTool(t,'patch'),ban)
  }
  for(const target of ['../other.txt','/tmp/report.txt','foo.csv.bak','dir/result.json','.env','a.txt и b.txt']){
    const t=analyse([{text:task.replace('result.json',target)}])
    assert(t.noWrite&&!t.newOutput,target)
  }
  assert.equal(analyse([{text:task},{text:'Продолжай'}]).newOutput,'result.json')
  assert.equal(analyse([{text:task},{text:'Новая тема. Переведи house.'}]).newOutput,undefined)
  assert(analyse([{text:'Без записи. Прочитай rooms.csv.'},{text:'Теперь '+task}]).noWrite)
})
test('new output permits only matching add or write, never edits, aliases, moves or extra headers',()=>{
  const {createsOnly}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const root='/private/tmp/report'
  const valid=(tool,input)=>createsOnly('out.json',root,tool,input)
  const patch=(path,more='')=>'*** Begin Patch\n*** Add File: '+path+'\n+{}\n'+more+'*** End Patch\n'
  for(const path of ['out.json',root+'/out.json']){
    assert(valid('write',{path,content:'{}'}))
    assert(valid('patch',{patchText:patch(path)}))
    assert(valid('apply_patch',{patchText:patch(path).replaceAll('\n','\r\n')}))
    assert(!valid('edit',{path,content:'{}'}))
    assert(!valid('write',{path,filePath:'rooms.csv',content:'{}'}))
    for(const text of ['*** Delete File: rooms.csv\n','*** Add File: b.json\n+1\n','*** Move to: b.json\n','@@\n']){
      assert(!valid('patch',{patchText:patch(path,text)}))
    }
    assert(!valid('patch',{patchText:patch(path).replace('Add File','Update File')}))
  }
  for(const path of ['other.json','./out.json',root+'2/out.json',root+'/../out.json','../out.json']){
    assert(!valid('write',{path,content:'{}'}))
    assert(!valid('patch',{patchText:patch(path)}))
  }
})
test('the reviewer compares snapshots that were already read by the controller',()=>{
  const text='Создай out.json, исходники не меняй.'
  const prompt=reviewPrompt([{role:'user',text}],candidate,proofs())
  assert.match(prompt,/Контроллер уже перечитал файлы с диска/)
  assert.match(prompt,/Требование независимой проверки выполняется твоим вердиктом/)
  assert.match(prompt,/Инструменты отключены/)
  assert.match(prompt,/независимо сверь результат observedFiles с исходниками sourceFiles/)
  assert.doesNotMatch(prompt,/Сверь sourceFiles и observedFiles с диска/)
  const p=JSON.parse(prompt.split('\n').at(-1))
  assert.equal(p.task,text)
  assert.equal(p.answer,candidate)
})

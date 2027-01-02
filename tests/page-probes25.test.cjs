const test=require('node:test')
const assert=require('node:assert/strict')
const {workerActivity,toolFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const root='/fixture/project',file='index.html'
const request='Создай продающий лендинг. Создай один новый index.html в корне проекта, весь CSS и JS внутри.'
const log=(parts,brief=request)=>workerActivity(parts.map(t=>({type:'assistant',content:[t]})),
  {brief,optional:new Set()},root)
function read(path=file,message='File not found: '+path){
  return {type:'tool',name:'read',state:{status:'error',input:{path},
    error:{type:message.startsWith('Permission')?'permission.rejected':'tool.execution',message}}}
}
const listing={type:'tool',name:'glob',state:{status:'completed',input:{path:root,pattern:'*',hidden:true},
  content:[{type:'text',text:'No files found'}],metadata:{count:0,truncated:false}}}
function patch(name=file,mode='Add',code='A'){
  return {type:'tool',name:'patch',state:{status:'completed',
    input:{patchText:'*** Begin Patch\n*** '+mode+' File: '+name+'\n+<!doctype html>\n*** End Patch'},
    content:[{type:'text',text:'Success. Updated the following files:\n'+code+' '+name}]}}
}
test('new landing page probes are superseded by a permitted root listing and matching native creation',()=>{
  const denied=read('.','Permission denied: read'),missing=read(),create=patch(),change=patch(file,'Update','M')
  const activity=log([denied,listing,missing,create,change])
  assert.equal(toolFailure(activity.final),undefined)
  assert.deepEqual(activity.final,[listing,create,change])
  assert.deepEqual(activity.latest,activity.final)
  assert.equal(missing.state.status,'error')
  assert.equal(denied.state.status,'error')
  const write={type:'tool',name:'write',state:{status:'completed',input:{filePath:file,content:'<!doctype html>'}}}
  assert.deepEqual(log([read(root+'/'+file),write]).final,[write])
})
test('source errors, denied reads, late misses and incomplete or conflicting creation proofs stay fatal',()=>{
  const add=patch(),missing=read()
  for(const parts of [[missing],[missing,patch('other.html')],[missing,patch(file,'Update','M')],
    [missing,patch(file,'Add','M')],[add,missing],[missing,add,read()],
    [missing,{...add,providerExecuted:true}],[{...missing,executed:true},add],
    [missing,{...add,state:{...add.state,status:'error'}}],
    [read(file,'Permission denied: read'),add],[read(file,'Permission denied: external_directory'),add],
    [read('.','Permission denied: external_directory'),listing,missing,add],
    [read('../'+file),add],[read('sources/'+file),add],[read('/outside/'+file),add]]){
    assert(toolFailure(log(parts).final),JSON.stringify(parts))
  }
  for(const brief of [request.replace('новый ',''),request+' Сначала прочитай index.html.',
    request+' Сначала прочти его.',request+' Возьми данные из prices.html.']){
    assert(toolFailure(log([missing,add],brief).final))
  }
  assert(toolFailure(log([read('prices.csv'),missing,add],request+' Возьми данные из prices.csv.').final))
})
test('a speculative style glob cannot authorize any read or excuse a required source',()=>{
  const home='/fixture/.agents/skills'
  const brief=request+' Примени принципы paper-studio. Без шаблонной сетки.'
  const miss=(path=home,pattern='**/paper-studio*/SKILL.md')=>({type:'tool',name:'glob',
    state:{status:'error',input:{path,pattern,hidden:true},
      error:{type:'permission.rejected',message:'Permission denied: external_directory'}}})
  const check=(parts,text=brief)=>workerActivity(parts.map(t=>({type:'assistant',content:[t]})),
    {brief:text,optional:new Set(),styleRoots:new Set([home])},root)
  const denied=miss(),create=patch()
  const activity=check([listing,denied,create])
  assert.equal(activity.styleMisses,1)
  assert.deepEqual(activity.final,[listing,create])
  assert.equal(denied.state.status,'error')
  for(const p of [[listing,denied],[denied,create],[listing,create,denied],
    [listing,miss('/other'),create],[listing,miss(home,'**/*'),create],
    [listing,miss(home,'**/other/SKILL.md'),create],[listing,denied,patch('different.html')],
    [listing,{...denied,providerExecuted:true},create],[listing,read(home,'Permission denied: external_directory'),create]]){
    assert(toolFailure(check(p).final)?.external)
  }
  for(const extra of [' Прочитай SKILL.md.',' Руководство обязательно.',' Открой файл.',
      ' Путь ~/.agents/skills',' Use required template.',' Примени принципы another-source.']){
    assert(toolFailure(check([listing,denied,create],brief+extra).final)?.external)
  }
  assert(toolFailure(log([listing,denied,create],brief).final)?.external)
})

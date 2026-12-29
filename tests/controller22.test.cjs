'use strict'
// Exercise the shipped controller with a minimal in-memory host. No provider
// SDK, network, profile, credentials or application database is involved.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {registerHooks}=require('node:module')
const entry='../package/project/.opencode/plugins/astra-auto/index.ts'
const mock='data:text/javascript,'+encodeURIComponent('export const Plugin={define:x=>x},Rpc=Plugin,Error=globalThis.Error')
const hook=registerHooks({resolve(id,context,next){
  if(id.startsWith('@opencode/plugin'))return {url:mock,shortCircuit:true}
  if(id.startsWith('./')&&context.parentURL?.endsWith('/astra-auto/index.ts')&&!id.endsWith('.ts'))id+='.ts'
  return next(id,context)
}})
const plugin=require(entry).default
hook.deregister()
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'astra-controller-'))
  const prev=process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME=root
  t.after(()=>{
    if(prev===undefined)delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME=prev
    fs.rmSync(root,{recursive:true,force:true})
  })
  const store=new Map(),children=new Map(),location={directory:root}
  const options={hits:0}
  const sessions=new Map()
  async function boot(){
    const hooks={}
    const hook=(type,fn)=>{hooks[type]=fn}
    const parent=id=>({id,location,agent:'astra-auto',model:{id:'auto',providerID:'astra-auto'}})
    const controller={
      location,session:{hook,get:async({sessionID:id})=>parent(id),
        context:async({sessionID:id})=>children.get(id)?.log??sessions.get(id),
        create:async info=>{
          const id='child-'+children.size
          children.set(id,{...info,id})
          return {id}
        },
        async prompt({sessionID:id,text}){
          const c=children.get(id)
          options.hits++
          const request={sessionID:id,agent:'astra-worker',model:c.model,kind:'primary',
            request:new Request('http://127.0.0.1:1/v1/chat/completions',{method:'POST'})}
          await hooks['model.request'](request)
          if(!options.missingTransport)await hooks['http.request'](request)
          assert(!request.response)
          c.log=[{type:'user',text},{type:'assistant',id:'reply',model:c.model,finish:'stop',
            content:[{type:'text',text:'Дом'}],tokens:{input:7,output:1,reasoning:0,cache:{read:0,write:0}}},
            {type:'idle',outcome:'succeeded'}]
        },
        async wait(){},async update(){},async interrupt(){}
      },
      storage:{get:async k=>store.get(k),set:async(k,v)=>{
        if(options.full&&v.state==='accepted')throw Error('ENOSPC private details')
        store.set(k,structuredClone(v))
      }},
      permission:{hook},tool:{hook},event:{async *subscribe(){}},
      agent:{list:async()=>({data:[{id:'astra-auto',permissions:[]}]})},
      model:{list:async()=>({data:[{providerID:'fixture',id:'fixture',enabled:true,
        settings:{baseURL:'http://127.0.0.1:1/v1'},capabilities:{input:['text'],output:['text']},
        limit:{context:64000,output:8192}}]})},
      provider:{list:async()=>({data:[{id:'fixture'}]})},integration:{connection:{active:async()=>null}}
    }
    await plugin.setup(controller)
    return async(sessionID='main',text='Переведи: house')=>{
      sessions.set(sessionID,[{type:'user',id:'message',text,files:[]}])
      const req={sessionID,agent:'astra-auto',kind:'primary',model:parent(sessionID).model,
        request:new Request('http://127.0.0.1:1/v1/chat/completions')}
      await hooks['http.request'](req)
      const data=await req.response.text()
      return JSON.parse(data.split('\n').find(x=>x.startsWith('data: ')).slice(6)).choices[0].delta.content
    }
  }
  return {boot,store,options}
}
test('concurrent retries share one worker and a new process will not replay a claimed turn',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  const answers=await Promise.all(Array.from({length:40},()=>run()))
  assert.equal(new Set(answers).size,1)
  assert.match(answers[0],/^Дом/)
  assert.equal(options.hits,1)
  const reload=await boot()
  assert.match(await reload(),/уже был запущен/)
  assert.equal(options.hits,1)
  assert.match(await reload('different-chat'),/^Дом/)
  assert.equal(options.hits,2)
})
test('a final journal failure is reported without exposing storage errors or replaying the worker',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.full=true
  const answer=await run()
  assert.match(answer,/НЕ ПРИНЯТО.*журнал/)
  assert.doesNotMatch(answer,/выполнено|private details/)
  options.full=false
  const reload=await boot()
  assert.match(await reload(),/уже был запущен/)
  assert.equal(options.hits,1)
})
test('a success with no transport receipt cannot certify execution',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.missingTransport=true
  assert.match(await run(),/НЕ ПРИНЯТО/)
  assert.equal(options.hits,1)
})

'use strict'
// Simulate a real controller deadline between a completed write and the
// worker's final answer. No server, provider or OpenCode profile is used.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {registerHooks}=require('node:module')
const mock='data:text/javascript,'+encodeURIComponent('export const Plugin={define:x=>x},Rpc=Plugin,Error=globalThis.Error')
const loader=registerHooks({resolve(id,context,next){
  if(id.startsWith('@opencode/plugin'))return {url:mock,shortCircuit:true}
  if(id.startsWith('./')&&context.parentURL?.endsWith('/astra-auto/index.ts')&&!id.endsWith('.ts'))id+='.ts'
  return next(id,context)
}})
const plugin=require('../package/project/.opencode/plugins/astra-auto/index.ts').default
loader.deregister()

async function deadline(t,mode){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'astra-deadline-'))
  const prev=process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME=root
  t.after(()=>{
    if(prev===undefined)delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME=prev
    fs.rmSync(root,{recursive:true,force:true})
  })
  fs.mkdirSync(path.join(root,'opencode'))
  fs.writeFileSync(path.join(root,'opencode/astra-auto-policy.json'),JSON.stringify({
    localProviders:['fixture'],maxChildSeconds:1,maxRequests:24,maxTaskRequests:mode==='fixed'?24:40
  }))
  const file=path.join(root,'result.txt'),location={directory:root},model={id:'auto',providerID:'astra-auto'}
  const hooks={},hook=(name,fn)=>{hooks[name]=fn},store=new Map(),children=new Map(),calls=[]
  const user={type:'user',id:'u',text:'Обнови файл result.txt в проекте. Сохрани итог работы.'}
  if(mode==='risk')user.text+=' Это финансовый документ.'
  const input={patchText:'*** Begin Patch\n*** Add File: result.txt\n+done\n*** End Patch'}
  const content=[{type:'text',text:'Success. Updated the following files:\nA result.txt'}]
  let expire,release,blocked=false,writes=0,resends=0
  const timer=setTimeout
  t.mock.method(global,'setTimeout',(fn,ms,...args)=>{
    if(ms===1000)expire=fn
    return timer(fn,ms,...args)
  })
  const session={hook,get:async()=>({id:'main',location,agent:'astra-auto',model}),
    context:async({sessionID:id})=>id==='main'?[user]:children.get(id).log,
    create:async info=>{
      const id='child-'+children.size
      children.set(id,{...info,id,log:[]})
      return {id}
    },async update(){},
    async prompt({sessionID:id,text,files}){
      const c=children.get(id),review=c.metadata.astraStage==='review'
      calls.push({id,text,files})
      c.log.push({type:'user',text})
      const first=calls.length===1
      const count=first&&['limit','fixed'].includes(mode)?23:first&&mode==='separate'?2:1
      for(let i=0;i<count;i++){
        const request={sessionID:id,agent:'astra-worker',model:c.model,kind:'primary',
          request:new Request('http://127.0.0.1:1/v1/chat/completions',{method:'POST'})}
        await hooks['model.request'](request)
        await hooks['http.request'](request)
        assert(!request.response)
        c.log.push({type:'assistant',id:'a'+c.log.length,model:c.model,content:[],finish:'stop',
          tokens:{input:7,output:1,reasoning:0,cache:{read:0,write:0}}})
      }
      const m=c.log.at(-1),event={sessionID:id,agent:'astra-worker',tool:'apply_patch',id:'p',input}
      if(first){
        await hooks['execute.before'](event)
        fs.writeFileSync(file,'done\n')
        writes++
        if(mode!=='missing')await hooks['execute.after']({...event,status:'completed',result:{content}})
        const writer=mode==='separate'?c.log.at(-2):m
        writer.content.push({type:'tool',name:event.tool,id:'p',state:{status:'completed',input,content}})
        if(mode.startsWith('transport-')){
          m.finish='tool-calls'
          const send=async()=>{
            const request={sessionID:id,agent:'astra-worker',model:c.model,kind:'primary',
              request:new Request('http://127.0.0.1:1/v1/chat/completions',{method:'POST'})}
            await hooks['model.request'](request)
            await hooks['http.request'](request)
            assert(!request.response)
            return request
          }
          const request=await send()
          const status=mode==='transport-billing'?429:mode==='transport-reset'?undefined:503
          if(status)await hooks['http.response']({...request,response:new Response('{}',{status})})
          if(mode==='transport-changed')fs.writeFileSync(file,'external change')
          const error={type:'api',status,message:status?'HTTP '+status:'read ECONNRESET'}
          const failure={sessionID:id,agent:'astra-worker',model:c.model,error,attempt:0,decision:{retry:false}}
          await hooks.retry(failure)
          if(failure.decision.retry){
            resends++
            await send()
            const duplicate={...failure,attempt:1,decision:{retry:false}}
            await hooks.retry(duplicate)
            assert.deepEqual(duplicate.decision,{retry:false})
          }
          c.log.push({type:'assistant',id:'final',model:c.model,finish:resends?'stop':'error',
            ...(resends?{tokens:m.tokens}:{error}),content:resends?[{type:'text',text:'Сохранил итог в result.txt.'}]:[]},
            {type:'idle',outcome:resends?'succeeded':'failed'})
          return
        }
        if(mode==='boundary')return
        if(mode==='read'||mode==='remote-read'){
          m.content.push({type:'tool',name:'read',id:'r',providerExecuted:mode==='remote-read',
            state:{status:'completed',input:{path:'result.txt'},content:[{type:'text',text:'done'}]}})
        }
        m.content.push({type:'tool',name:'patch',id:'cut',state:{status:'error',input:mode==='ambiguous'?input:{},error:{type:'aborted'}}})
        return
      }
      if(mode==='repeat'&&!review){
        try{
          await hooks['execute.before']({...event,id:'another',tool:'patch',input:{patchText:input.patchText+'\n'}})
          writes++
        }catch{blocked=true}
      }
      m.content.push({type:'text',text:review?'{"verdict":"pass","defects":[]}':'Сохранил итог в result.txt.'})
      c.log.push({type:'idle',outcome:'succeeded'})
    },
    async wait(){
      if(calls.length===1&&!mode.startsWith('transport-'))await new Promise(resolve=>{release=resolve;expire()})
    },
    async interrupt({sessionID:id}){
      const log=children.get(id).log
      if(log.at(-1).type==='idle')return {interrupted:false}
      if(mode==='boundary'){
        log.at(-1).content.push({type:'text',text:'Сохранил итог в result.txt.'})
        log.push({type:'idle',outcome:'succeeded'})
        release()
        return {interrupted:false}
      }
      if(mode==='changed')fs.writeFileSync(file,'external change')
      log.at(-1).error={type:'aborted'}
      log.push({type:'idle',outcome:'interrupted'})
      release()
      return {interrupted:mode!=='cancelled'}
    }
  }
  await plugin.setup({location,session,tool:{hook},permission:{hook,assert:async()=>{}},event:{async *subscribe(){}},
    storage:{get:async k=>store.get(k),set:async(k,v)=>store.set(k,structuredClone(v))},
    agent:{list:async()=>({data:[{id:'astra-auto',permissions:[]}]})},
    model:{list:async()=>({data:['fixture-a','fixture-b'].map(id=>({id,providerID:'fixture',enabled:true,
      settings:{baseURL:'http://127.0.0.1:1/v1'},capabilities:{tools:true,input:['text'],output:['text']},
      limit:{context:64000,output:8192}}))})},
    provider:{list:async()=>({data:[{id:'fixture'}]})},integration:{connection:{active:async()=>null}}})
  const req={sessionID:'main',agent:'astra-auto',kind:'primary',model,request:new Request('http://127.0.0.1:1/v1/chat/completions')}
  await hooks['http.request'](req)
  const data=await req.response.text()
  const answer=JSON.parse(data.split('\n').find(x=>x.startsWith('data: ')).slice(6)).choices[0].delta.content
  assert.equal(writes,1,answer)
  return {calls,answer,blocked,resends}
}

for(const mode of ['normal','separate','limit','read'])test('same-child timeout recovery preserves the file receipt and review: '+mode,async t=>{
  const {calls,answer}=await deadline(t,mode)
  assert.deepEqual(calls.map(c=>c.id),['child-0','child-0','child-1'],answer)
  assert.match(calls[1].text,/Истёк тайм-аут/)
  assert.deepEqual(calls[1].files,[])
  assert.match(calls[2].text,/"timeout":true/)
  assert.match(answer,/выполнено/)
})
for(const mode of ['changed','missing','ambiguous','fixed','cancelled','risk','remote-read'])test('no resume on unsafe or exhausted timeout: '+mode,async t=>{
  const {calls,answer}=await deadline(t,mode)
  assert.equal(calls.length,1,answer)
  assert.doesNotMatch(answer,/· выполнено/)
})
test('a final answer completed at the deadline proceeds directly to review',async t=>{
  const {calls,answer}=await deadline(t,'boundary')
  assert.deepEqual(calls.map(c=>c.id),['child-0','child-1'],answer)
  assert.match(answer,/выполнено/)
})
test('a resumed patch cannot replay an apply_patch by changing its alias or trailing newline',async t=>{
  const {calls,answer,blocked}=await deadline(t,'repeat')
  assert.equal(calls.length,2,answer)
  assert(blocked,answer)
  assert.doesNotMatch(answer,/· выполнено/)
})
for(const mode of ['503','reset','changed','billing'])test('transport retry after a confirmed write: '+mode,async t=>{
  const {calls,answer,resends}=await deadline(t,'transport-'+mode)
  const safe=mode==='503'||mode==='reset'
  assert.equal(resends,safe?1:0,answer)
  assert.equal(calls.length,safe?2:1,answer)
  assert.equal(answer.includes('· выполнено'),safe,answer)
})

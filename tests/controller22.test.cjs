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
  if(id==='./delivery'&&context.parentURL?.endsWith('/astra-auto/index.ts')){
    const url=new URL('./delivery.ts',context.parentURL).href
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`
      export * from "${url}"
      export const chatGPT=async()=>"fixture"
      export const draw=async(_,brief)=>globalThis.fixtureImage(JSON.parse(brief))
    `)}
  }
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
  const options={hits:0,log:[],root}
  const sessions=new Map()
  async function boot(){
    const hooks={}
    const hook=(type,fn)=>{hooks[type]=fn}
    const parent=id=>({id,location,agent:'astra-auto',model:{id:'auto',providerID:'astra-auto'}})
    const controller={
      location,session:{hook,get:async({sessionID:id})=>options.archive?.get(id)?.info??parent(id),
        context:async({sessionID:id})=>options.archive?.get(id)?.log??children.get(id)?.log??sessions.get(id),
        create:async info=>{
          const id='child-'+children.size
          children.set(id,{...info,id})
          return {id}
        },
        async prompt({sessionID:id,text,files}){
          const c=children.get(id)
          options.hits++
          options.onFiles?.(files)
          options.log.push([c.model.id,c.metadata.astraStage])
          const answer=options.answer?.(c,text)??'Дом'
          const request={sessionID:id,agent:'astra-worker',model:c.model,kind:'primary',
            request:new Request(options.url??'http://127.0.0.1:1/v1/chat/completions',{method:'POST'})}
          await options.beforeSend?.(request)
          await hooks['model.request'](request)
          if(!options.missingTransport)await hooks['http.request'](request)
          assert(!request.response)
          if(!options.missingTransport)options.afterSend?.()
          const status=options.status?.(c)
          if(status){
            await hooks['http.response']({...request,response:new Response('{}',{status})})
            c.log=[{type:'user',text},{type:'assistant',id:'error',model:c.model,error:{status},content:[]},
              {type:'idle',outcome:'failed'}]
            return
          }
          c.log=[{type:'user',text},{type:'assistant',id:'reply',model:c.model,finish:'stop',
            content:[{type:'text',text:answer}],tokens:{input:options.input?.(c)??7,output:1,reasoning:0,cache:{read:0,write:0}}},
            {type:'idle',outcome:'succeeded'}]
        },
        async wait({sessionID:id}){await options.onWait?.(children.get(id))},async update(){},async interrupt(){}
      },
      storage:{get:async k=>store.get(k),set:async(k,v)=>{
        if(options.full&&v.state==='accepted')throw Error('ENOSPC private details')
        store.set(k,structuredClone(v))
      }},
      permission:{hook,assert:async req=>options.permission?.(req)},tool:{hook},event:{async *subscribe(){}},
      agent:{list:async()=>({data:[{id:'astra-auto',permissions:[]}]})},
      model:{list:async()=>({data:options.cold?.()??(options.catalogError?await Promise.reject(Error('private catalog details')):options.catalog??[{providerID:'fixture',id:'fixture',enabled:true,
        settings:{baseURL:'http://127.0.0.1:1/v1'},capabilities:{input:['text'],output:['text']},
        limit:{context:64000,output:8192}}])})},
      provider:{list:async()=>({data:options.providers??[{id:'fixture'}]})},integration:{connection:{active:async()=>options.link??null}}
    }
    await plugin.setup(controller)
    options.hooks=hooks
    return async(sessionID='main',text='Переведи: house',files=[])=>{
      sessions.set(sessionID,[...(options.history??[]),{type:'user',id:options.messageID??'message',text,files}])
      const req={sessionID,agent:options.agent??'astra-auto',kind:'primary',model:parent(sessionID).model,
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

test('review history switches a first worker, never the independent reviewer or budget, then withdraws after a veto',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  const a='gpt-6.3-astra',b='gpt-6.2-astra',judge='gpt-6.2-sol'
  const config=path.join(options.root,'opencode','astra-auto-policy.json')
  fs.mkdirSync(path.dirname(config),{recursive:true})
  const settings={localProviders:['fixture'],maxRequests:2,preferByKind:{code:['fixture/'+judge]}}
  const change=extra=>fs.writeFileSync(config,JSON.stringify({...settings,...extra}))
  change({})
  const model=id=>({id,providerID:'fixture',enabled:true,variants:id.endsWith('astra')?[{id:'max'}]:[],settings:{baseURL:'http://127.0.0.1:1/v1'},
    capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}})
  let veto=false
  options.input=c=>c.model.id===a?300:50
  options.answer=c=>c.metadata.astraStage==='review'?(veto?'{"verdict":"fail","defects":["Бриф не выполнен."]}':'{"verdict":"pass","defects":[]}'):'Белая линия'
  const q=n=>'Придумай название для отеля у озера '+n+'.'
  for(let n=0;n<10;n++){
    options.catalog=(n<5?[b,judge]:[a,b,judge]).map(model)
    const result=await run('trial-'+n,q(n))
    assert.match(result,/Белая линия/,result)
    assert.deepEqual(options.log.slice(-2),[[n<5?b:a,'execution'],[judge,'review']])
  }
  const again=await boot()
  const plan=JSON.parse(await again('preview','Astra: маршрут '+q(11)))
  assert.equal(plan.adaptation?.reason,'review-token-tie',JSON.stringify(plan))
  assert.equal(plan.stages[0].route,'fixture/'+b+'#max')
  assert.equal(plan.stages[1].route,'fixture/'+judge)
  assert.equal(options.hits,20)
  veto=true
  assert.match(await again('applied',q(11)),/НЕ ПРИНЯТО/)
  assert.deepEqual(options.log.slice(-2),[[b,'execution'],[judge,'review']])
  const restored=JSON.parse(await again('after','Astra: маршрут '+q(12)))
  assert(!restored.adaptation)
  assert.equal(restored.stages[0].route,'fixture/'+a+'#max')
  const report=JSON.parse(await again('metrics','Astra: эффективность json'))
  assert.equal(report.summary.total.adapted,1)
  assert.equal(report.summary.total.reviewRework,1)
  assert.equal(report.summary.total.reviewedFirstPass,10)
  assert.equal(report.summary.total.requests,22)
  assert.equal(report.requests,0)
  assert.doesNotMatch(JSON.stringify(report),/озера|fixture|gpt-|Белая линия|trial-/)
  change({research:false})
  assert.equal(JSON.parse(await again('off','Astra: эффективность json')).summary,null)
  assert.equal(options.hits,22)
})

test('an inline phone image retains its snapshot and the preview agrees with both child sessions',async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  const data=require('./phone-image.cjs')().toString('base64')
  const file={name:'private.png',mime:'image/png',data,source:{type:'uri',uri:'file:///stale.png'}}
  const files=[{uri:'data:image/png;base64,'+data,name:file.name}]
  assert(data.length>400000)
  const model=(id,context=64000,vision=true)=>({id,providerID:'fixture',enabled:true,variants:id.endsWith('astra')?[{id:'max'}]:[],
    settings:{baseURL:'http://127.0.0.1:1/v1'},capabilities:{input:vision?['text','image']:['text'],output:['text']},
    limit:{context,output:8192}})
  options.catalog=[model('gpt-6.3-astra'),model('gpt-6.2-sol'),model('gpt-6.1-terra',64000,false)]
  const task='Придумай интерьер квартиры по референсу. Нужна независимая проверка.'
  options.answer=c=>c.metadata.astraStage==='review'?'{"verdict":"pass","defects":[]}':'Терракотовая стена у входа подчеркивает нишу.'
  const delivered=[]
  options.onFiles=input=>delivered.push(input)
  const result=await run('photo',task,files)
  assert.match(result,/Терракотовая стена/,result)
  assert.equal(options.hits,2)
  const plan=JSON.parse(await run('route-photo','Astra: маршрут '+task,files))
  assert.equal(plan.requests,0)
  assert.equal(options.hits,2)
  assert.deepEqual(plan.stages.map(s=>s.route),options.log.map(([id])=>'fixture/'+id+(id.endsWith('astra')?'#max':'')))
  await run('snapshot',task,[file])
  assert.equal(options.hits,4)
  for(const actual of delivered)assert(actual.length===1&&actual[0].uri===files[0].uri)
  assert.doesNotMatch(JSON.stringify([plan,...store.values()]),/private.png|stale.png|iVBORw0KGgo/)
  // A solid grey, 64×64 JPEG with metadata and a baseline frame.
  const jpeg='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/wAALCABAAEABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AKGAAAAAAAAAAAAAAAAAAAAA/9k='
  await run('camera',task,[{name:'camera.jpg',uri:jpeg}])
  assert.equal(options.hits,6)
  assert(delivered.slice(-2).every(input=>input[0].uri===jpeg))
  options.catalog=[model('tiny',9000),model('text',64000,false)]
  const unsupported=JSON.parse(await run('route-small','Astra: маршрут '+task,files))
  assert.equal(unsupported.blocked,true)
  assert(unsupported.excludedReasons.includes('modality')&&unsupported.excludedReasons.includes('window'))
  assert.equal(options.hits,6)
})

test('oversized, damaged or mislabeled images fail before any child request',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  const png=require('./phone-image.cjs')()
  const uri=(bytes,type='png')=>'data:image/'+type+';base64,'+bytes.toString('base64')
  const wide=Buffer.from(png);wide.writeUInt32BE(12000,16)
  const inputs=[uri(png.subarray(0,-50)),uri(png,'jpeg'),uri(wide),uri(png).replace(/.{6}$/,'######'),
    uri(Buffer.alloc(8*1024*1024+1))]
  for(const [i,value] of inputs.entries()){
    const error=await run('bad'+i,'Опиши изображение.',[{uri:value}])
    assert.match(error,/изображени/iu,error)
    assert.doesNotMatch(error,/base64|iVBORw0KGgo/)
  }
  assert.equal(options.hits,0)
})

test('a closed or unreadable policy is diagnosed without model calls and early blocks leave a receipt',async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  const config=path.join(options.root,'opencode','astra-auto-policy.json')
  fs.mkdirSync(path.dirname(config),{recursive:true})
  fs.writeFileSync(config,'{"maxRequests":4}')
  assert.match(await run('blocked','Переведи: sensitive-123'),/POLICY_CLOSED/)
  const report=JSON.parse(await run('snapshot','Astra: диагностика json'))
  assert.equal(report.status,'blocked')
  assert.equal(report.code,'POLICY_CLOSED')
  assert.equal(report.projectShape,require('node:crypto').createHash('sha256').update(fs.realpathSync.native(options.root)).digest('hex').slice(0,24))
  const row=[...store.values()].find(v=>v.state==='blocked')
  assert.equal(row.failureCode,'POLICY_CLOSED')
  assert.equal(row.requests,0)
  assert.doesNotMatch(JSON.stringify([report,row]),/fixture|sensitive-123|astra-controller-/)
  fs.writeFileSync(config,'{INVALID:do-not-print}')
  const bad=JSON.parse(await run('bad','Astra: диагностика json'))
  assert.equal(bad.code,'POLICY_INVALID')
  assert.equal(bad.requests,0)
  assert.doesNotMatch(JSON.stringify(bad),/INVALID:do-not-print|astra-controller-/)
  fs.writeFileSync(config,'{"localProviders":["fixture"]}')
  assert.equal((await run('fresh')).startsWith('Дом'),true)
  assert.equal(options.hits,1)
})
test('catalog failures do not turn remote diagnostics into an unhandled rejection',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.catalogError=true
  const report=JSON.parse(await run('broken','Astra: диагностика json'))
  assert.equal(report.code,'CATALOG_UNAVAILABLE')
  assert.equal(report.status,'blocked')
  assert.equal(options.hits,0)
  assert.match(await run('ordinary'),/CATALOG_UNAVAILABLE/)
  assert.equal(await run('arithmetic','Вычисли: 12 × 7'),'84')
  assert.equal(options.hits,0)
})

test('single-model ideation exposes a draft without claiming review, mandatory checks still stop before execution',async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  options.answer=()=>'Белая линия'
  options.catalog=[{id:'gpt-6.3-astra',variants:[{id:'max'}],providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
    capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}]
  const q='Придумай название для отеля'
  const res=await run('draft',q)
  assert.match(res,/Белая линия/)
  assert.match(res,/черновик без независимой проверки/iu)
  assert.doesNotMatch(res,/НЕ ПРИНЯТО|· выполнено/)
  assert.equal(options.hits,1)
  assert.equal([...store.values()].find(v=>v.checkpoint)?.state,'unverified')
  const required=await run('strict-review',q+'. Нужна независимая проверка.')
  assert.match(required,/NO_REVIEWER/)
  assert.equal(options.hits,1)
})
test('reviewer Markdown is unwrapped only as a single complete JSON block, no words or second verdict',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.catalog=['first','second'].map(id=>({id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
    capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}))
  const q='Переведи: house. Нужна независимая проверка.'
  const fence=x=>'\x60\x60\x60json\n'+x+'\n\x60\x60\x60'
  const pass=fence('{"verdict":"pass","defects":[]}')
  let review=pass
  options.answer=c=>c.metadata.astraStage==='review'?review:'Дом'
  assert.match(await run('wrapped',q),/· выполнено/)
  assert.equal(options.hits,2)
  for(const [i,bad] of ['ошибка\n'+pass,pass+'\nfail',pass+'\n'+pass,
    fence('{"verdict":"fail","verdict":"pass","defects":[]}'),fence('{"verdict":"pass","defects":["нет ответа"]}')].entries()){
    review=bad
    const output=await run('negative-'+i,q)
    assert.match(output,/НЕ ПРИНЯТО/,output)
    assert.equal(options.hits,4+2*i)
  }
})

test('mobile incident report reads only the last local task and never replays it',async t=>{
  const {options,store,boot}=fixture(t),run=await boot()
  options.agent='build'
  assert.match(await run('mismatch'),/AGENT_MISMATCH/)
  options.agent='astra-auto'
  options.catalog=[]
  assert.match(await run('mine','Переведи: private-text'),/NO_MODELS/)
  const task={type:'user',id:'message',text:'Переведи: private-text'}
  options.history=[task,{type:'user',id:'test',text:'Astra: диагностика json'}]
  options.messageID='next'
  const result=JSON.parse(await run('mine','Astra: сбой json'))
  assert.equal(result.code,'NO_MODELS')
  assert.equal(result.stage,'preflight')
  assert.equal(result.possibleChanges,false)
  assert.equal(result.previousRequests,0)
  assert.equal(JSON.parse(await run('other','Astra: сбой json')).code,'NO_RECEIPT')
  const key=[...store.keys()].find(k=>k.endsWith('/turn/mine/message'))
  store.set(key,{state:'unverified',checkpoint:{stage:'review',cause:'провайдер HTTP 429',mutations:1,requests:4,model:'private-model'}})
  options.messageID='third'
  const status=JSON.parse(await run('mine','Astra: сбой json'))
  assert.equal(status.code,'HTTP_429')
  assert.equal(status.possibleChanges,true)
  assert.doesNotMatch(JSON.stringify(status),/private|fixture|mine|message/)
  options.history.push({type:'location-switched'})
  options.messageID='fourth'
  assert.equal(JSON.parse(await run('mine','Astra: сбой json')).code,'NO_RECEIPT')
  assert.equal(options.hits,0)
})

test('a missing reviewer can be replaced once on the same connection, with no worker replay or extra budget',async t=>{
  for(const [status,maxRequests,works] of [[404,3,true],[404,2,false],[401,3,false],[429,3,false]]){
    const {boot,options}=fixture(t),run=await boot()
    fs.mkdirSync(path.join(options.root,'opencode'))
    fs.writeFileSync(path.join(options.root,'opencode','astra-auto-policy.json'),JSON.stringify({maxRequests,discover:true}))
    options.catalog=['alpha','beta','gamma'].map(id=>({id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
      capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}))
    options.answer=c=>c.metadata.astraStage==='review'?'{"verdict":"pass","defects":[]}':'Дом'
    options.status=c=>options.hits===2?status:null
    const out=await run('test','Переведи: house. Нужна независимая проверка.')
    assert.equal(options.hits,works?3:2,out)
    assert.equal(options.log.filter(x=>x[1]==='execution').length,1)
    assert.equal(new Set(options.log.map(x=>x[0])).size,options.hits)
    assert.match(out,works?/· выполнено/:/НЕ ПРИНЯТО/)
  }
})

test('a cold project exposing only the controller can warm up before the first generation',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  let probes=0
  options.cold=()=>++probes===1?[{id:'auto',providerID:'astra-auto'}]:undefined
  const answer=await run('cold-start')
  assert.match(answer,/Дом/)
  assert.ok(probes>=2)
  assert.equal(options.hits,1)
})

const arenaBrief25='Придумай выразительную концепцию фасада отеля'
function arenaFixture(t){
  const base=fixture(t),{options}=base
  options.catalog=['gpt-6.3-astra','beta'].map(id=>({id,providerID:'fixture',enabled:true,variants:[{id:'max'}],settings:{baseURL:'http://127.0.0.1:1/v1'},
    capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}))
  const strong='Рельефные панели ловят свет у главного входа.',weak='Медная кровля отражает цвет неба.'
  const inputs=[]
  options.answer=(c,prompt)=>{
    inputs.push(prompt)
    if(c.metadata.astraStage==='review'){
      const {A}=JSON.parse(prompt.split('\n').at(-1))
      const good={scores:[30,25,20,15,10],quote:strong,fatal:false}
      const fair={scores:[25,21,14,10,7],quote:weak,fatal:false}
      return JSON.stringify(A===strong?{A:good,B:fair}:{A:fair,B:good})
    }
    return prompt.includes('Оттолкнись от цели')?strong:weak
  }
  return {...base,strong,weak,inputs}
}
test('Arena with two models uses fresh author sessions and one separate judge; old context is excluded, claims survive restart',async t=>{
  const {boot,store,options,strong,weak,inputs}=arenaFixture(t)
  const run=await boot()
  const msg='Astral: арена '+arenaBrief25
  const previous={type:'user',text:'PRIVATE-OTHER-TASK',id:'previous'}
  options.history=[previous]
  const [a,b]=await Promise.all([run('chat',msg),run('chat',msg)])
  assert.equal(a,b)
  assert(a.includes(strong)&&!a.includes(weak),a)
  assert.equal(options.hits,3)
  assert.deepEqual(options.log.map(x=>x[1]),['parallel','parallel','review'])
  assert.equal(options.log[0][0],options.log[1][0])
  assert.notEqual(options.log[0][0],options.log[2][0])
  assert(!inputs.join('').includes('PRIVATE-OTHER-TASK'))
  const row=[...store.values()].find(x=>x.arena)
  assert.equal(row.state,'accepted')
  assert.equal(row.requests,3)
  assert(!JSON.stringify(row).includes(strong))
  assert.match(await (await boot())('chat',msg),/уже зарегистрирован/)
  assert.equal(options.hits,3)
  options.history=[previous,{type:'user',text:msg,id:'message'},{type:'assistant',id:'reply',model:{providerID:'astra-auto'},content:[{type:'text',text:a}]}]
  options.messageID='next'
  const incident=JSON.parse(await run('chat','Astral: сбой json'))
  assert.equal(incident.code,'ACCEPTED')
  assert.equal(incident.previousRequests,3)
  assert.equal(options.hits,3)
  options.messageID='next2'
  options.answer=(c,prompt)=>{inputs.push(prompt);return 'Переместим источник света к входу.'}
  await run('chat','Доработай эту концепцию. Добавь подсветку у входа.')
  assert(inputs[3]?.includes(strong),inputs[3])
  assert(!inputs[3].includes(weak)&&!inputs[3].includes('PRIVATE-OTHER-TASK'))
})
test('Arena will not continue after a budget change, retry a failed contest or move to another provider',async t=>{
  const {boot,options,store}=arenaFixture(t),run=await boot()
  const msg='Астрал: арена pro '+arenaBrief25
  let sent=0
  options.afterSend=()=>{
    if(++sent===2){
      fs.mkdirSync(path.join(options.root,'opencode'))
      fs.writeFileSync(path.join(options.root,'opencode','astra-auto-policy.json'),'{"discover":true,"maxRequests":2}')
    }
  }
  const out=await run('limited',msg)
  assert.equal(sent,2)
  assert.match(out,/НЕ ПРИНЯТО/)
  assert.equal(options.hits,2)
  assert.equal([...store.values()].find(x=>x.arena).state,'unverified')
  options.messageID='failure'
  options.history=[{type:'user',text:msg,id:'message'}]
  const incident=JSON.parse(await run('limited','Astral: сбой json'))
  assert.equal(incident.previousRequests,2)
  assert.equal(incident.code,'ARENA_RESULT')
  options.messageID='again'
  assert.match(await run('limited','Продолжай'),/ARENA_RESULT/)
  assert.equal(options.hits,2)
})
test('image saved before veto, re-reviewed from disk once without edit or generation',{skip:!process.env.ASTRA_FILES_PYTHON},async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  options.catalog=['gpt-6.3-astra','gpt-6.2-sol'].map(id=>({id,providerID:'openai',enabled:true,variants:id.endsWith('astra')?[{id:'max'}]:[],
    capabilities:{tools:true,input:['text','image'],output:['text']},limit:{context:128000,output:8192}}))
  options.providers=[{id:'openai'}]
  options.link={type:'credential',method:'oauth'}
  options.url='https://api.openai.com/v1/responses'
  const bytes=require('./phone-image.cjs')(),file=path.join(options.root,'page.png')
  let draws=0,seen=false
  globalThis.fixtureImage=({brief})=>{
    assert.equal(brief.composition,'Сова летит над рекой')
    draws++
    return {data:{image:bytes.toString('base64')},tokens:null}}
  t.after(()=>delete globalThis.fixtureImage)
  const order='Нарисуй картинку с совой через ChatGPT Images и сохрани как page.png.'
  options.answer=(c,prompt)=>{
    if(c.metadata.astraStage==='concept'){
      assert.equal(c.model.variant,'max')
      assert.equal(c.model.id,'gpt-6.3-astra')
      return JSON.stringify({style:'Акварель',pages:['Сова летит над рекой']})
    }
    seen=fs.readFileSync(file).equals(bytes)&&prompt.includes('существенные нарушения')
    return '{"verdict":"fail","defects":["Нет совы"]}'
  }
  const rejected=await run('art',order)
  assert.match(rejected,/Черновик.*\n.*page.png/,rejected)
  assert.match(rejected,/НЕ ПРИНЯТО/)
  assert(seen)
  assert.match(rejected,/рецензент отклонил/)
  assert.equal([...store.values()].find(x=>x?.delivery)?.state,'unverified')
  const before=fs.statSync(file).mtimeMs,permissions=[]
  options.permission=req=>permissions.push(req.action)
  options.history=[{type:'user',id:'message',text:order}]
  options.messageID='check'
  assert.match(await run('art','Astra: проверить'),/Черновик/)
  options.messageID='review'
  options.answer=()=>'{"verdict":"pass","defects":[]}'
  const answer=await run('art','Astra: рецензия page.png')
  assert.match(answer,/выполнено/,answer)
  assert.equal(draws,1)
  assert.equal(options.hits,3)
  assert(permissions.every(x=>x==='read'))
  assert.equal(fs.statSync(file).mtimeMs,before)
  assert.deepEqual(fs.readFileSync(file),bytes)
})
test('one Astra Max concept drives five distinct pages, and incomplete direction stops before drawing',{skip:!process.env.ASTRA_FILES_PYTHON},async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  options.catalog=['gpt-6.3-astra','gpt-6.2-sol'].map(id=>({id,providerID:'openai',enabled:true,variants:[{id:'max'},{id:'high'}],
    capabilities:{input:['text','image'],output:['text']},limit:{context:64000,output:8192}}))
  options.providers=[{id:'openai'}]
  options.link={type:'credential',method:'oauth'}
  options.url='https://api.openai.com/v1/responses'
  const pages=Array.from({length:5},(_,i)=>'Сюжет '+(i+1)),drawn=[]
  const image=require('./phone-image.cjs')().toString('base64')
  globalThis.fixtureImage=({brief,image:n,total})=>{
    drawn.push(brief.composition)
    assert.equal(brief.style,'Витраж')
    assert.equal(brief.composition,pages[n-1])
    assert.equal(total,5)
    return {data:{image},tokens:null}
  }
  t.after(()=>delete globalThis.fixtureImage)
  const order='Сделай 5 комиксов из 9 картинок про сову.'
  let valid=false
  options.answer=(c,prompt)=>{
    if(c.metadata.astraStage==='review'){
      assert.equal(c.model.id,'gpt-6.2-sol')
      assert(pages.every(page=>prompt.includes(page)))
      return JSON.stringify({verdict:'pass',defects:[],checks:pages.map((page,i)=>({id:i+1,ok:true,evidence:page+' про сову'}))})
    }
    assert.equal(c.metadata.astraStage,'concept')
    assert.equal(c.model.variant,'max')
    assert.equal(c.model.id,'gpt-6.3-astra')
    return JSON.stringify({style:'Витраж',pages:valid?pages:pages.slice(0,4)})
  }
  const plan=JSON.parse(await run('plan','Astra: маршрут '+order))
  assert.equal(plan.plannedCalls,7)
  assert.equal(options.hits,0)
  assert.match(await run('bad',order),/НЕ ПРИНЯТО/)
  assert.equal(options.hits,1)
  assert.equal(drawn.length,0)
  valid=true
  const result=await run('batch',order)
  assert.match(result,/выполнено.*astra Max.*ChatGPT Images/,result)
  assert.deepEqual(drawn,pages)
  const receipt=[...store.values()].find(x=>x?.state==='accepted'&&x.delivery)
  assert.equal(receipt.requests,7)
  assert.equal(receipt.selection.concept,'openai/gpt-6.3-astra#max')
  assert.equal(receipt.checkpoint.files.length,5)
  assert.equal(options.hits,3)
})
test('failed concept never falls through to implementation or a weaker author',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.catalog=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra'].map(id=>({id,providerID:'fixture',enabled:true,
    settings:{baseURL:'http://127.0.0.1:1/v1'},variants:[{id:'max'},{id:'high'}],capabilities:{tools:true,input:['text'],output:['text']},limit:{context:64000,output:8192}}))
  options.answer=()=> 'Не могу выполнить задачу.'
  const output=await run('website','Создай дизайн сайта и реализуй его в проекте.')
  assert.match(output,/НЕ ПРИНЯТО/)
  assert.deepEqual(options.log,[['gpt-6.3-astra','concept']])
  options.catalog=options.catalog.filter(c=>!c.id.includes('astra'))
  assert.match(await run('missing','Сочини шутку про енота'),/ASTRA_MAX_REQUIRED/)
  assert.equal(options.hits,1)
})
test('the 50-case command reaches the creative audit even without Astra and never prompts a model',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  const result=JSON.parse(await run('audit','Astra: самотест 50'))
  assert.equal(result.mode,'creative-audit')
  assert.equal(result.count,50)
  assert(result.rows.filter(x=>x.expectedCreative).every(x=>x.blocked))
  assert.equal(options.hits,0)
})

function legacyBatch(t){
  const app=fixture(t),{options,store}=app
  options.catalog=[{id:'gpt-6.2-sol',providerID:'openai',enabled:true,variants:[{id:'high'}],
    capabilities:{input:['text','image'],output:['text']},limit:{context:64000,output:8192}}]
  options.providers=[{id:'openai'}]
  options.link={type:'credential',method:'oauth'}
  options.url='https://api.openai.com/v1/responses'
  const order='Сделай 5 комиксов из 9 картинок про сову.'
  const prefix='astra-auto/v2/'+encodeURIComponent(options.root)+'/'
  const pointer=prefix+'latest/art',origin=prefix+'turn/art/order'
  const image=require('./phone-image.cjs')()
  const sha=require('node:crypto').createHash('sha256').update(image).digest('hex')
  const files=Array.from({length:5},(_,i)=>{
    const name='Astra-1234abcd-'+(i+1)+'.png',file=path.join(options.root,name)
    fs.writeFileSync(file,image)
    const s=fs.statSync(file,{bigint:true})
    return {name,stamp:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,sha].join(':')}
  })
  const {VERSION}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const checkpoint={objective:'order',requests:5,checked:false,mutations:5,files,stage:'execution',cause:'Проверка содержимого не завершилась.'}
  store.set(pointer,origin)
  store.set(origin,{delivery:true,version:VERSION,provider:'openai',state:'unverified',checkpoint,
    selection:{concept:null},trace:files.map(()=>({ref:'openai/ChatGPT Images',result:'image'}))})
  options.history=[{type:'user',id:'order',text:order}]
  options.messageID='retry'
  const permissions=[]
  options.permission=req=>permissions.push(req.action)
  const verdict=JSON.stringify({verdict:'pass',defects:[],checks:files.map((f,i)=>({id:i+1,ok:true,evidence:'9 кадров, сова ищет ключ '+(i+1)}))})
  options.answer=(c,prompt)=>{
    assert.equal(c.metadata.astraStage,'review')
    assert(prompt.includes(order))
    assert(files.every(f=>prompt.includes(f.name)))
    return verdict
  }
  return {...app,origin,pointer,files,permissions,verdict}
}
const pngTest={skip:!process.env.ASTRA_FILES_PYTHON}
test('legacy saved batch resumes only the visual review, binds all five outputs, survives another interrupted review',pngTest,async t=>{
  const {boot,store,options,origin,pointer,files,permissions}=legacyBatch(t)
  store.get(origin).version='2.1.0-rc.25'
  const run=await boot()
  options.messageID='inspect'
  assert.match(await run('art','Astra: проверить'),/Сверены только файлы/)
  assert.equal(options.hits,0)
  const seen=[]
  options.onFiles=items=>seen.push(items.length)
  const pass=options.answer
  options.answer=()=>'{"verdict":"pass","defects":[]}'
  options.messageID='partial'
  assert.match(await run('art','Astra: рецензия'),/НЕ ПРИНЯТО.*Astra: рецензия/)
  assert.equal(store.get(origin).state,'unverified')
  assert.equal(store.get(pointer),origin)
  options.answer=pass
  options.messageID='resume'
  const next=await boot()
  const out=await next('art','Продолжай')
  assert.match(out,/выполнено.*проверка gpt-6.2-sol/,out)
  assert.deepEqual(seen,[5,5])
  assert.equal(store.get(origin).recovery.turn,'resume')
  assert.equal(store.get(origin).state,'accepted')
  assert.equal(store.get(origin).checkpoint.checked,true)
  assert.deepEqual(store.get(origin).checkpoint.files,files)
  assert.equal(store.get(origin).checkpoint.mutations,5)
  assert.equal(store.get(origin.replace('/order','/resume')).checkpoint.mutations,0)
  options.history.push({type:'user',id:'resume',text:'Продолжай'})
  options.messageID='verified'
  assert.match(await next('art','Продолжай'),/сверены без повторной генерации/)
  options.messageID='verified-review'
  assert.match(await next('art','Astra: рецензия'),/сверены без повторной генерации/)
  assert(permissions.every(x=>x==='read'))
  assert.deepEqual(options.log,[['gpt-6.2-sol','review'],['gpt-6.2-sol','review']])
})
test('a partial set or changed PNG cannot be sent to a reviewer or regenerated',pngTest,async t=>{
  const {boot,options,files,permissions}=legacyBatch(t)
  const run=await boot(),last=files.pop()
  assert.match(await run('art','Astra: рецензия'),/Нет полного исходного комплекта/)
  files.push(last)
  options.messageID='changed'
  fs.appendFileSync(path.join(options.root,last.name),'changed')
  assert.match(await run('art','Продолжай'),/изменились или недоступны/)
  assert.equal(options.hits,0)
  assert(permissions.every(x=>x==='read'))
})
test('a stale saved batch cannot be accepted after review, reviewer veto has an actionable reason',pngTest,async t=>{
  const {boot,options,store,origin,files,verdict}=legacyBatch(t)
  const run=await boot()
  options.answer=()=>'{"verdict":"fail","defects":["На странице 3 восемь кадров."]}'
  const veto=await run('art','Astra: рецензия')
  assert.match(veto,/НЕ ПРИНЯТО.*странице 3/)
  assert.equal(store.get(origin).state,'unverified')
  options.messageID='after-veto'
  assert.match(await run('art','Продолжай'),/Черновик/)
  assert.equal(options.hits,1)
  options.messageID='race'
  options.answer=()=>{
    fs.appendFileSync(path.join(options.root,files[0].name),'stale')
    return verdict
  }
  const stale=await run('art','Astra: рецензия')
  assert.match(stale,/изменились или недоступны после рецензии/,stale)
  assert.equal(store.get(origin).state,'unverified')
})

test('task bill follows the actual chat, skips diagnostic prompts, survives restart and resets for a new task',async t=>{
  const {boot,store,options}=fixture(t),run=await boot()
  const original=await run('spend','Переведи: house')
  assert.match(original,/Astra Auto · выполнено · fixture 8 ток\. \(100%\)$/)
  options.history=[{type:'user',id:'message',text:'Переведи: house'},{type:'user',id:'check',text:'Astra: самотест'}]
  options.messageID='tokens'
  const reload=await boot()
  assert.match(await reload('spend','Astra: токены'),/fixture 8 ток\. \(100%\)$/)
  assert.equal(options.hits,1)
  assert.doesNotMatch(await reload('different-chat','Astra: tokens'),/fixture|100%/)
  options.messageID='new'
  assert.match(await reload('spend','Новая задача: переведи: home'),/fixture 8 ток\. \(100%\)$/)
  assert.equal(options.hits,2)
  assert.equal([...store.values()].filter(r=>r?.tokenBill).length,2)
})
test('legacy image batch and review are linked by turn ID in the same project only',async t=>{
  const {boot,store,options,origin}=legacyBatch(t)
  store.get(origin).usage=' · openai/ChatGPT Images ×5 · токены: вход 4000, выход 500, рассуждение 0, кэш чтение/запись 700/0'
  const retry={retryOf:'order',checkpoint:{stage:'review'},usage:' · openai/gpt-6.2-sol#high ×1 · токены: вход 400, выход 90, рассуждение 10, кэш чтение/запись 0/0'}
  store.set(origin.replace('/order','/review'),retry)
  options.history.push({type:'user',id:'review',text:'Astra: рецензия'})
  options.messageID='spend'
  const run=await boot()
  assert.match(await run('art','Astra: токены'),/5 000 ток.*ChatGPT Images 4 500 \(90%\).*проверка gpt-6.2-sol 500 \(10%\).*5 700/)
  retry.retryOf='another/session/order'
  options.messageID='again'
  assert.match(await run('art','Astra: токены'),/неполный/)
  assert.equal(options.hits,0)
})
test('numeric answers stay machine-readable and a zero-token local calculation supersedes a paid answer',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  options.answer=()=>'4'
  const first='Подтверди значение четыре, только число'
  assert.equal(await run('numbers',first),'4')
  assert.equal(options.hits,1)
  options.history=[{type:'user',id:'message',text:first}]
  options.messageID='receipt'
  assert.match(await run('numbers','Astra: токены'),/fixture 8 ток\. \(100%\)$/)
  const next='Вычисли 2+2'
  options.history.push({type:'user',id:'receipt',text:'Astra: токены'})
  options.messageID='local'
  assert.equal(await run('numbers',next),'4')
  options.history.push({type:'user',id:'local',text:next})
  options.messageID='after-local'
  assert.equal(await run('numbers','Astra: токены'),'Astra Auto · за задачу · 0 ток.')
  assert.equal(options.hits,1)
})
test('a reviewed code-only answer stays one fenced block, usage is still available and verified',async t=>{
  const {boot,options}=fixture(t)
  options.catalog=['gpt-6.2-sol','gpt-6.1-sol'].map(id=>({id,providerID:'fixture',enabled:true,variants:[{id:'high'}],
    settings:{baseURL:'http://127.0.0.1:1/v1'},capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}))
  const answer=['```js','function count(s) { return s.length }','```'].join('\n')
  const ask='Напиши JavaScript функцию count(s) для длины строки в единицах UTF-16 за время O(1). Верни только один блок кода. Без инструментов, не создавай файлы.'
  options.answer=(c,prompt)=>{
    if(c.metadata.astraStage!=='review')return answer
    assert.match(prompt,/асимптотику/)
    return JSON.stringify({verdict:'pass',defects:[],basis:[
      {quote:'s.length',reason:'Для пустой строки значение длины равно нулю.'},
      {quote:'function count(s)',reason:'Нет цикла, чтение свойства имеет постоянную сложность.'}]})
  }
  const run=await boot()
  assert.equal(await run('block',ask),answer)
  assert.equal(options.hits,2)
  options.history=[{type:'user',id:'message',text:ask}]
  options.messageID='usage'
  assert.match(await run('block','Astra: токены'),/16 ток.*50%.*50%/)
  assert.equal(options.hits,2)
})

function depthFixture(options){
  options.catalog=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({
    id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
    variants:['medium','high','max'].map(id=>({id})),capabilities:{input:['text'],output:['text']},limit:{context:64000,output:8192}}))
  options.answer=c=>c.metadata.astraStage==='review'?'{"verdict":"pass","defects":[]}':'Белая линия'
}
const names=['кофейни','отеля','галереи','студии керамики','кондитерской','пекарни','цветочного магазина'].map(x=>'Придумай название для '+x)
test('optional review learns across sessions, audits every third answer, and resets on direct correction',async t=>{
  const {boot,store,options}=fixture(t),run=await boot()
  depthFixture(options)
  for(const [i,q]of names.slice(0,3).entries())assert.match(await run('n'+i,q),/выполнено/)
  assert.equal(options.hits,6)
  const reload=await boot(),probe=async(key,q)=>JSON.parse(await reload(key,'Astra: маршрут '+q))
  const plan=await probe('p',names[3])
  assert.equal(plan.reviewDepth?.mode,'local',JSON.stringify(plan))
  assert.equal(plan.plannedCalls,1)
  assert.match(plan.fallbackReview,/sol/)
  assert.equal(options.hits,6)
  for(const n of [3,4])assert.match(await reload('n'+n,names[n]),/выполнено/)
  assert.equal(options.hits,8)
  assert.equal((await probe('audit',names[5])).reviewDepth.mode,'audit')
  assert.match(await reload('n5',names[5]),/выполнено/)
  assert.equal(options.hits,10)
  const stats=JSON.parse(await reload('stats','Astra: эффективность json'))
  assert.equal(stats.summary.total.optionalLocal,2)
  assert.equal(stats.summary.total.reviewedFirstPass,4)
  assert.equal((await probe('eligible',names[6])).reviewDepth.mode,'local')
  options.history=[{type:'user',text:names[5],id:'message',files:[]},{type:'assistant',id:'done',content:[{type:'text',text:'Белая линия'}]}]
  options.messageID='correction'
  await reload('n5','Нет, неправильно. Переделай.')
  options.history=[]
  assert.equal((await probe('withdraw',names[6])).reviewDepth.mode,'strict')
  const history=JSON.stringify([...store.entries()].find(([k])=>k.endsWith('/samples'))[1])
  assert.doesNotMatch(history,/Белая линия|кофейни|отеля|fixture|gpt-6|Переделай/)
})
test('unusual answer never receives automatic local clearance and optional history does not affect a review request',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  depthFixture(options)
  for(const [i,q]of names.slice(0,3).entries())await run('train'+i,q)
  options.answer=c=>c.metadata.astraStage==='review'?'{"verdict":"pass","defects":[]}':'Белая линия\nНабережная'
  await run('shape',names[4])
  assert.equal(options.hits,8)
  await run('explicit',names[5]+'. Нужна независимая рецензия.')
  assert.equal(options.hits,10)
})

test('the design reviewer receives the actual order and final price, never a private placeholder',async t=>{
  const {boot,options}=fixture(t),run=await boot()
  depthFixture(options)
  const brief=`Придумай мини-выставку моих фотографий о лодках за поворотом.
После буквы указаны ширина рамы в см и полная цена в тысячах рублей.
R 55 15 — лодка
K 65 23 — волна
L 50 10 — дождь
Выбери три разных работы до 48 тысяч включительно. На стене I длиной 190 см размести две, на стене II длиной 124 см одну. Между соседними рамами ровно 10 см, группа на каждой стене строго по центру, у каждого края не менее 30 см. Центры на высоте 150 см. Укажи координаты центров в см от начала своей стены по ходу движения.
Только текст, без инструментов и файлов.`
  const calls=[]
  options.answer=(c,prompt)=>{
    calls.push(prompt)
    if(c.metadata.astraStage!=='review')return 'Капля.\n[[LAYOUT KR/L]]\nВолна переходит в дождь.'
    return JSON.stringify({verdict:'pass',defects:[],basis:[
      {quote:'Поля по 30 см',reason:'После вычитания ширин и зазора остаётся ровно 60 см.'},
      {quote:'Волна переходит в дождь',reason:'Вода связывает лодку с дождём за углом.'}]})
  }
  const answer=await run('gallery',brief)
  assert.match(calls[0],/\[\[LAYOUT /)
  assert.ok(calls[0].endsWith(brief))
  assert.equal(calls.length,2,answer)
  const data=JSON.parse(calls[1].split('\n').at(-1))
  assert.equal(data.task,brief)
  assert.doesNotMatch(calls[1]+answer,/LAYOUT/)
  assert.match(data.answer,/K — 62,5, R — 132,5/)
  assert.match(data.answer,/48 000 ₽/)
  assert.ok(answer.startsWith(data.answer),answer)
  assert.match(answer,/выполнено/)
  assert.deepEqual(options.log,[['gpt-6.3-astra','execution'],['gpt-6.2-sol','review']])
  // A malformed selection is never published or granted a pass.
  options.answer=()=>'Капля.\n[[LAYOUT KR/R]]'
  const invalid=await run('gallery-bad',brief)
  assert.doesNotMatch(invalid,/LAYOUT|выполнено|48 000/)
  assert.match(invalid,/НЕ ПРИНЯТО/)
  assert.equal(options.log.length,4)
  assert.ok(options.log.slice(2).every(([id,stage])=>id==='gpt-6.3-astra'&&stage==='execution'))
})

test('Pro examples are private, audited after two uses, and never replace explicit review',async t=>{
  const {boot,store,options}=fixture(t),run=await boot()
  depthFixture(options)
  const brief='Напиши на JavaScript функцию total(items) для суммы массива целых чисел. Время O(n), вход не меняй. Верни только один блок кода. Без инструментов, не создавай файлы.'
  const source='~~~js\nfunction total(items) { let sum = 0; for (const n of items) sum += n; return sum; }\n~~~'
  const proof='\nASTRA_CASES=[[[[]],0],[[[5]],5],[[[2,3,-2]],3]]'
  const prompts=[]
  let bad=false
  options.answer=(c,prompt)=>{
    prompts.push(prompt)
    if(c.metadata.astraStage==='review')return JSON.stringify({verdict:'pass',defects:[],basis:[
      {quote:'sum += n',reason:'Значения 2, 3 и минус 2 дают сумму 3.'},
      {quote:'for (const n of items)',reason:'Один проход по массиву требует линейного времени.'}]})
    return source+(prompt.includes('ASTRA_CASES')?(bad?proof.replace(']],3]',']],4]'):proof):'')
  }
  const plan=JSON.parse(await run('p','Astra: маршрут '+brief))
  assert.equal(plan.reviewDepth?.pro,'examples')
  assert.equal(plan.plannedCalls,1)
  assert.ok(plan.fallbackReview)
  for(const id of ['one','two']){
    const out=await run(id,brief)
    assert.equal(out,source)
    assert.ok(prompts.at(-1).endsWith(brief))
  }
  assert.equal(options.hits,2)
  const receipt=[...store.values()].find(x=>x.proReview)
  assert.deepEqual(receipt.proReview,{kind:'examples',checks:3})
  assert.equal(receipt.selection.review,false)
  assert.equal(receipt.requests,1)
  assert.doesNotMatch(JSON.stringify(receipt),/ASTRA_CASES/)
  assert.equal(JSON.parse(await run('p2','Astra: маршрут '+brief)).reviewDepth.mode,'audit')
  assert.equal(await run('audit',brief),source)
  assert.equal(options.hits,4)
  assert.doesNotMatch(prompts.at(-1),/ASTRA_CASES/)
  bad=true
  assert.equal(await run('bad',brief),source)
  assert.equal(options.hits,6)
  assert.match(prompts.at(-2),/ASTRA_CASES/)
  const data=JSON.parse(prompts.at(-1).split('\n').at(-1))
  assert.deepEqual(data,{task:brief,answer:source})
  bad=false
  assert.equal(await run('explicit',brief+' Нужна независимая рецензия.'),source)
  assert.equal(options.hits,8)
  assert.doesNotMatch(prompts.at(-2),/ASTRA_CASES/)
})
function libraryAttempt(t){
  const app=fixture(t),{options,store}=app
  const prefix='astra-auto/v2/'+encodeURIComponent(options.root)+'/'
  const pointer=prefix+'latest/book',origin=prefix+'turn/book/order'
  const order='Создай файл index.html в проекте. Открой медиатеку Apple Photos. Не изменяй внешность людей. Разрешено использовать интернет для установки библиотек. Готовый сайт должен работать без интернета.'
  const checkpoint={objective:'order',requests:1,mutations:0,shellCount:0,files:[],stage:'execution',worker:'old-worker',model:'fixture/gpt-6.2-sol#high',cause:'отказ (external_directory)'}
  const model={providerID:'fixture',id:'gpt-6.2-sol',variant:'high'}
  const denied={type:'tool',name:'read',executed:false,state:{status:'error',input:{path:'/not-local'},error:{type:'permission.rejected',message:'Permission denied: external_directory'}}}
  const worker={info:{location:{directory:options.root},metadata:{astraAuto:true,astraAutoParent:'book',astraAutoTurn:'order',astraStage:'execution'}},log:[
    {type:'user',text:'Выполни последнюю задачу с учётом ограничений [noNetwork,noWrite,independent].\n'+JSON.stringify([{role:'user',text:order}])},
    {type:'assistant',content:[denied],finish:'stop',model},{type:'idle',outcome:'succeeded'}
  ]}
  options.archive=new Map([['old-worker',worker]])
  options.catalog=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({
    id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
    variants:['medium','high','xhigh','max'].map(id=>({id})),capabilities:{tools:true,input:['text','image'],output:['text']},limit:{context:256000,output:8192}}))
  store.set(pointer,origin)
  store.set(origin,{provider:'fixture',state:'unverified',checkpoint})
  options.history=[{type:'user',id:'order',text:order},{type:'assistant',id:'failure',content:[{type:'text',text:'[noWrite] устаревшее ограничение'}]}]
  options.messageID='retry'
  return {...app,order,worker,checkpoint,denied}
}
test('a private library task can continue project work after a verified read-only external rejection',async t=>{
  const {boot,options,order}=libraryAttempt(t),run=await boot()
  const seen=[]
  options.answer=(child,prompt)=>{
    seen.push({permissions:child.permissions,prompt})
    return 'Доступ к снимкам не получен. Нужен локальный выбор.'
  }
  await run('book','Продолжай')
  assert(seen.length>0)
  assert(seen[0].prompt.includes(order))
  assert.doesNotMatch(seen[0].prompt,/noWrite|noNetwork|устаревшее ограничение/)
  assert.match(seen[0].prompt,/только чтение и поиск/)
  assert(seen[0].permissions.some(p=>p.action==='external_directory'&&p.effect==='deny'))
  assert(!seen[0].permissions.some(p=>['write','edit','shell'].includes(p.action)&&p.effect==='deny'))
})
test('no replay for any mutation, mismatched source, non-discovery tool, incomplete receipt or inspection',async t=>{
  for(const reason of ['write','shellCount','shell','missing','changed','foreign','blocked','inspect']){
    const {boot,options,worker,denied,checkpoint}=libraryAttempt(t),run=await boot()
    if(reason==='write')checkpoint.mutations=1
    if(reason==='shellCount')checkpoint.shellCount=1
    if(reason==='shell')worker.log[1].content.push({...denied,name:'shell'})
    if(reason==='missing')worker.log.pop()
    if(reason==='changed')worker.log[0].text='different brief'
    if(reason==='foreign')worker.info.metadata.astraAutoTurn='foreign'
    if(reason==='blocked')options.history[0].text+=' Не меняй файлы.'
    await run('book',reason==='inspect'?'Astra: проверить':'Продолжай')
    assert.equal(options.hits,0,reason)
  }
})
test('private library attachments are refused before contacting any model',async t=>{
  const {boot,options,order}=libraryAttempt(t),run=await boot()
  options.history=[]
  const answer=await run('other',order,[{uri:'data:image/png;base64,AA==',name:'personal.png'}])
  assert.match(answer,/не отправлены моделям/)
  assert.equal(options.hits,0)
})
test('private photo preview strips unintended binary or embedded media, preserving code and policy denials',async t=>{
  const {boot,options,order}=libraryAttempt(t),run=await boot()
  options.history=[]
  let checked
  options.beforeSend=async req=>{
    const messages=[{role:'tool',content:[
      {type:'tool-result',result:{type:'content',value:[{type:'file',data:'SECRET-MEDIA'}]}},
      {type:'tool-result',result:{type:'text',value:'<img src="data:image/jpeg;base64,SECRET-IMAGE">'}},
      {type:'tool-result',result:{type:'text',value:'index.html created'}}]}]
    const ctx={...req,messages,options:{},tools:{shell:{},read:{},question:{}},system:[]}
    await options.hooks.context(ctx)
    const permission={sessionID:req.sessionID,effect:'deny',action:'shell',resources:['test']}
    await options.hooks.evaluate(permission)
    checked={messages:JSON.stringify(ctx.messages),question:!!ctx.tools.question,denied:permission.effect==='deny'}
  }
  await run('new',order)
  assert(checked?.denied&&!checked.question)
  assert.match(checked.messages,/index.html created/)
  assert.doesNotMatch(checked.messages,/SECRET-/)
})
const hashOf=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex')
function timedLibrary(t){
  const app=libraryAttempt(t),{options,worker,checkpoint,store}=app
  const prefix='astra-auto/v2/'+encodeURIComponent(options.root)+'/turn/book/'
  const prior=store.get(prefix+'order')
  prior.state='cancelled';prior.selection={kind:'code'};prior.at=Date.now()-10000
  const goal='Исправь код в проекте и собери файл out/index.html с помощью node. Открой медиатеку Apple Photos. Разрешено использовать интернет для установки библиотек.'
  worker.log[0].text=JSON.stringify([{role:'user',text:goal}])
  options.history[0].text=goal
  const input='source.html',file=path.join(options.root,input)
  fs.writeFileSync(file,'source')
  const {dev,ino,size,mtimeNs,ctimeNs}=fs.statSync(file,{bigint:true})
  const stamp=[dev,ino,size,mtimeNs,ctimeNs,hashOf('source')].join(':')
  Object.assign(checkpoint,{requests:2,cause:'тайм-аут 600 с',risk:true,maxTaskRequests:12,
    files:[{name:input,stamp}],mutations:1})
  const model=worker.log[1].model
  worker.log.splice(1,2,{type:'assistant',id:'saved',finish:'tool-calls',model,content:[
    {type:'tool',name:'write',state:{status:'completed',input:{filePath:input,content:'source'}}}],
    tokens:{input:400,output:12,reasoning:2,cache:{read:5,write:0}}},
    {type:'assistant',id:'interrupted',finish:'error',model,error:{type:'aborted'},content:[
      {type:'tool',name:'patch',state:{status:'error',input:{},error:{type:'aborted'}}}]},
    {type:'idle',outcome:'interrupted'})
  fs.mkdirSync(path.join(options.root,'scripts'))
  const script=path.join(options.root,'scripts/final.cjs')
  fs.writeFileSync(script,'// local entry')
  prior.tokenBill={complete:false,rows:[]}
  prior.usage=' · '+checkpoint.model+' (запрошена) ×2 · токены: нет полных данных'
  return {...app,file,prior,prefix,script,q:'Продолжай\nЛокальная сборка: node scripts/final.cjs'}
}
test('interrupted local assembly is bound to the task, confirmed files, and a single new entry',async t=>{
  const {boot,options,q,prefix,store}=timedLibrary(t),run=await boot()
  const executed=[]
  options.beforeSend=async req=>{
    const hooks=options.hooks,context={...req,messages:[],options:{},tools:{shell:{},read:{},patch:{}},system:[]}
    await hooks.context(context)
    executed.push(Object.keys(context.tools))
    const read={...req,tool:'read',input:{path:'scripts/final.cjs'}}
    const shell={...req,tool:'shell',input:{command:'node scripts/final.cjs'}}
    await assert.rejects(hooks['execute.before']({...read,input:{path:'someone.jpg'}}))
    await hooks['execute.before'](read)
    await hooks['execute.after']({...read,status:'completed',result:{content:'// local entry'}})
    await assert.rejects(hooks['execute.before']({...shell,input:{command:'node scripts/final.cjs; echo again'}}))
    await hooks['execute.before'](shell)
    await assert.rejects(hooks['execute.before'](shell))
    executed.push('single')
  }
  await run('book',q)
  assert.deepEqual(executed,[['read'],'single'])
  const next=store.get(prefix+'retry')
  assert.equal(next.tokenBill.complete,false)
  assert.equal(next.tokenBill.rows.reduce((n,r)=>n+r.tokens,0),422)
  assert.equal(next.checkpoint.shellCount,1)
  assert.notEqual(next.state,'accepted')
})
test('changed or ambiguous saved operations cannot reopen an interrupted local build',async t=>{
  for(const reason of ['edited','cross','aborted','stop','old','missing','ordinary','denied']){
    const {boot,options,worker,checkpoint,file,q,prior,script}=timedLibrary(t),run=await boot()
    if(reason==='edited')fs.appendFileSync(file,'new')
    if(reason==='cross')worker.info.metadata.astraAutoParent='other'
    if(reason==='aborted')worker.log[2].content[0].state.input={patchText:'uncertain'}
    if(reason==='stop')checkpoint.cause='Остановлено пользователем'
    if(reason==='old')prior.at=Date.now()+10000
    if(reason==='missing')fs.unlinkSync(script)
    if(reason==='denied')options.permission=async()=>{throw Error('denied')}
    await run('book',reason==='ordinary'?'Продолжай':q)
    assert.equal(options.hits,0,reason)
  }
})
test('an aborted assistant keeps earlier metered usage without becoming a complete benchmark',async t=>{
  const {boot,options}=timedLibrary(t),run=await boot()
  const answer=await run('book','Astra: токены')
  assert.match(answer,/неполный.*414 ток\..*кэш \+5/)
  assert.equal(options.hits,0)
})
test('all writable workers get patch limits and a smaller follow-up after parser rejection',async t=>{
  const {boot,options,order}=libraryAttempt(t),run=await boot()
  options.history=[]
  let hint
  options.beforeSend=async req=>{
    const context={...req,messages:[{role:'tool',content:[{type:'tool-result',result:{type:'text',
      value:"The last line of the patch must be '*** End Patch'"}}]}],tools:{patch:{}},system:[],options:{}}
    await options.hooks.context(context)
    if(context.tools.patch)hint=JSON.stringify(context.system)
  }
  await run('fresh',order)
  assert.match(hint,/500 токенов.*End Patch/)
})
test('pinned stage checks freshness and scope, discloses only metrics and keeps the full task for review',async t=>{
  for(const reason of ['ok','changed','wrong pin','invalid digest']){
    const {boot,options,script,store,q,prefix}=timedLibrary(t),run=await boot()
    const prompts=[]
    options.answer=(c,prompt)=>{
      prompts.push(prompt)
      if(c.metadata.astraStage==='review'){
        if(reason==='changed')fs.appendFileSync(path.join(options.root,'out/index.html'),'replacement')
        return JSON.stringify({verdict:'pass',defects:[],checks:['файл out/index.html указан','книга содержит десять фотографий','вывод не заявляет просмотра','автономность не измерялась'].map((evidence,i)=>({id:i+1,ok:true,evidence}))})
      }
      return 'Файл out/index.html собран на устройстве. Включено десять фотографий.'
    }
    const input={command:'node scripts/final.cjs'}
    options.beforeSend=async req=>{
      if(prompts.length!==1)return
      const hooks=options.hooks,read={...req,tool:'read',input:{path:'scripts/final.cjs'}}
      await hooks['execute.before'](read)
      await hooks['execute.after']({...read,status:'completed',result:{content:'// local entry'}})
      await hooks['execute.before']({...req,tool:'shell',input})
      const html='<!doctype html><title>PRIVATE</title>'+'.'.repeat(250)
      fs.mkdirSync(path.join(options.root,'out'))
      fs.writeFileSync(path.join(options.root,'out/index.html'),html)
      fs.writeFileSync(script+'.receipt.json',JSON.stringify({files:[{path:'out/index.html',sha256:hashOf(reason==='invalid digest'?'x':html)}],checks:{selected:10,extra:'SECRET'}}))
    }
    options.onWait=async child=>{
      if(child.metadata.astraStage==='review')return
      child.log[1].content.unshift({type:'tool',name:'shell',state:{status:'completed',input,metadata:{exit:0},content:[]}})
    }
    const answer=await run('book',q+'\nSHA-256: '+hashOf(reason==='wrong pin'?'other':fs.readFileSync(script)))
    assert.equal(prompts.length,reason==='wrong pin'?0:reason==='invalid digest'?1:2,answer)
    if(prompts.length>1){
      assert(prompts[1].includes(options.history[0].text))
      assert.match(prompts[1],/"selected":10/)
      assert.doesNotMatch(prompts.join('\n'),/SECRET|PRIVATE/)
    }
    if(reason==='ok')assert.match(answer,/файлы сверены/)
    else assert.doesNotMatch(answer,/файлы сверены/)
    assert.notEqual(store.get(prefix+'retry')?.state,'accepted')
  }
})
test('a completed native audit resumes only independent review and never leaks private pages or logs',async t=>{
  for(const reason of ['ok','changed','digest','route','veto','bad total','missing','prior chat','incomplete','unrelated']){
    const {boot,worker,prior,options,script,prefix,store}=timedLibrary(t),run=await boot()
    const c=prior.checkpoint
    Object.assign(prior,{state:'unverified'})
    Object.assign(c,{model:'fixture/gpt-6.2-sol#high',workerAlias:'gpt-6.2-sol',budget:8,ready:true,mutations:0})
    worker.info.model=worker.log[1].model
    if(reason==='prior chat')worker.info.metadata.astraAutoParent='other'
    if(reason==='route')c.model='fixture/other#high'
    fs.mkdirSync(path.join(options.root,'out'))
    const body='<!doctype html>PRIVATE'+'.'.repeat(250)
    const file=path.join(options.root,'out/index.html')
    fs.writeFileSync(file,body)
    const proof=JSON.stringify({files:[{path:reason==='unrelated'?'out/other.html':'out/index.html',sha256:hashOf(body)}],
      checks:{found:10,selected:reason==='bad total'?9:8,main:6,gallery:2,product:3,chromeWidths:7,webkitWidths:6,
        offline:true,reset:true,viewer:true,opened:true,extra:'SECRET'}})
    if(reason!=='missing')fs.writeFileSync(script+'.receipt.json',proof)
    options.history.push({type:'shell',id:'s',time:{created:Date.now()},status:'exited',exit:reason==='incomplete'?1:0,
      command:'node scripts/final.cjs',output:{output:'Astra local receipt '+hashOf(reason==='digest'?'wrong':proof)+'\nSECRET',truncated:false}})
    const prompts=[]
    options.answer=(child,prompt)=>{
      prompts.push(prompt)
      if(reason==='changed')fs.appendFileSync(file,'edited')
      return reason==='veto'?'{"verdict":"fail","defects":["inconsistent totals"]}':'{"verdict":"pass","defects":[]}'
    }
    const answer=await run('book','Продолжай')
    const approved=store.get(prefix+'retry')
    assert.equal(prompts.length,['ok','changed','veto'].includes(reason)?1:0,reason+' '+answer)
    assert.doesNotMatch(prompts.join(''),/SECRET|PRIVATE|scripts\/final|out\/index/)
    if(reason==='ok'){
      assert.match(answer,/файлы сверены/)
      assert.equal(approved.localAudit.shell,'s')
      assert.equal(approved.checkpoint.mutations,0)
      assert.equal(options.log[0][1],'review')
    }else assert(!approved?.localAudit)
  }
})
test('a plain continuation resumes confirmed project edits but not an ambiguous shell or user stop',async t=>{
  for(const reason of ['ok','shell','stop','changed']){
    const {boot,worker,prior,options,file}=timedLibrary(t),run=await boot()
    const task='Исправь код в проекте и собери файл out/index.html с помощью node.'
    options.history[0].text=task
    worker.log[0].text=JSON.stringify([{role:'user',text:task}])
    prior.checkpoint.risk=false
    if(reason==='shell'){
      worker.log[1].content.push({type:'tool',name:'shell',state:{status:'completed',input:{command:'node start'},metadata:{status:'running',shellID:'sh_123'}}})
      prior.checkpoint.shellCount=1
      prior.checkpoint.mutations++
    }
    if(reason==='stop')prior.checkpoint.cause='Остановлено пользователем'
    if(reason==='changed')fs.appendFileSync(file,'edited')
    const prompts=[]
    options.answer=(c,prompt)=>{prompts.push(prompt);return 'Нужен доступ к проекту.'}
    await run('book','Продолжай')
    if(reason==='ok'){
      assert(prompts[0]?.includes(task))
      assert.match(prompts[0],/Исходники сверены.*source.html/)
      assert.doesNotMatch(prompts[0],/устаревшее ограничение/)
    }else assert.equal(prompts.length,0,reason)
  }
})
test('new metering includes known steps of an incomplete worker only once after the next request fails',async t=>{
  const {boot,options,store}=fixture(t),run=await boot()
  options.onWait=async child=>{
    const a=child.log[1]
    child.log.splice(2,0,{type:'assistant',id:'aborted',model:child.model,finish:'error',error:{type:'aborted'},content:[]})
    a.tokens={input:17,output:3,reasoning:1,cache:{read:23,write:0}}
    child.log.at(-1).outcome='interrupted'
  }
  options.beforeSend=async req=>{
    await options.hooks['http.request']({...req})
  }
  await run('billing','Переведи: house')
  const result=store.get('astra-auto/v2/'+encodeURIComponent(options.root)+'/turn/billing/message')
  assert.equal(result.tokenBill.complete,false)
  assert.equal(result.tokenBill.rows[0].tokens,21)
  assert.equal(result.tokenBill.rows[0].cache,23)
  assert.equal(result.state,'unverified')
})

test('orphaned design feedback recovers the delivered page on the original connection without replay',async t=>{
  const {boot,store,options}=libraryAttempt(t),run=await boot()
  const prefix='astra-auto/v2/'+encodeURIComponent(options.root)+'/'
  const note='новогодняя должна быть как открыта'
  const lost='Вы имеете в виду другую страницу? Если да, уточните, какую страницу нужно изменить, и пришлите файл.'
  const link='winter/card.html'
  const order='Создай сайт в index.html. Без shell. Не читай личные фотографии.'
  const old=prefix+'turn/book/order',wrong=prefix+'turn/book/feedback'
  store.set(old,{provider:'fixture',state:'accepted',outcome:'файлы сверены'})
  store.set(wrong,{provider:'other',state:'accepted',outcome:'выполнено',requests:1,
    checkpoint:{objective:'feedback',needsActions:false,mutations:0,worker:'stray'}})
  store.set(prefix+'latest/book',wrong)
  options.history=[{type:'user',id:'order',text:order},
    {type:'assistant',id:'saved',content:[{type:'text',text:'Новогодняя страница [открыть](./'+link+')'}]},
    {type:'user',id:'feedback',text:note},
    {type:'assistant',id:'lost',content:[{type:'text',text:lost+'\n\nAstra Auto · выполнено · amazon/ergo-1.0'}]}]
  const stray={info:{location:{directory:options.root},metadata:{astraAuto:true,astraAutoParent:'book',astraAutoTurn:'feedback'}},
    log:[{type:'user',text:note},{type:'assistant',content:[{type:'text',text:lost}]}]}
  options.archive.set('stray',stray)
  const seen=[]
  options.answer=(child,prompt)=>{seen.push({prompt,child});return lost}
  const out=await run('book','Да, как открытка')
  assert.equal(seen.length,1,out)
  const {child,prompt}=seen[0]
  assert.equal(child.model.providerID,'fixture')
  assert.equal(child.model.variant,'max')
  for(const s of [order,note,link,'Да, как открытка','noWrite'])assert(prompt.includes(s),s)
  assert(!prompt.includes(lost))
  assert.doesNotMatch(out,/· выполнено/)
  assert.match(out,/требуется уточнение/)
  assert.notEqual(store.get(prefix+'turn/book/retry').state,'accepted')
  // An unrelated genuine reply cannot be ignored to bypass route isolation.
  stray.log[0].text='Другой запрос'
  options.messageID='blocked'
  await run('book','Да, как открытка')
  assert.equal(seen.length,1)
})

test('design discussion and its reviewer agree on no write, including a private album',async t=>{
  for(const isPrivate of [false,true]){
    const {boot,store,options}=libraryAttempt(t),run=await boot()
    const prefix='astra-auto/v2/'+encodeURIComponent(options.root)+'/'
    const text='Создай сайт в winter.html. Новогодняя страница.'+(isPrivate?' Используй медиатеку Apple Photos.':'')
    const prompts=[]
    options.history=[{type:'user',id:'order',text},{type:'assistant',id:'saved',content:[{type:'text',text:'Готова [страница](./winter.html)'}]}]
    store.set(prefix+'turn/book/order',{provider:'fixture',state:'accepted',outcome:'файлы сверены'})
    options.answer=(child,prompt)=>{
      prompts.push(prompt)
      return child.metadata.astraStage==='review'?'{"verdict":"pass","defects":[]}':
        'Для winter.html предлагаю оформить обложку в виде открытки с веточкой ели на плотной кремовой бумаге.'
    }
    const answer=await run('book','новогодняя должна быть как открыта')
    assert.equal(prompts.length,2,answer)
    assert.match(prompts[0],/noWrite/)
    assert.match(prompts[1],/Инструменты и запись отключены/)
    assert.match(prompts[1],/Отклоняй заявления/)
    assert.match(answer,/· вариант оформления/)
    assert.doesNotMatch(answer,/· выполнено|НЕ ПРИНЯТО/)
    const turn=store.get(prefix+'turn/book/retry')
    assert.equal(turn.checkpoint.mutations,0)
    assert.equal(turn.outcome,'вариант оформления')
    assert.equal(turn.checkpoint.objective,'order')
  }
})

test('absolute patch proof reaches the first reviewer, then every file is rechecked even after pass',async t=>{
  for(const changed of [null,'orders.csv','result.json']){
    const {boot,store,options}=fixture(t),run=await boot()
    options.catalog=['gpt-6.2-sol','gpt-6.1-sol'].map(id=>({
      id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
      variants:['high','xhigh'].map(id=>({id})),capabilities:{tools:true,input:['text'],output:['text']},
      limit:{context:128000,output:8192}}))
    const source=path.join(options.root,'orders.csv'),target=path.join(options.root,'result.json')
    const body=JSON.stringify({order:'A01',amount:42,note:'x'.repeat(220)})
    // The absolute-to-relative receipt was observed on macOS. Hosts using
    // drive letters still exercise the established relative patch protocol.
    const header=path.sep==='/'?target:path.basename(target)
    const csv='order,amount\nA01,42\n'
    fs.writeFileSync(source,csv)
    const tools=[]
    let packet
    options.answer=(child,prompt)=>{
      if(child.metadata.astraStage!=='review')return body
      packet=JSON.parse(prompt.split('\n').at(-1))
      if(changed)fs.appendFileSync(path.join(options.root,changed),' ')
      return '{"verdict":"pass","defects":[]}'
    }
    options.beforeSend=async req=>{
      if(packet)return
      const events=[
        ['read',{path:source},'Read file '+source+', lines 1-2\n1: order,amount\n2: A01,42'],
        ['patch',{patchText:'*** Begin Patch\n*** Add File: '+header+'\n+'+body+'\n*** End Patch\n'},
          'Success. Updated the following files:\nA result.json']
      ]
      for(const [tool,input,text] of events){
        const e={...req,tool,input,id:tool},content=[{type:'text',text}],metadata={truncated:false}
        await options.hooks['execute.before'](e)
        if(tool==='patch')fs.writeFileSync(target,body+'\n',{flag:'wx'})
        await options.hooks['execute.after']({...e,status:'completed',result:{content,metadata}})
        tools.push({type:'tool',name:tool,state:{status:'completed',input,metadata,content}})
      }
    }
    options.onWait=async child=>{
      if(child.metadata.astraStage==='execution')child.log[1].content.unshift(...tools)
    }
    const answer=await run('files','Сверь платежи. Прочти orders.csv и создай result.json. Нужна независимая проверка.')
    const row=store.get('astra-auto/v2/'+encodeURIComponent(options.root)+'/turn/files/message')
    assert.deepEqual(options.log.map(pair=>pair[1]),['execution','review'],answer)
    assert.deepEqual(packet.sourceFiles,[{path:'orders.csv',text:csv}],answer)
    assert.deepEqual(packet.observedFiles,[{path:'result.json',textFrom:'answer',suffix:'\n'}])
    assert.equal(packet.answer,body)
    assert.deepEqual(packet.steps[0].operations.map(z=>z.paths),[['orders.csv'],['result.json']])
    assert.equal(row.checkpoint.mutations,1)
    assert.equal(row.state,changed?'unverified':'accepted',answer)
  }
})

test('protected source reports require one new file, never spend a review on missing output',async t=>{
  for(const mode of ['existing','none','ok','vanished','concurrent','retry']){
    const {boot,store,options}=fixture(t),run=await boot()
    options.catalog=['gpt-6.2-sol','gpt-6.1-sol'].map(id=>({
      id,providerID:'fixture',enabled:true,settings:{baseURL:'http://127.0.0.1:1/v1'},
      variants:['high','xhigh'].map(id=>({id})),capabilities:{tools:true,input:['text'],output:['text']},
      limit:{context:128000,output:8192}}))
    const target=path.join(options.root,'result.json'),source=path.join(options.root,'source.csv')
    const body='{"total":7}',csv='total\n7\n'
    fs.writeFileSync(source,csv)
    if(mode==='existing')fs.writeFileSync(target,'original')
    if(mode==='retry'){
      fs.mkdirSync(path.join(options.root,'opencode'))
      fs.writeFileSync(path.join(options.root,'opencode','astra-auto-policy.json'),'{"discover":true,"maxRequests":24,"maxTaskRequests":72}')
    }
    let previous=[],tools=[],review=false,steps=0,denied=0
    options.answer=(child,prompt)=>{
      review=child.metadata.astraStage==='review'
      if(review)return '{"verdict":"pass","defects":[]}'
      steps++
      return body
    }
    options.beforeSend=async req=>{
      if(review)return
      const before=options.hooks['execute.before']
      const write={...req,id:'out',tool:'write',input:{path:target,content:body}}
      if(steps===1){
        tools=[{type:'tool',name:'read',state:{status:'completed',input:{path:source},
          metadata:{truncated:false},content:[{type:'text',text:'Read file '+source+', lines 1-2\n1: total\n2: 7'}]}}]
        if(mode==='none'||mode==='retry')return
      }else tools=[]
      await assert.rejects(before({...write,input:{path:source,content:body}}))
      await assert.rejects(before({...write,tool:'patch',input:{patchText:'*** Begin Patch\n*** Delete File: source.csv\n*** End Patch'}}))
      denied+=2
      if(mode==='concurrent'){
        const results=await Promise.allSettled([before(write),before({...write,id:'duplicate'})])
        assert.equal(results.filter(x=>x.status==='fulfilled').length,1)
        denied++
      }else await before(write)
      fs.writeFileSync(target,body,{flag:'wx'})
      const content=[{type:'text',text:'Wrote file.'}]
      await options.hooks['execute.after']({...write,status:'completed',result:{content,metadata:{}}})
      tools.push({type:'tool',name:'write',state:{status:'completed',input:write.input,content}})
      if(mode==='vanished')fs.unlinkSync(target)
    }
    options.onWait=async child=>{
      if(review)return
      child.log[1].id='answer'+steps
      child.log[1].content.unshift(...tools)
      child.log=[...previous,...child.log]
      previous=child.log
    }
    const answer=await run('files','Прочитай source.csv. Создай в корне только result.json, исходники не меняй. Без shell и сети. Нужна независимая проверка.')
    assert.equal(fs.readFileSync(source,'utf8'),csv)
    if(mode==='existing'){
      assert.equal(options.hits,0)
      assert.equal(fs.readFileSync(target,'utf8'),'original')
      continue
    }
    const row=store.get('astra-auto/v2/'+encodeURIComponent(options.root)+'/turn/files/message')
    const ok=['concurrent','ok','retry'].includes(mode)
    assert.equal(row.state,ok?'accepted':'unverified',mode+' '+answer)
    assert.equal(row.checkpoint.mutations,mode==='none'?0:1)
    assert.equal(steps,mode==='retry'?2:1,mode)
    assert.equal(denied,mode==='none'?0:mode==='concurrent'?3:2)
    assert.equal(options.log.filter(x=>x[1]==='review').length,ok?1:0)
  }
})

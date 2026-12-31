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
      location,session:{hook,get:async({sessionID:id})=>parent(id),
        context:async({sessionID:id})=>children.get(id)?.log??sessions.get(id),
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
        async wait(){},async update(){},async interrupt(){}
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

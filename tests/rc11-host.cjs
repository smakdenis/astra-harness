'use strict'
// OpenCode serves real sessions. The only model endpoint is a loopback fixture.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const http=require('node:http'),{once}=require('node:events'),{spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto'),{setTimeout:delay}=require('node:timers/promises')
const bin=process.env.OPENCODE_BIN
assert(bin&&path.isAbsolute(bin),'OPENCODE_BIN must identify the local test host')
const source=path.resolve(__dirname,'../package/project'),plugin='.opencode/plugins/astra-auto'
const text='Параллельно:\n1. Придумай концепцию фасада отеля\n2. Предложи архитектуру API каталога'
const astra='gpt-6.3-astra',sol='gpt-6.2-sol',terra='gpt-6.1-terra',alternate='gpt-6.1-sol'
const arenaTask='Придумай выразительную концепцию фасада отеля'
const strong='Световые лоджии образуют рельеф из матовых терракотовых рам.'
const weak='Гладкий корпус можно облицевать серой плиткой.'
const drafts=['Окна расположены в ровной сетке по всему объёму.','Тёмная терракота образует рамки вокруг окон.']
const objections=['Без акцента у входа посетителю трудно найти двери.','Нет решения по глубине рамы, на фасаде пропадут тени.']
async function listen(server){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}
async function until(test,label){
  for(let i=0;i<200;i++){
    if(await test())return
    await delay(50)
  }
  assert.fail(label)
}
function reply(call,content,tool){
  const head={id:'fixture-'+call.stage,object:'chat.completion.chunk',created:123,model:call.model}
  const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'tool-'+call.stage,type:'function',function:tool}]}:{role:'assistant',content}
  const chunks=[{...head,choices:[{index:0,delta,finish_reason:null}]},
    {...head,choices:[{index:0,delta:{},finish_reason:tool?'tool_calls':'stop'}],usage:call.zero?{prompt_tokens:0,completion_tokens:0,total_tokens:0}:{prompt_tokens:20,completion_tokens:2,total_tokens:22}}]
  call.response.writeHead(200,{'content-type':'text/event-stream'})
  call.response.end(chunks.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
}
async function main(){
  const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'astra-rc11-')))
  const project=path.join(home,'project'),config=path.join(home,'config','opencode')
  const traceFile=path.join(home,'usage.jsonl')
  const password=randomUUID(),env={ASTRA_BENCH_TRACE:traceFile,OPENCODE_SERVER_PASSWORD:password,PATH:process.env.PATH,HOME:home,USERPROFILE:home,
    XDG_CONFIG_HOME:path.dirname(config),XDG_CACHE_HOME:path.join(home,'cache'),XDG_STATE_HOME:path.join(home,'state'),
    XDG_DATA_HOME:path.join(home,'data'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
    OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP','ASTRA_FILES_PYTHON'])if(process.env[name])env[name]=process.env[name]
  if(process.argv.includes('--learn-skill'))delete env.ASTRA_BENCH_TRACE
  const policy=(maxRequests=4,off=alternate)=>fs.writeFile(path.join(config,'astra-auto-policy.json'),
    JSON.stringify({localProviders:['fixture'],maxRequests,maxOutput:1024,disabledModels:['fixture/'+off]}))
  let host,base,mode,overlap
  const calls=[]
  const endpoint=http.createServer(async(req,res)=>{
    let data=''
    for await(const chunk of req)data+=chunk
    const body=JSON.parse(data),prompt=JSON.stringify(body.messages.filter(m=>m.role==='user'))
    const branch=prompt.match(/Astra Auto · подзадача ([123])/u)?.[1]
    const stage=prompt.includes('Независимая проверка.')?'review':prompt.includes('Сводка подзадач')?'synthesis':branch??'other'
    const call={stage,prompt,zero:mode==="zero",model:body.model,route:'fixture/'+body.model+'#'+body.reasoning_effort,
      names:(body.tools??[]).map(t=>t.function.name),results:JSON.stringify(body.messages.filter(m=>m.role==='tool')),
      tools:body.tools?.length??0,response:res}
    calls.push(call)
    if(mode==='empty-review'){
      if(stage!=='review')return reply(call,'Дом')
      if(calls.length===2){
        res.writeHead(200,{'content-type':'text/event-stream'})
        return res.end('data: '+JSON.stringify({id:'cut',object:'chat.completion.chunk',created:123,model:call.model,
          choices:[{index:0,delta:{role:'assistant'},finish_reason:null}]})+'\n\n')
      }
      return reply(call,'{"verdict":"pass","defects":[]}')
    }
    if(mode.startsWith('lesson-')){
      const id=mode.slice(7),name=id+'.csv'
      if(prompt.includes('Сверь готовое содержимое')){
        await assert.rejects(fs.stat(path.join(project,name)),{code:'ENOENT'})
        const veto=id==='first'&&calls.length===2
        return reply(call,veto?'{"verdict":"fail","defects":["В ячейке B2 неверное количество PRIVATE-900."]}':'{"verdict":"pass","defects":[]}')
      }
      if(prompt.includes('по позиции B2'))return reply(call,'{"value":7}')
      const number=calls.length===1&&id!=='next'?70:7
      return reply(call,JSON.stringify({items:[{names:[name],rows:[['Код','Количество'],['K17',number]]}]}))
    }
    if(mode==='memo-repair'){
      const review=prompt.includes('Сверь готовое содержимое')
      if(review){
        await assert.rejects(fs.stat(path.join(project,'memo.md')),{code:'ENOENT'})
        return reply(call,/Штук 7(?!\d)/u.test(prompt)?'{"verdict":"pass","defects":[]}':
          '{"verdict":"fail","defects":["В отчёте количество должно быть 7, а не 70."]}')
      }
      const text=prompt.includes('Исправь только замечания')?'Штук 7':'Штук 70'
      return reply(call,JSON.stringify({items:[{names:['memo.md'],text}]}))
    }
    if(mode.startsWith('sheet-repair-')){
      const variant=mode.slice('sheet-repair-'.length),name='repair-'+variant+'.xlsx'
      const review=call.sheetReview=prompt.includes('Сверь готовое содержимое')
      const n=calls.filter(c=>c.sheetReview===review).length
      if(review){
        if(variant==='malformed')return reply(call,'{"verdict":"fail","defects":[]}')
        if(variant==='occupied')await fs.writeFile(path.join(project,name),'external workbook placeholder')
        return reply(call,variant==='ok'&&n===2?'{"verdict":"pass","defects":[]}':
          '{"verdict":"fail","defects":["В строке K-17 должно быть 7, проверь количество."]}')
      }
      const quantity=n===1||variant==='same'?70:variant==='veto'?73:7
      return reply(call,JSON.stringify({items:[{names:[name],rows:[['Код','Штук'],['K-17',quantity]]}]}))
    }
    if(mode==='session-isolation'){
      const tags=[...new Set(prompt.match(/CASE-[ABCD]/gu)??[])]
      assert.equal(tags.length,1,'mixed or missing project context')
      call.tag=tags[0]
      call.review=prompt.includes('Сверь готовое содержимое')
      const name=/CASE-[AB]/u.test(call.tag)?'shared.txt':'race.txt'
      const verdict='{"verdict":"pass","defects":[]}'
      if(call.tag==='CASE-A')return // The test interrupts this stalled stream.
      if(call.tag==='CASE-B'){
        if(call.review)return reply(call,verdict)
        return // The test releases this after the other session has closed.
      }
      const race=calls.filter(c=>/^CASE-[CD]$/.test(c.tag??"")&&c.review===call.review)
      if(race.length===2)for(const peer of race)reply(peer,call.review?verdict:
        JSON.stringify({items:[{names:[name],text:peer.tag}]}))
      return
    }
    if(mode==='delivery25'||mode==='veto25'){
      if(prompt.includes('Сверь готовое содержимое'))return reply(call,mode==='delivery25'?
        '{"verdict":"pass","defects":[]}':'{"verdict":"fail","defects":["Неверный текст"]}')
      return reply(call,JSON.stringify({items:[{names:[mode==='delivery25'?'demo.txt':'rejected.txt'],text:'Проверка 25'}]}))
    }
    if(['arena','arena-invalid','arena-pro'].includes(mode)){
      const pro=mode==='arena-pro',content=body.messages.filter(m=>m.role==='user').at(-1)?.content
      const text=Array.isArray(content)?content.map(p=>p.text).join(''):content
      try{call.payload=JSON.parse(text.trim().split('\n').at(-1))}catch{}
      // Neither contestant can finish until both are live. Decide by the
      // proposed text, independent of network arrival and shuffled labels.
      if(calls.length===1)return
      if(calls.length===2){
        overlap=calls.every(c=>!c.response.headersSent&&!c.response.destroyed)
        reply(calls[1],pro?drafts[1]:strong)
        return reply(calls[0],pro?drafts[0]:weak)
      }
      if(pro&&calls.length<=4)return reply(call,objections[drafts.indexOf(call.payload?.opponent)]??'Unexpected opponent')
      if(pro&&calls.length<=6)return reply(call,call.payload?.own===drafts[1]?strong:weak)
      if(mode==='arena-invalid')return reply(call,'{"verdict":"pass","defects":[]}')
      const good={scores:[29,24,18,14,9],fatal:false,quote:strong}
      const fair={scores:[25,20,16,13,8],fatal:false,quote:weak}
      const first=call.payload?.A===strong
      return reply(call,JSON.stringify({A:first?good:fair,B:first?fair:good}))
    }
    if(mode==='budget-drop'&&stage==='other'){
      await policy(1)
      return reply(call,'SERIAL-RESULT')
    }
    if(mode==='writer-revoked'&&stage==='other'&&call.results==='[]'){
      await policy(9,call.model)
      return reply(call,null,{name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: forbidden.txt\n+UNEXPECTED\n*** End Patch'})})
    }
    if(mode==='file'){
      if(stage==='1'&&call.results!=='[]')return reply(call,'CONE-ONE '+(call.results.includes('SOURCE-MARKER')?'READ-OK':'READ-FAILED'))
      if(stage==='synthesis'&&call.results==='[]')
        return reply(call,null,{name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: result.txt\n+WRITTEN-ONCE\n*** End Patch'})})
    }
    if(!branch||stage!==branch){
      if(stage==='review'){
        if(mode==='bare')return reply(call,'{"verdict":"pass","defects":[]}')
        if(mode==='veto')return reply(call,'{"verdict":"fail","defects":["missing requirement"]}')
        const checks=Array.from({length:mode==='trio'?3:2},(_,i)=>({id:i+1,ok:true,evidence:'fixture result '+(i+1)}))
        return reply(call,JSON.stringify({verdict:'pass',defects:[],checks}))
      }
      return reply(call,stage==='synthesis'?'JOINED-RESULT':mode==='serial'?'SERIAL-RESULT':'UNEXPECTED')
    }
    // No response starts until all distinct requests are in flight.
    // A serial scheduler or a disconnected first attempt cannot pass this gate.
    const pending=(mode==='trio'?['1','2','3']:['1','2']).map(id=>calls.find(c=>c.stage===id))
    if(pending.some(c=>!c)||mode==='interrupt')return
    overlap=pending.every(c=>!c.response.headersSent&&!c.response.destroyed)
    if(!overlap)return
    if(pending[2])reply(pending[2],'CONE-THREE')
    reply(pending[1],mode==='invalid'?'Не могу выполнить задачу.':'CONE-TWO')
    if(mode==='invalid')return // The controller must interrupt the remaining worker.
    if(mode==='file')return reply(pending[0],null,{name:'read',arguments:JSON.stringify({path:path.join(project,'source.txt')})})
    reply(pending[0],'CONE-ONE')
  })
  async function api(route,body){
    const res=await fetch(base+route,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(30000),
      headers:{'content-type':'application/json',authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64')},
      body:JSON.stringify(body)})
    const raw=await res.text()
    assert(res.ok,route+' '+res.status+' '+raw.slice(0,200))
    return raw?JSON.parse(raw):undefined
  }
  async function start(scenario,message=text){
    mode=scenario
    calls.length=0
    overlap=false
    await fs.writeFile(traceFile,'',{mode:0o600})
    const id=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
    await api('/api/session/'+id+'/prompt',{text:message})
    return id
  }
  async function checkTrace(accepted){
    const trace=JSON.parse(await fs.readFile(traceFile,'utf8'))
    assert.equal(trace.accepted,accepted)
    assert.equal(trace.requests,calls.length)
    assert.equal(trace.complete,true)
    assert.deepEqual(trace.attempts.flatMap(a=>Array(a.requests).fill(a.actual)).sort(),calls.map(c=>c.route).sort())
    assert.equal(trace.attempts.reduce((sum,a)=>sum+(a.tokens?.input??0),0),calls.length*20)
    assert.equal(trace.attempts.reduce((sum,a)=>sum+(a.tokens?.output??0),0),calls.length*2)
  }
  async function prompt(scenario,message){
    const id=await start(scenario,message)
    await api('/api/experimental/session/'+id+'/wait',{})
    const ctx=await api('/api/session/'+id+'/context')
    const answer=(ctx.data??ctx).filter(m=>m.type==='assistant').at(-1)
    assert(answer,'expected parent answer')
    return answer.content.filter(p=>p.type==='text').map(p=>p.text).join('')
  }
  try{
    await fs.mkdir(config,{recursive:true})
    const preflight=await require('../tools/astra-pilot.cjs').snapshot(bin,env)
    assert.equal(preflight.requests,0)
    assert.equal(preflight.eligible.length,0)
    console.log('RC21_PILOT_OK actual OpenCode discovery with zero recorded generations')
    await fs.cp(path.join(source,plugin),path.join(project,plugin),{recursive:true})
    const port=await listen(endpoint)
    const variants=['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))
    const models=Object.fromEntries([astra,sol,terra,alternate].map(name=>[name,{name,variants,
      limit:{context:96000,output:8192},capabilities:{tools:true,input:['text'],output:['text']}}]))
    const shipped=JSON.parse(await fs.readFile(path.join(source,'opencode.jsonc'),'utf8'))
    shipped.agents['astra-auto'].permissions=['edit','write','read','patch'].map(action=>({action,resource:'*',effect:'allow'}))
    shipped.providers.fixture={package:'@opencode/ai/providers/openai-compatible',models,
      settings:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:'mock'}}
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await policy()
    const holder=http.createServer(),hostPort=await listen(holder)
    await new Promise(resolve=>holder.close(resolve))
    base='http://127.0.0.1:'+hostPort
    host=spawn(bin,['serve','--hostname','127.0.0.1','--port',String(hostPort)],{cwd:project,env,stdio:'ignore'})
    await until(()=>api('/api/info').then(()=>true,()=>false),'OpenCode failed to start')
    if(process.argv.includes('--empty-review')){
      const answer=await prompt('empty-review','Переведи: house. Нужна независимая проверка.')
      assert.equal(calls.length,3,answer)
      assert.deepEqual(calls.map(x=>x.stage),['other','review','review'])
      assert.equal(calls[1].route,calls[2].route)
      assert.equal(calls[1].prompt,calls[2].prompt)
      assert.match(answer,/выполнено/)
      const trace=JSON.parse(await fs.readFile(traceFile,'utf8'))
      assert.equal(trace.requests,3)
      assert.equal(trace.complete,false)
      console.log('EMPTY_REVIEW_OK one author, two identical review inputs, incomplete cost')
      return
    }
    if(process.argv.includes('--learn-skill')){
      const order=id=>'Создай файл '+id+'.csv с одной строкой. Колонки Код и Количество, 7 штук. Нужна независимая проверка.'
      assert.match(await prompt('lesson-first',order('first')),/выполнено/)
      assert.equal(calls.length,4)
      assert.match(calls[2].prompt,/по позиции B2/)
      for(const id of ['first','next','control']){
        if(id==='next'){
          const result=await prompt('report','Astra: навыки json')
          assert.equal(calls.length,0)
          assert.deepEqual(JSON.parse(result).entries[0].ops,['totals'])
        }
        if(id!=='first'){
          const checks=id==='control'?' Ровно 1 строка данных. Сумма столбца «Количество» равна 7.':''
          const answer=await prompt('lesson-'+id,order(id)+checks)
          assert.match(answer,/выполнено/,answer)
          assert.equal(calls.length,id==='next'?2:3)
          assert.match(calls[0].prompt,/Пересчитай итог/)
          assert.doesNotMatch(calls[0].prompt,/PRIVATE|first\.csv/)
          if(checks)assert.match(calls[1].prompt,/Неверная сумма столбца/)
        }
        const file=await fs.readFile(path.join(project,id+'.csv'),'utf8')
        assert.match(file,/K17[,;]7\s*$/)
      }
      assert.deepEqual(JSON.parse(await prompt('report','Astra: навыки json')).entries,[])
      assert.equal(calls.length,0)
      console.log('SKILL_OK first 4 requests, next 2, local sum veto 3, no original data in advice, readback OK')
      return
    }
    if(process.argv.includes('--xlsx-review-repair')){
      assert(process.env.ASTRA_FILES_PYTHON,'Use the test Python for XLSX delivery')
      for(const [kind,count] of [['ok',4],['same',3],['veto',4],['malformed',2],['budget',2],['occupied',2]]){
        await policy(kind==='budget'?3:4)
        const name='repair-'+kind+'.xlsx'
        const answer=await prompt('sheet-repair-'+kind,'Создай Excel-файл '+name+
          ' с колонками Код и Штук. Одна строка K-17, 7 штук. Число без формул. Нужна независимая проверка.')
        assert.equal(calls.length,count,JSON.stringify({kind,answer}))
        assert(calls.every(c=>c.tools===0))
        if(count>2){
          assert.match(calls[2].prompt,/Исправь только замечания/)
          assert.match(calls[2].prompt,/должно быть 7/)
        }
        const output=path.join(project,name)
        if(kind==='ok'){
          assert.match(answer,/Astra Auto · выполнено/)
          assert.notEqual(calls[0].model,calls[1].model)
          assert.notEqual(calls[2].model,calls[3].model)
          const {execFileSync}=require('node:child_process')
          execFileSync(process.env.ASTRA_FILES_PYTHON,['-c',
            'import openpyxl,sys; assert list(openpyxl.load_workbook(sys.argv[1]).active.values)==[("Код","Штук"),("K-17",7)]',output])
        }else{
          assert.match(answer,/НЕ ПРИНЯТО/)
          if(kind==='occupied')assert.equal(await fs.readFile(output,'utf8'),'external workbook placeholder')
          else await assert.rejects(fs.stat(output),{code:'ENOENT'})
        }
      }
      const memo=await prompt('memo-repair','Создай файл memo.md с кратким отчётом по поставке 7 штук. Нужна независимая проверка.')
      assert.match(memo,/Astra Auto · выполнено/)
      assert.equal(calls.length,4)
      assert.match(calls[2].prompt,/должно быть 7/)
      assert.notEqual(calls[2].model,calls[3].model)
      assert.equal((await fs.readFile(path.join(project,'memo.md'),'utf8')).trim(),'Штук 7')
      console.log('MEMO_REVIEW_REPAIR_OK rejected draft never written, corrected bytes verified')
      console.log('XLSX_REVIEW_REPAIR_OK correction checked before one publication; identical, second veto, invalid verdict, budget and collision stopped')
      return
    }
    if(process.argv.includes('--concurrent-sessions')){
      assert(process.env.ASTRA_FILES_PYTHON,'Use the test Python for native document delivery')
      mode='session-isolation'
      const other=path.join(home,'other-project')
      await fs.cp(path.join(source,plugin),path.join(other,plugin),{recursive:true})
      await fs.writeFile(path.join(other,'opencode.jsonc'),JSON.stringify(shipped))
      const create=async(directory)=>(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},
        location:{directory}})).data.id
      const send=(id,text,delivery)=>api('/api/session/'+id+'/prompt',{text,...(delivery?{delivery}:{})})
      const history=async id=>(await api('/api/session/'+id+'/context')).data
      const answers=rows=>rows.filter(r=>r.type==='assistant').map(r=>r.content.filter(p=>p.type==='text').map(p=>p.text).join(''))
      const complete=async id=>{
        await api('/api/experimental/session/'+id+'/wait',{})
        return history(id)
      }
      const a=await create(project), b=await create(other)
      await Promise.all([send(a,'Сгенерируй файл shared.txt. Текст — CASE-A'),send(b,'Сгенерируй файл shared.txt. Текст — CASE-B')])
      await until(()=>calls.some(c=>c.tag==='CASE-A')&&calls.some(c=>c.tag==='CASE-B'),'both independent chats must be in flight')
      const left=calls.find(c=>c.tag==='CASE-A'),right=calls.find(c=>c.tag==='CASE-B')
      assert(!left.response.headersSent&&!right.response.headersSent)
      await send(b,'Astra: проверить','queue')
      assert.equal((await api('/api/session/'+a+'/interrupt',{})).interrupted,true)
      await until(()=>left.response.destroyed,'the interrupted session left its request open')
      assert(!right.response.destroyed,'interrupt escaped the parent session')
      reply(right,JSON.stringify({items:[{names:['shared.txt'],text:'CASE-B'}]}))
      await until(async()=>answers(await history(b)).length===2,'queued verification did not finish')
      const done=await complete(b),texts=answers(done)
      assert.match(texts[0],/выполнено/)
      assert.match(texts[1],/сверены/)
      assert.equal(done.filter(r=>r.type==='user').length,2)
      assert.equal(await fs.readFile(path.join(other,'shared.txt'),'utf8'),'CASE-B')
      await assert.rejects(fs.stat(path.join(project,'shared.txt')),{code:'ENOENT'})
      await complete(a)
      assert.deepEqual(calls.map(c=>c.tag).sort(),['CASE-A','CASE-B','CASE-B'])
      assert(calls.every(c=>c.tools===0))
      console.log('CONCURRENT_CHATS_OK same filename, scoped cancel, queued local verification, no cross-project context or writes')

      calls.length=0
      const c=await create(other),d=await create(other)
      await Promise.all([send(c,'Сгенерируй файл race.txt. Текст — CASE-C'),send(d,'Сгенерируй файл race.txt. Текст — CASE-D')])
      const results=(await Promise.all([complete(c),complete(d)])).map(r=>answers(r).at(-1))
      assert.equal(results.filter(s=>/Astra Auto · выполнено/.test(s)).length,1,JSON.stringify(results))
      assert.equal(results.filter(s=>/НЕ ПРИНЯТО/.test(s)).length,1,JSON.stringify(results))
      assert.equal(await fs.readFile(path.join(other,'race.txt'),'utf8'),/выполнено/.test(results[0])?'CASE-C':'CASE-D')
      assert.equal(calls.length,4)
      assert(calls.every(c=>!c.tools))
      console.log('CONCURRENT_OUTPUT_OK simultaneous verified drafts for one path, exactly one exclusive publication')
      return
    }
    assert.equal((await prompt('local','Вычисли: 7 × 12')).trim(),'84')
    assert.equal(calls.length,0)
    assert.match(await prompt('audit','Astra: самотест'),/30 сценариев · 0 генераций/)
    assert.equal(calls.length,0)
    const audit=JSON.parse(await prompt('audit','Astra: самотест fixture'))
    assert.equal(audit.count,30)
    assert.equal(audit.requests,0)
    assert.equal(audit.issues,0)
    assert.equal(calls.length,0)
    assert(audit.rows.every(r=>r.routes.every(s=>s==='local'||s.startsWith('fixture/'))))
    console.log('RC21_AUDIT_OK thirty catalog-only plans, no model calls')
    const health=JSON.parse(await prompt('health','Astra: диагностика json'))
    assert.equal(health.mode,'route-health')
    assert.equal(health.models,3)
    assert.equal(health.status,'limited')
    assert.equal(health.requests,0)
    assert.doesNotMatch(JSON.stringify(health),/fixture|gpt-|127\.0\.0\.1/)
    assert.equal(calls.length,0)
    const {createHash}=require('node:crypto')
    const shape=dir=>createHash('sha256').update(dir).digest('hex').slice(0,24)
    assert.equal(health.projectShape,shape(await fs.realpath(project)))
    assert.equal(health.profileShape,shape(await fs.realpath(config)))
    await fs.writeFile(path.join(config,'astra-auto-policy.json'),'{"maxRequests":4}')
    const blockedID=await start('empty-policy','Переведи: house')
    await api('/api/experimental/session/'+blockedID+'/wait',{})
    await api('/api/session/'+blockedID+'/prompt',{text:'Astra: сбой json'})
    await api('/api/experimental/session/'+blockedID+'/wait',{})
    const log=await api('/api/session/'+blockedID+'/context')
    const incident=JSON.parse((log.data??log).filter(m=>m.type==='assistant').at(-1).content.filter(p=>p.type==='text').map(p=>p.text).join(''))
    assert.equal(incident.code,'POLICY_CLOSED')
    assert.equal(incident.previousRequests,0)
    assert.equal(incident.possibleChanges,false)
    assert.equal(calls.length,0)
    await policy()
    console.log('RC24_INCIDENT_OK blocked before inference, same-chat receipt, no model calls')
    const efficiency=JSON.parse(await prompt('efficiency','Astra: эффективность json'))
    assert.equal(efficiency.mode,'efficiency')
    assert.equal(efficiency.requests,0)
    assert.equal(efficiency.summary,null,'benchmark runs must be isolated from learning')
    for(const [text,expected] of [['Вычисли: 376,3 × 5000','1881500'],['Стоимость: 24,5 м² × 4 500 ₽/м²','110250 ₽']]){
      assert.equal((await prompt('bounded',text)).trim(),expected)
      assert.equal(calls.length,0)
    }
    console.log('RC23_METER_OK offline metrics and fixed-point calculations use zero requests')
    const mixed='Придумай концепцию фасада отеля и предложи архитектуру API каталога'
    const reduced=await prompt('budget-drop',mixed)
    assert.equal(calls.length,1,reduced)
    assert.match(reduced,/НЕ ПРИНЯТО.*(лимит|политик)/)
    await policy(9)
    const noScene=await prompt('scene25','Сгенерируй первый кадр из нашей раскадровки через ChatGPT Images')
    assert.match(noScene,/NO_SCENE|IMAGE_POLICY/)
    assert.equal(calls.length,0)
    if(process.env.ASTRA_FILES_PYTHON){
      const order='Сгенерируй файл demo.txt. Текст — Проверка 25'
      const chat=await start('delivery25',order)
      const waitForAnswer=async()=>{
        await api('/api/experimental/session/'+chat+'/wait',{})
        const transcript=await api('/api/session/'+chat+'/context')
        return transcript.data.filter(m=>m.type==='assistant').at(-1).content.filter(p=>p.type==='text').map(p=>p.text).join('')
      }
      const result=await waitForAnswer()
      assert.match(result,/выполнено/,result)
      assert.equal(calls.length,2)
      assert.notEqual(calls[0].model,calls[1].model)
      assert(calls.every(c=>c.tools===0))
      assert.equal(await fs.readFile(path.join(project,'demo.txt'),'utf8'),'Проверка 25')
      const confirm=async()=>{
        await api('/api/session/'+chat+'/prompt',{text:'Astra: проверить'})
        return waitForAnswer()
      }
      assert.match(await confirm(),/сверены/)
      await fs.writeFile(path.join(project,'demo.txt'),'external')
      assert.match(await confirm(),/изменились/)
      assert.equal(calls.length,2)
      assert.match(await prompt('delivery25',order),/уже существует/)
      assert.equal(calls.length,0)
      assert.equal(await fs.readFile(path.join(project,'demo.txt'),'utf8'),'external')
      assert.match(await prompt('veto25',order.replace('demo.txt','rejected.txt')),/НЕ ПРИНЯТО/)
      assert.equal(calls.length,2)
      await assert.rejects(fs.stat(path.join(project,'rejected.txt')),{code:'ENOENT'})
      console.log('RC25_FILES_OK two read-only models, controller readback, stale and existing files, veto and missing scene')
    }
    const revoked=await prompt('writer-revoked','Создай файл forbidden.txt с кратким описанием проекта')
    await assert.rejects(fs.stat(path.join(project,'forbidden.txt')),{code:'ENOENT'})
    assert.equal(calls.length,1,revoked)
    assert.match(revoked,/НЕ ПРИНЯТО/)
    await policy()
    console.log('RC22_POLICY_OK lower budget stops review and revoked writer cannot apply a patch')
    for(const input of ['Astra: самотест vercel json','Астра: рецензия!','Astra: models fixture extra','Astra: несуществующая команда']){
      const invalid=await prompt('invalid-command',input)
      assert.equal(calls.length,0,input)
      assert.match(invalid,/команд/iu)
    }
    console.log('RC22_COMMANDS_OK invalid controller commands never reach a provider')
    await policy(2)
    const arenaBlocked=await prompt('arena-limit','Astra: арена '+arenaTask)
    assert.equal(calls.length,0,arenaBlocked)
    assert.match(arenaBlocked,/ARENA_BUDGET/)
    await policy(3)
    const arenaPlan=JSON.parse(await prompt('arena-plan','Astra: арена план '+arenaTask))
    assert.equal(calls.length,0)
    assert.equal(arenaPlan.mode,'arena')
    assert.equal(arenaPlan.blocked,false,JSON.stringify(arenaPlan))
    assert.equal(arenaPlan.requests,0)
    assert.equal(arenaPlan.maxRequests,3)
    assert.equal(arenaPlan.candidates[0],'fixture/'+astra+'#max')
    const winner=await prompt('arena','Astra: арена '+arenaTask)
    assert.equal(calls.length,3,winner)
    assert(overlap,'Arena drafts must overlap before blind judging')
    assert(calls.every(c=>!c.tools&&c.model!==alternate&&c.prompt.includes(arenaTask)))
    assert.equal(new Set(calls.map(c=>c.model)).size,3)
    const [left,right,referee]=calls
    assert.notEqual(left.prompt,right.prompt)
    assert.deepEqual(left.payload,{task:arenaTask})
    assert.deepEqual(right.payload,left.payload)
    for(const strategy of ['Оттолкнись от цели','Найди неочевидное решение']){
      assert.equal(calls.filter(c=>c.prompt.includes(strategy)).length,1)
      assert(!referee.prompt.includes(strategy),'judge saw strategy cards')
    }
    assert.deepEqual([left.route,right.route].sort(),[...arenaPlan.candidates].sort())
    assert.equal(referee.route,arenaPlan.judge)
    assert(referee.prompt.includes(strong)&&referee.prompt.includes(weak))
    assert(!calls.some(c=>referee.prompt.includes(c.model)),'judge saw model identities')
    assert(winner.includes(strong)&&!winner.includes(weak),winner)
    assert.match(winner,/Astral Harness · Arena/)
    await checkTrace(true)
    const undecided=await prompt('arena-invalid','Astra: арена '+arenaTask)
    assert.equal(calls.length,3,undecided)
    assert.match(undecided,/НЕ ПРИНЯТО/)
    assert(!undecided.includes(strong)&&!undecided.includes(weak),undecided)
    await checkTrace(false)
    console.log('ARENA_HOST_OK zero-call budget gate and plan, concurrent drafts, blind judge, malformed score rejected without replay')
    await policy(7)
    const debated=await prompt('arena-pro','Astral: арена pro '+arenaTask)
    assert.equal(calls.length,7,debated)
    assert(overlap&&calls.every(c=>!c.tools&&c.payload?.task===arenaTask))
    for(let i=0;i<2;i++){
      const author=calls[i].route
      const attack=calls.slice(2,4).find(c=>c.route===author)
      const revision=calls.slice(4,6).find(c=>c.route===author)
      assert.deepEqual(attack?.payload,{task:arenaTask,opponent:drafts[1-i]})
      assert.deepEqual(revision?.payload,{task:arenaTask,own:drafts[i],attack:objections[i]})
    }
    const final=calls.at(-1)
    assert(!calls.slice(0,6).some(c=>c.model===final.model))
    assert.deepEqual([final.payload.A,final.payload.B].sort(),[strong,weak].sort())
    assert(debated.includes(strong)&&!debated.includes(weak),debated)
    await checkTrace(true)
    await policy()
    console.log('ARENA_PRO_HOST_OK both drafts challenged by peers, objections returned to authors, only revisions judged')
    await prompt('zero','Переведи: house')
    assert.equal(calls.length,1)
    const blankUsage=JSON.parse(await fs.readFile(traceFile,'utf8'))
    assert.equal(blankUsage.complete,false)
    assert.equal(blankUsage.attempts[0].tokens,null)
    console.log('RC20_HOST_OK zero usage cannot be counted as free inference')
    const plan=JSON.parse(await prompt('preview','Astra: маршрут '+text))
    assert.equal(calls.length,0)
    assert.equal(plan.requests,0)
    assert.equal(plan.parallel?.enabled,true,JSON.stringify(plan))
    assert.deepEqual(plan.stages.map(s=>s.stage),['parallel','parallel','synthesis','review'])
    const output=await prompt('pass')
    assert.match(output,/JOINED-RESULT/)
    assert.match(output,/Astra Auto · выполнено/)
    assert(overlap,'expected two simultaneously open model requests')
    assert.equal(calls.length,4)
    assert(calls.every(c=>!c.tools))
    const [one,two]=calls.slice(0,2).sort((a,b)=>a.stage.localeCompare(b.stage))
    const [,,join,judge]=calls
    assert.deepEqual([one,two,join,judge].map(c=>c.stage),['1','2','synthesis','review'])
    assert.deepEqual([one,two,join,judge].map(c=>c.route),plan.stages.map(s=>s.route))
    assert.deepEqual([one,two,join].map(c=>c.route),['fixture/'+astra+'#max','fixture/'+sol+'#high','fixture/'+sol+'#high'])
    assert(![one,two,join].some(c=>c.model===judge.model),'reviewer must be independent of all authors when possible')
    assert.match(one.prompt,/фасада отеля/)
    assert.doesNotMatch(one.prompt,/API каталога/)
    assert.match(two.prompt,/API каталога/)
    assert.doesNotMatch(two.prompt,/фасада отеля/)
    assert.match(join.prompt,/CONE-ONE/)
    assert.match(join.prompt,/CONE-TWO/)
    assert(join.prompt.indexOf('CONE-ONE')<join.prompt.indexOf('CONE-TWO'))
    assert.match(judge.prompt,/JOINED-RESULT/)
    await checkTrace(true)
    console.log('RC11_HOST_OK local and preview free, two concurrent workers, synthesis and independent review',plan.stages.map(s=>s.route))
    const short=text.slice(text.indexOf('\n')+1)
    const compact=JSON.parse(await prompt('forecast','Astra: маршрут '+short))
    assert.equal(calls.length,0)
    assert.equal(compact.parallel.reason,'compact-pair')
    assert.match(await prompt('serial',short),/Astra Auto · выполнено/)
    assert.equal(calls.length,2)
    assert(calls[0].prompt.includes('фасада отеля')&&calls[0].prompt.includes('API каталога'))
    assert.deepEqual(calls.map(c=>c.route),compact.stages.map(s=>s.route))
    assert.equal(calls[0].route,'fixture/'+astra+'#max')
    assert.equal(calls[1].model,sol)
    assert.equal(calls[1].stage,'review')
    await checkTrace(true)
    const bare=await prompt('bare','Придумай концепцию фасада отеля и предложи архитектуру API каталога')
    assert.match(bare,/НЕ ПРИНЯТО/)
    assert.equal(calls.filter(c=>c.stage==='other').length,1)
    assert(calls.some(c=>c.stage==='review'&&c.prompt.includes('фасада отеля')&&c.prompt.includes('API каталога')))
    await checkTrace(false)
    console.log('RC20_CHECKS_OK a bare pass cannot certify two unnumbered parts')
    console.log('RC20_COMPACT_OK short mixed task retained both parts and review in two requests')
    await policy(4,sol)
    assert.match(await prompt('reroute',short+' подробно'),/Astra Auto · выполнено/)
    assert(overlap)
    assert.equal(calls.length,4)
    assert(calls.every(c=>c.model!==sol))
    assert.equal(calls.find(c=>c.stage==='2')?.model,alternate)
    await checkTrace(true)
    console.log('RC11_HOST_OK automatic split, disabled Sol excluded and alternate selected for API')
    await policy(5)
    const trio=await prompt('trio',text+'\n3. Придумай слоган туроператора')
    assert.match(trio,/Astra Auto · выполнено/)
    assert(overlap)
    assert.equal(calls.length,5)
    assert.equal(calls.find(c=>c.stage==='1')?.route,'fixture/'+astra+'#max')
    assert.equal(calls.find(c=>c.stage==='3')?.route,'fixture/'+astra+'#max')
    assert.match(calls[3].prompt,/CONE-ONE.*CONE-TWO.*CONE-THREE/)
    assert.equal(calls[4].stage,'review')
    await checkTrace(true)
    console.log('RC11_HOST_OK three concurrent specialists, both creative lanes use Astra Max and results stay ordered')
    await policy(3)
    const limited=JSON.parse(await prompt('limited','Astra: маршрут '+text))
    assert.equal(calls.length,0)
    assert.equal(limited.parallel?.enabled,false)
    assert.equal(limited.parallel.reason,'budget')
    assert.match(await prompt('serial'),/SERIAL-RESULT/)
    assert(calls.length<=3&&!calls.some(c=>['1','2','synthesis'].includes(c.stage)))
    assert.equal(calls[0].route,'fixture/'+astra+'#max')
    assert.deepEqual(calls.map(c=>c.route),limited.stages.map(s=>s.route))
    assert.equal(calls.at(-1).stage,'review')
    assert.notEqual(calls.at(-1).model,astra)
    assert.match(calls[0].prompt,/фасада отеля/)
    assert.match(calls[0].prompt,/API каталога/)
    await checkTrace(true)
    console.log('RC11_HOST_OK smaller budget keeps the full task on a serial route')
    await policy(9)
    await fs.writeFile(path.join(project,'source.txt'),'SOURCE-MARKER\n')
    const written=await prompt('file','Параллельно:\n1. Прочитай файл source.txt и опиши его содержание\n2. Создай файл result.txt с кратким описанием проекта')
    assert.match(written,/Astra Auto · выполнено/)
    assert(overlap)
    assert.equal(calls.length,6)
    assert(calls.slice(0,3).every(c=>c.names.every(n=>['read','grep','glob','list'].includes(n))))
    assert.match(calls[3].prompt,/CONE-ONE READ-OK/)
    assert(calls[3].names.includes('patch'))
    assert.equal(calls[4].stage,'synthesis')
    assert.equal(calls[5].stage,'review')
    assert.equal(calls[5].tools,0)
    assert.match(calls[5].prompt,/observedFiles.*WRITTEN-ONCE/)
    assert.equal(await fs.readFile(path.join(project,'result.txt'),'utf8'),'WRITTEN-ONCE\n')
    await checkTrace(true)
    console.log('RC11_HOST_OK read-only specialist, native patch by sole writer, independent disk readback')
    await policy()
    assert.match(await prompt('invalid'),/НЕ ПРИНЯТО.*подзадача 2/)
    assert(overlap)
    await until(()=>calls.every(c=>c.response.destroyed),'failed member left a running peer')
    assert.deepEqual(calls.map(c=>c.stage).sort(),['1','2'])
    const partial=JSON.parse(await fs.readFile(traceFile,'utf8'))
    assert.equal(partial.requests,2)
    assert.equal(partial.complete,false)
    assert.equal(partial.accepted,false)
    const rejected=await prompt('veto')
    assert.match(rejected,/НЕ ПРИНЯТО/)
    assert.doesNotMatch(rejected,/Astra Auto · выполнено/)
    assert.equal(calls.length,4)
    assert.equal(calls.at(-1).stage,'review')
    await checkTrace(false)
    console.log('RC11_HOST_OK incomplete branch blocks synthesis, reviewer veto blocks acceptance without replay')
    const parent=await start('interrupt')
    await until(()=>calls.length>=2,'parallel requests did not start')
    assert.deepEqual(calls.map(c=>c.stage).sort(),['1','2'])
    assert(calls.every(c=>!c.response.destroyed))
    assert.equal((await api('/api/session/'+parent+'/interrupt',{})).interrupted,true)
    await until(()=>calls.every(c=>c.response.destroyed),'parent cancellation left a running request')
    await api('/api/experimental/session/'+parent+'/wait',{})
    assert.equal(calls.length,2)
    console.log('RC11_HOST_OK parent interrupt closes both model streams without retries')
  }finally{
    if(host&&host.exitCode===null&&host.signalCode===null){
      const done=once(host,'exit')
      host.kill()
      await done
    }
    endpoint.closeAllConnections()
    endpoint.close()
    await fs.rm(home,{recursive:true,force:true})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})

// Real OpenCode + shipped controller, isolated HOME, synthetic OpenAI Responses WS endpoint.
// Run via check-host.cjs with OPENCODE_BIN set to the pinned host's absolute CLI path.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http')
const {execFile}=require('node:child_process'),run=require('node:util').promisify(execFile)
const bin=process.env.OPENCODE_BIN
assert(bin && path.isAbsolute(bin),'Set OPENCODE_BIN to the absolute path of the OpenCode test host')
const {WebSocketServer}=require(require.resolve('ws',{paths:[path.dirname(bin),__dirname]}))
const source=path.resolve(__dirname,'../package/project')
const provider='fixture-ws',model='gpt-6.2-sol'
const variants=['low','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))

function respond(socket,id,modelID,text,inputTokens=100,notes=[]){
  let sequence=0
  const send=(type,fields)=>socket.send(JSON.stringify({type,sequence_number:sequence++,...fields}))
  const response={id:'resp_'+id,object:'response',model:modelID,created_at:Math.floor(Date.now()/1000),status:'in_progress',output:[]}
  send('response.created',{response})
  const output=[]
  for(const [i,value] of [...notes,text].entries()){
    if(typeof value==='object'){
      const item={id:'fc_'+id,type:'function_call',name:value.name,call_id:'call_'+id,status:'completed',arguments:JSON.stringify(value.args)}
      const index={output_index:i,item_id:item.id}
      send('response.output_item.added',{output_index:i,item:{...item,arguments:'',status:'in_progress'}})
      send('response.function_call_arguments.delta',{...index,delta:item.arguments})
      send('response.function_call_arguments.done',{...index,arguments:item.arguments})
      send('response.output_item.done',{output_index:i,item})
      output.push(item)
      continue
    }
    const part={type:'output_text',annotations:[],text:value}
    const item={type:'message',role:'assistant',id:'msg_'+id+'_'+i,status:'completed',content:[part]}
    if(notes.length)item.phase=i===notes.length?'final_answer':'commentary'
    const index={output_index:i,item_id:item.id,content_index:0}
    send('response.output_item.added',{output_index:i,item:{...item,content:[],status:'in_progress'}})
    send('response.content_part.added',{...index,part:{...part,text:''}})
    send('response.output_text.delta',{...index,delta:value})
    send('response.output_text.done',{...index,text:value})
    send('response.content_part.done',{...index,part})
    send('response.output_item.done',{output_index:i,item})
    output.push(item)
  }
  const usage={input_tokens:inputTokens,output_tokens:4,total_tokens:inputTokens+4,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:3}}
  send('response.completed',{response:{...response,output,status:'completed',usage}})
}

async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'astra-auto-ws-'))
  const home=path.join(root,'home'),project=path.join(root,'project')
  const env={PATH:process.env.PATH,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.join(home,'config'),
    XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),XDG_STATE_HOME:path.join(home,'state'),
    APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata'),OPENCODE_DISABLE_MODELS_FETCH:'1',
    OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const calls=[],httpCalls=[]
  let answer='4',creative=false,parallel,phases
  const server=http.createServer((req,res)=>{httpCalls.push(req.url);res.writeHead(400);res.end()})
  const wss=new WebSocketServer({server})
  wss.on('connection',(socket,request)=>socket.on('message',buffer=>{
    const f=JSON.parse(buffer.toString())
    calls.push({path:request.url,type:f.type,model:f.model,effort:f.reasoning?.effort,max:f.max_output_tokens,tools:f.tools?.length??0})
    if(phases){
      const input=JSON.stringify(f.input),index=phases.length
      phases.push({model:f.model,input})
      const send=(text,notes)=>respond(socket,calls.length,f.model,text,100,notes)
      if(input.includes('Независимая проверка.'))return send('{"verdict":"pass","defects":[]}', ['Проверяю файл.'])
      if(index===0)return send({name:'read',args:{path:'lots.csv'}})
      if(index===1)return send('[ASTRA_CONTINUE] Остался этап обработки.', ['Сверяю лоты.','Проверяю даты.','Считаю суммы.'])
      if(index===2)return send({name:'patch',args:{patchText:'*** Begin Patch\n*** Update File: lots.csv\n@@\n-1,old\n+1,done\n*** End Patch'}})
      return send('Файл lots.csv обновлён.',['[ASTRA_CONTINUE] Это комментарий.'])
    }
    if(parallel){
      const input=JSON.stringify(f.input),part=input.match(/Astra Auto · подзадача ([12])/u)?.[1]
      const stage=input.includes('Независимая проверка.')?'review':input.includes('Сводка подзадач')?'synthesis':part
      const id=calls.length,inputTokens=100+id
      Object.assign(calls.at(-1),{stage,input,inputTokens})
      const reply=text=>respond(socket,id,f.model,text,inputTokens)
      if(stage==='review')return reply(JSON.stringify({verdict:"pass",defects:[],checks:[
        {id:1,ok:true,evidence:"WS-FIRST"},{id:2,ok:true,evidence:"WS-SECOND"}]}))
      if(stage==='synthesis')return reply('WS-JOINED')
      if(!part)return reply('UNEXPECTED')
      // Hold both response.create requests open and answer in reverse task order.
      parallel.set(part,{socket,reply})
      if(parallel.size===2&&[...parallel.values()].every(item=>item.socket.readyState===1)){
        parallel.get('2').reply('WS-SECOND')
        parallel.get('1').reply('WS-FIRST')
        parallel.clear()
      }
      return
    }
    const isReview=creative&&JSON.stringify(f.input).includes('Независимая проверка.')
    respond(socket,calls.length,f.model,isReview?'{"verdict":"pass","defects":[]}':answer)
  }))
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
    const configDir=path.join(env.XDG_CONFIG_HOME,'opencode'),plugin='.opencode/plugins/astra-auto'
    await fs.mkdir(configDir,{recursive:true})
    await fs.cp(path.join(source,plugin),path.join(project,plugin),{recursive:true})
    const shipped=JSON.parse(await fs.readFile(path.join(source,'opencode.jsonc'),'utf8'))
    const definition={name:'Sol fixture',limit:{context:64000,output:8192},capabilities:{tools:false,input:['text'],output:['text']},variants}
    const mock={name:'WS loopback',package:'@opencode/ai/providers/openai/responses',models:{[model]:definition,'gpt-6.3-astra':{...definition,name:'Astra fixture'},'gpt-6.1-terra':{...definition,name:'Terra fixture'}},
      settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',transport:'websocket',apiKey:'fixture-only'}}
    const config={model:'astra-auto/auto',default_agent:'astra-auto',
      agents:{'astra-auto':shipped.agents['astra-auto'],'astra-worker':shipped.agents['astra-worker']},
      providers:{'astra-auto':shipped.providers['astra-auto'],[provider]:mock}}
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(config))
    async function check(effort,{wrong=false,automatic=false}={}){
      answer=automatic?'дом':wrong?'5':'4'
      const policy={localExact:false,discover:false,localProviders:[provider],prefer:[provider+'/'+model+'#'+effort],maxRequests:1,maxOutput:1024}
      const policyFile=path.join(configDir,'astra-auto-policy.json')
      if(automatic)await fs.rm(policyFile,{force:true})
      else await fs.writeFile(policyFile,JSON.stringify(policy))
      const start=calls.length
      env.ASTRA_BENCH_TRACE=path.join(home,'usage-'+start+'.jsonl')
      await fs.writeFile(env.ASTRA_BENCH_TRACE,'',{mode:0o600,flag:'wx'})
      const {stdout}=await run(bin,['run','--standalone','--agent','astra-auto','--model',config.model,'--format','json',automatic?'Translate: house':'calculate 2+2'],
        {cwd:project,env,timeout:60000,maxBuffer:2**20})
      const events=stdout.split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
      const result=events.filter(x=>x.type==='text').map(x=>x.part.text).join('')
      const frames=calls.slice(start)
      assert.deepEqual(httpCalls,[],'unexpected HTTP fallback')
      assert.equal(frames.length,1,JSON.stringify({result,frames}))
      const [frame]=frames
      assert.equal(frame.path,'/v1/responses')
      assert.equal(frame.type,'response.create')
      assert.equal(frame.model,automatic?'gpt-6.1-terra':model)
      assert.equal(frame.effort,effort)
      assert.equal(frame.tools,0)
      assert(Number.isInteger(frame.max)&&frame.max>0&&frame.max<=(automatic?2048:policy.maxOutput),JSON.stringify(frame))
      const trace=JSON.parse(await fs.readFile(env.ASTRA_BENCH_TRACE,'utf8'))
      assert.equal(trace.requests,frames.length)
      assert.equal(trace.complete,true)
      const charged=trace.attempts.filter(x=>x.requests>0)
      assert.equal(charged.length,1)
      assert.equal(charged[0].actual,provider+'/'+frame.model+'#'+frame.effort)
      assert.equal(charged[0].tokens.input,100)
      assert.equal(charged[0].tokens.output+charged[0].tokens.reasoning,4)
      if(automatic)assert.match(result,/^дом/,result)
      else if(wrong)assert.match(result,/НЕ ПРИНЯТО/,result)
      else assert.equal(result,'4')
    }
    await check('low')
    await check('xhigh')
    await check('low',{wrong:true})
    await check('low',{automatic:true})
    creative=true;answer='Городской маяк'
    const start=calls.length
    env.ASTRA_BENCH_TRACE=path.join(home,'creative.jsonl')
    await fs.writeFile(env.ASTRA_BENCH_TRACE,'',{mode:0o600,flag:'wx'})
    const live=await run(bin,['run','--standalone','--agent','astra-auto','--model',config.model,'--format','json',
      'Сделай так, чтобы от этого здания невозможно было оторвать взгляд'],{cwd:project,env,timeout:60000})
    const frames=calls.slice(start)
    assert.match(live.stdout,/Astra Auto · выполнено/)
    assert.deepEqual(frames.map(f=>[f.model,f.effort,f.tools]),[['gpt-6.3-astra','max',0],[model,'high',0]])
    assert.deepEqual(httpCalls,[])
    const trace=JSON.parse(await fs.readFile(env.ASTRA_BENCH_TRACE,'utf8'))
    assert(trace.complete&&trace.accepted&&trace.requests===2)
    assert.deepEqual(trace.attempts.map(x=>x.actual),frames.map(f=>provider+'/'+f.model+'#'+f.effort))
    console.log('RC8_WS_OK implicit architecture goal actually sent Astra max, independent Sol high, no classifier call')
    parallel=new Map()
    const offset=calls.length
    await fs.writeFile(path.join(configDir,'astra-auto-policy.json'),JSON.stringify({localProviders:[provider],maxRequests:4,maxOutput:1024}))
    env.ASTRA_BENCH_TRACE=path.join(home,'parallel.jsonl')
    await fs.writeFile(env.ASTRA_BENCH_TRACE,'',{mode:0o600,flag:'wx'})
    const team=await run(bin,['run','--standalone','--agent','astra-auto','--model',config.model,'--format','json',
      'Параллельно:\n1. Придумай концепцию фасада отеля\n2. Предложи архитектуру API каталога'],{cwd:project,env,timeout:60000})
    assert.match(team.stdout,/WS-JOINED/)
    assert.match(team.stdout,/Astra Auto · выполнено/)
    const sends=calls.slice(offset)
    assert.deepEqual(httpCalls,[])
    assert.equal(sends.length,4)
    assert.equal(parallel.size,0)
    assert(sends.every(f=>f.type==='response.create'&&f.path==='/v1/responses'&&!f.tools))
    const ordered=[...sends.slice(0,2).sort((a,b)=>a.stage.localeCompare(b.stage)),...sends.slice(2)]
    assert.deepEqual(ordered.map(f=>[f.stage,f.model,f.effort]),[
      ['1','gpt-6.3-astra','xhigh'],['2',model,'high'],['synthesis',model,'high'],['review','gpt-6.1-terra','high']])
    assert.match(ordered[2].input,/WS-FIRST.*WS-SECOND/)
    assert.match(ordered[3].input,/WS-JOINED/)
    const ledger=JSON.parse(await fs.readFile(env.ASTRA_BENCH_TRACE,'utf8'))
    assert(ledger.complete&&ledger.accepted&&ledger.requests===4)
    assert.deepEqual(ledger.attempts.map(a=>[a.stage,a.actual,a.requests,a.tokens.input,a.tokens.output+a.tokens.reasoning]),
      ordered.map((f,i)=>[i<2?'parallel-'+f.stage:f.stage,provider+'/'+f.model+'#'+f.effort,1,f.inputTokens,4]))
    console.log('RC11_WS_OK simultaneous specialist frames, synthesis and independent reviewer, all four efforts and token counts match')
    phases=[]
    definition.capabilities.tools=true
    config.agents['astra-auto'].permissions=['read','patch','edit','write'].map(action=>({action,resource:'*',effect:'allow'}))
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(config))
    await fs.writeFile(path.join(project,'lots.csv'),'1,old\n')
    await fs.writeFile(path.join(configDir,'astra-auto-policy.json'),JSON.stringify({localProviders:[provider],prefer:[provider+'/'+model],maxRequests:24,maxTaskRequests:72,maxOutput:1024}))
    env.ASTRA_BENCH_TRACE=path.join(home,'phases.jsonl')
    await fs.writeFile(env.ASTRA_BENCH_TRACE,'',{mode:0o600,flag:'wx'})
    const multi=await run(bin,['run','--standalone','--agent','astra-auto','--model',config.model,'--format','json',
      'Проверь таблицу Excel в файле lots.csv, замени old на done и сохрани файл. Без сети.'],{cwd:project,env,timeout:60000})
    assert.equal(phases.length,5,multi.stdout.slice(-1000))
    assert.match(phases[2].input,/Продолжай исходную задачу/)
    assert.equal(await fs.readFile(path.join(project,'lots.csv'),'utf8'),'1,done\n')
    assert.match(phases[4].input,/observedFiles.*1,done/)
    assert.doesNotMatch(phases[4].input,/Это комментарий/)
    assert.match(multi.stdout,/Astra Auto · выполнено/)
    assert.doesNotMatch(multi.stdout,/ASTRA_CONTINUE|Это комментарий/)
    assert.equal(JSON.parse(await fs.readFile(env.ASTRA_BENCH_TRACE,'utf8')).accepted,true)
    console.log('V213_WS_OK native phases, one continuation, disk readback and separate review')
    console.log('REAL_WS_OK: shipped Astra Auto, auto-discovered Terra low and preferred Sol low/xhigh confirmed on wire; incorrect 5 rejected, maxRequests=1 enforced, zero HTTP fallback.')
  }finally{
    for(const client of wss.clients)client.terminate()
    wss.close();server.close()
    await fs.rm(root,{force:true,recursive:true})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})

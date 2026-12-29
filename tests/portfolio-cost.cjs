'use strict'
// OPENCODE_BIN and ASTRA_TEST_METER must be absolute. Use a trusted baseline checkout:
// node tests/portfolio-cost.cjs --baseline /absolute/path/to/rc19
// Canned loopback transport only. Measures visible text, not live quality or subscription usage.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http')
const {parseArgs,promisify}=require('node:util'),run=promisify(require('node:child_process').execFile)
const {once}=require('node:events')
const bin=process.env.OPENCODE_BIN,meter=process.env.ASTRA_TEST_METER
const parts='1. Придумай концепцию фасада отеля\n2. Предложи архитектуру API каталога'
const drafts=[
  'Утопить окна в ритмичный ряд терракотовых рам. У входа раздвинуть ритм и продолжить рамы навесом.',
  'GET /v1/items возвращает элементы и nextCursor. GET /v1/items/{id} отдаёт карточку или 404.'
]
const final='1. Фасад отеля собран из глубоких терракотовых рам. У входа их шаг увеличивается, а верхняя грань превращается в навес.\n2. GET /v1/items принимает limit и cursor, возвращает items и nextCursor. GET /v1/items/{id} возвращает карточку или 404.'
const checks=[{id:1,ok:true,evidence:'Терракотовые рамы выделяют вход навесом.'},
  {id:2,ok:true,evidence:'Описаны пагинация и ответ 404 для карточки.'}]
const cases=[
  {id:'short-list',text:parts,answer:final,checks},
  {id:'explicit-team',text:'Параллельно:\n'+parts,answer:final,checks},
  {id:'translation',text:'Переведи на русский: The gallery opens at noon.',answer:'Галерея открывается в полдень.'},
  {id:'local-exact',text:'Вычисли: 321 × 123',answer:'39483'}
]
function content(value){
  if(typeof value==='string')return value
  if(Array.isArray(value)&&value.every(p=>p.type==='text'&&typeof p.text==='string'))return value.map(p=>p.text).join('')
  throw Error('unexpected content')
}
function serve(req,res,fixture,calls,count){
  const messages=req.messages.map(m=>({role:m.role,text:content(m.content)}))
  if(req.tools?.length||!Object.hasOwn(models,req.model))throw Error('unexpected route')
  const prompt=messages.filter(m=>m.role==='user').map(m=>m.text).join('\n')
  const lane=prompt.match(/Astra Auto · подзадача ([12])/u)?.[1]
  const role=prompt.includes('Независимая проверка.')?'review':prompt.includes('Сводка подзадач')?'synthesis':lane?'parallel-'+lane:'execution'
  const reply=role==='review'?JSON.stringify({verdict:'pass',defects:[],checks:fixture.checks}):
    lane?drafts[Number(lane)-1]:fixture.answer
  const input=messages.reduce((n,m)=>n+count(m.text),0),output=count(reply)
  const route='fixture/'+req.model+(req.reasoning_effort?'#'+req.reasoning_effort:'')
  calls.push({role,route,input,output})
  const head={id:'fixture-'+calls.length,object:'chat.completion.chunk',created:123,model:req.model}
  const chunks=[{...head,choices:[{index:0,delta:{role:'assistant',content:reply},finish_reason:null}]},
    {...head,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output}}]
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.end(chunks.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
}
const variants=['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))
const models=Object.fromEntries(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra'].map(name=>[name,
  {name,variants,limit:{context:96000,output:8192},capabilities:{tools:true,input:['text'],output:['text']}}]))
const sum=(list,field)=>list.reduce((n,c)=>n+c[field],0)
const plugin='.opencode/plugins/astra-auto'
// Snapshot both sets of shipped controller files before either arm runs.
async function snapshot(root,target){
  const version=(await fs.readFile(path.join(root,'VERSION'),'utf8')).trim()
  if(!/^\d+\.\d+\.\d+-rc\.\d+$/.test(version))throw Error('version')
  const source=path.join(root,'package/project')
  await fs.cp(path.join(source,plugin),path.join(target,plugin),{recursive:true})
  await fs.copyFile(path.join(source,'opencode.jsonc'),path.join(target,'opencode.jsonc'))
  return {version,source:target}
}
async function measure(source,home,fixture,count){
  // Reuse the same path for both sides, with a fresh isolated profile for each invocation.
  const project=path.join(home,'project'),config=path.join(home,'config','opencode')
  const env={PATH:process.env.PATH,HOME:home,USERPROFILE:home,APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'local'),
    XDG_CONFIG_HOME:path.dirname(config),XDG_CACHE_HOME:path.join(home,'cache'),XDG_STATE_HOME:path.join(home,'state'),
    XDG_DATA_HOME:path.join(home,'data'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
    OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1',ASTRA_BENCH_TRACE:path.join(home,'usage.jsonl')}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const calls=[]
  let unexpected=false
  const server=http.createServer(async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/v1/chat/completions')throw Error('unexpected endpoint')
      let data=''
      for await(const part of req)data+=part
      serve(JSON.parse(data),res,fixture,calls,count)
    }catch{unexpected=true;res.writeHead(400);res.end()}
  })
  try{
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    await fs.mkdir(config,{recursive:true})
    await fs.cp(path.join(source,plugin),path.join(project,plugin),{recursive:true})
    const shipped=JSON.parse(await fs.readFile(path.join(source,'opencode.jsonc'),'utf8'))
    const fixtureProvider={package:'@opencode/ai/providers/openai-compatible',models,
      settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'mock'}}
    const installed={model:'astra-auto/auto',default_agent:'astra-auto',
      agents:{'astra-auto':shipped.agents['astra-auto'],'astra-worker':shipped.agents['astra-worker']},
      providers:{'astra-auto':{...shipped.providers['astra-auto'],settings:{baseURL:'http://127.0.0.1:1/v1',apiKey:'mock'}},fixture:fixtureProvider}}
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(installed))
    await fs.writeFile(path.join(config,'astra-auto-policy.json'),JSON.stringify({localProviders:['fixture'],maxRequests:4,maxOutput:1024}))
    await fs.writeFile(env.ASTRA_BENCH_TRACE,'',{mode:0o600,flag:'wx'})
    const {stdout}=await run(bin,['run','--standalone','--agent','astra-auto','--model',installed.model,'--format','json',fixture.text],
      {cwd:project,env,timeout:60000,maxBuffer:2**20})
    const events=stdout.trim().split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
    const answer=events.filter(x=>x.type==='text').map(x=>x.part.text).join('').split('\n\nAstra Auto ')[0].trim()
    const trace=JSON.parse(await fs.readFile(env.ASTRA_BENCH_TRACE,'utf8'))
    const input=sum(calls,'input'),output=sum(calls,'output')
    const rows=trace.attempts.filter(a=>a.requests)
    const keys=calls.map(c=>[c.role,c.route,c.input,c.output]).sort()
    const ledger=rows.map(a=>[a.stage,a.actual,a.tokens?.input,a.tokens?.output]).sort()
    const reconciled=!unexpected&&trace.complete===true&&calls.length===trace.requests&&JSON.stringify(keys)===JSON.stringify(ledger)
    const review=calls.find(c=>c.role==='review'),writer=calls.find(c=>['synthesis','execution'].includes(c.role))
    const reviewed=!!(review&&writer&&review.route.split('#')[0]!==writer.route.split('#')[0])
    const match=answer===fixture.answer
    return {accepted:trace.accepted===true,match,reconciled,reviewed,requests:calls.length,input,output,visible:input+output,
      roles:calls.map(c=>c.role),pass:trace.accepted===true&&match&&reconciled&&(!fixture.checks||reviewed)}
  }finally{
    server.closeAllConnections()
    server.close()
    await fs.rm(home,{recursive:true,force:true})
  }
}
async function main(){
  const {values:{baseline}}=parseArgs({options:{baseline:{type:'string'}}})
  if(![baseline,bin,meter].every(s=>s&&path.isAbsolute(s)))throw Error('paths')
  const bpe=require(path.join(meter,'node_modules/js-tiktoken')).getEncoding('o200k_base')
  const count=s=>bpe.encode(s,[],[]).length
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'astra-portfolio-')))
  try{
    const {stdout}=await run(bin,['--version'],{cwd:tmp,env:{PATH:process.env.PATH,HOME:tmp,USERPROFILE:tmp,OPENCODE_DISABLE_AUTOUPDATE:'1'}})
    if(!/\bv?2\.6\.7\b/.test(stdout))throw Error('host')
    const report={mode:'scripted-loopback',host:'2.6.7',encoding:'o200k_base',qualityMeasured:false,quotaMeasured:false}
    const arms={baseline:await snapshot(baseline,path.join(tmp,'baseline')),
      current:await snapshot(path.resolve(__dirname,'..'),path.join(tmp,'current'))}
    for(const [key,{version,source}] of Object.entries(arms)){
      const results={}
      for(const fixture of cases)results[fixture.id]=await measure(source,path.join(tmp,'profile'),fixture,count)
      const rows=Object.values(results)
      report[key]={version,results,accepted:rows.filter(r=>r.accepted).length,failed:rows.filter(r=>!r.pass).length,
        requests:sum(rows,'requests'),visible:sum(rows,'visible')}
    }
    const before=report.baseline,after=report.current
    report.visibleReductionPct=before.failed||after.failed||!before.visible?null:+(100*(1-after.visible/before.visible)).toFixed(2)
    if(before.failed||after.failed)process.exitCode=1
    console.log(JSON.stringify(report,null,2))
  }finally{await fs.rm(tmp,{recursive:true,force:true})}
}
main().catch(e=>{
  const error=['paths','host','version'].includes(e.message)?e.message:'setup-or-host-failure'
  console.log(JSON.stringify({mode:'scripted-loopback',error,visibleReductionPct:null}))
  process.exitCode=1
})

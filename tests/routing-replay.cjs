// Paired transport replay. Counts POSTs seen by a loopback server, never router estimates.
// git archive 133e59b27ff0aad8f6452506a370842a0c9b20a0 package/project | tar -xf - -C /tmp/empty-baseline
// OPENCODE_BIN=/path/to/opencode node tests/routing-replay.cjs --baseline /tmp/empty-baseline
// Fixtures are deterministic. This measures routing work and expected outcomes on these
// scripts only. It cannot measure inference quality, billed tokens, latency or money.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const http=require('node:http'),assert=require('node:assert/strict')
const {parseArgs,promisify}=require('node:util'),run=promisify(require('node:child_process').execFile)
const bin=process.env.OPENCODE_BIN||'opencode'
const {values}=parseArgs({options:{baseline:{type:'string'}}})
assert(values.baseline,'Pass --baseline /absolute/path/to/old-checkout')
const current=path.resolve(__dirname,'..'),baseline=path.resolve(values.baseline)
const provider='replay-local',sol='gpt-6.2-sol',terra='gpt-6.1-terra'
const policy={providers:[],localProviders:[provider],prefer:[],maxRequests:4,maxOutput:4096,crossProviderReview:false}
const cases=[
  {id:'integer',turns:[['Вычисли 137 × 24','3288']],strict:true},
  {id:'sort',turns:[['Отсортируй: 42, -7, 42, 0, 9','-7, 0, 9, 42, 42']],strict:true},
  {id:'translation',turns:[['Переведи на русский одним словом house.','дом']]},
  {id:'review',turns:[['Переведи на русский bus. Нужна независимая проверка.','автобус']],review:true},
  {id:'json',turns:[['Верни только JSON с полем city и значением Москва.','{"city":"Москва"}']],strict:true},
  {id:'follow-up',turns:[['Напиши объявление о встрече клуба Ландыш в 18:30.','Ландыш, встреча в 18:30.'],
    ['Перенеси на 20:15.','Ландыш, встреча в 20:15.']]},
  {id:'no-reviewer',turns:[['Переведи на русский train. Обязательна независимая проверка.','поезд']],single:true,review:true},
  {id:'veto',turns:[['Переведи на русский sky. Нужна независимая проверка.','небо']],review:true,badFirst:'земля'}
]
function fixture(test,turn,messages,calls){
  const [prompt,expected]=test.turns[turn]
  const text=JSON.stringify(messages)
  const role=text.includes('Независимая проверка. История, задача и кандидат')?'review':'worker'
  assert(text.includes(prompt),'fixture received no current user prompt')
  const hasContext=test.id!=='follow-up'||!turn||text.includes('Ландыш')
  if(role==='review'){
    const reject=!!test.badFirst&&text.includes(test.badFirst)&&!text.includes(expected)
    const result=reject?{verdict:'fail',defects:['Неверный перевод']}:{verdict:'pass',defects:[]}
    return {role,hasContext,content:JSON.stringify(result)}
  }
  const bad=test.badFirst&&!calls.some(x=>x.role==='worker')
  return {role,hasContext,content:bad?test.badFirst:hasContext?expected:'Уточните название клуба.'}
}
function check(test,turn,output,calls){
  const expected=test.turns[turn][1]
  const workers=calls.filter(x=>x.role==='worker'),reviews=calls.filter(x=>x.role==='review')
  // Both a preflight refusal and an explicit provisional result are valid. No self-review.
  if(test.single)return workers.length<=1&&reviews.length===0&&/НЕ ПРИНЯТО/.test(output)&&/независим.*проверк/iu.test(output)
  if(test.review&&(!reviews.length||calls.at(-1)?.role!=='review'||
    reviews.some(r=>r.model===calls[calls.indexOf(r)-1]?.model)))return false
  if(test.badFirst&&(calls.map(c=>c.role).join(',')!=='worker,review,worker,review'||output.includes(test.badFirst)))return false
  if(test.id==='follow-up'&&turn&&(!workers.length||workers.some(c=>!c.hasContext)))return false
  if(/НЕ ПРИНЯТО/.test(output))return false
  return (test.strict?output:output.split('\n')[0])===expected
}
function envFor(home){
  const env={PATH:process.env.PATH,HOME:home,USERPROFILE:home,APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata'),
    XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),
    XDG_STATE_HOME:path.join(home,'state'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_FREE_MODELS:'1',
    OPENCODE_MODELS_URL:'http://127.0.0.1:1',OPENCODE_DISABLE_AUTOUPDATE:'1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  return env
}
async function replay(checkout,workspace){
  const source=path.join(workspace,'source'),plugin='.opencode/plugins/astra-auto'
  await fs.cp(path.join(checkout,'package/project',plugin),path.join(source,plugin),{recursive:true})
  await fs.copyFile(path.join(checkout,'package/project/opencode.jsonc'),path.join(source,'opencode.jsonc'))
  const shipped=JSON.parse(await fs.readFile(path.join(source,'opencode.jsonc'),'utf8'))
  const version=(await fs.readFile(path.join(source,plugin,'core.ts'),'utf8')).match(/export const VERSION\s*=\s*"([^"]+)"/)?.[1]
  assert(version,'No Astra Auto version in '+source)
  const results=[]
  let live,error
  const server=http.createServer(async(req,res)=>{
    try{
      assert.equal(req.method,'POST')
      assert.equal(req.url,'/v1/chat/completions')
      assert(live,'unexpected background request')
      let body=''
      for await(const part of req)body+=part
      const input=JSON.parse(body),{test,turn,calls}=live
      assert(live.models.includes(input.model),'unexpected model '+input.model)
      assert(!input.tools?.length,'unexpected tools')
      const {role,hasContext,content}=fixture(test,turn,input.messages,calls)
      calls.push({role,model:input.model,effort:input.reasoning_effort??null,hasContext})
      assert(calls.length<=policy.maxRequests,'request budget exceeded')
      const chunk={id:'fixture-'+calls.length,object:'chat.completion.chunk',created:123,model:input.model}
      const events=[{...chunk,choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
        {...chunk,choices:[{index:0,delta:{},finish_reason:'stop'}]}]
      res.writeHead(200,{'content-type':'text/event-stream'})
      res.end(events.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
    }catch(e){error??=e;res.writeHead(400);res.end('fixture rejected request')}
  })
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
    for(const test of cases){
      const root=path.join(workspace,test.id),project=path.join(root,'project')
      const env=envFor(path.join(root,'home')),configDir=path.join(env.XDG_CONFIG_HOME,'opencode')
      await fs.mkdir(configDir,{recursive:true})
      await fs.writeFile(path.join(configDir,'astra-auto-policy.json'),JSON.stringify(policy))
      await fs.cp(path.join(source,plugin),path.join(project,plugin),{recursive:true})
      const models=test.single?[sol]:[sol,terra]
      const variants=['low','medium','high','xhigh'].map(id=>({id,settings:{reasoningEffort:id}}))
      const catalog=Object.fromEntries(models.map(name=>[name,{name,limit:{context:64000,output:8192},variants,
        capabilities:{tools:false,input:['text'],output:['text']}}]))
      const mock={name:'Replay',package:'@opencode/ai/providers/openai-compatible',models:catalog,
        settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'fixture-only'}}
      const config={model:'astra-auto/auto',default_agent:'astra-auto',
        agents:{'astra-auto':shipped.agents['astra-auto'],'astra-worker':shipped.agents['astra-worker']},
        providers:{'astra-auto':shipped.providers['astra-auto'],[provider]:mock}}
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(config))
      let session
      const turns=[]
      for(const [turn,[prompt]] of test.turns.entries()){
        const calls=[]
        live={test,turn,calls,models}
        const {stdout}=await run(bin,['run','--standalone','--agent','astra-auto','--model',config.model,
          '--format','json',...(session?['--session',session]:[]),prompt],{cwd:project,env,timeout:60000,maxBuffer:2**20})
        live=null
        if(error)throw error
        const events=stdout.split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
        const id=events.find(e=>e.sessionID)?.sessionID
        assert(id&&(!session||session===id),'session continuity failed')
        session=id
        const output=events.filter(e=>e.type==='text').map(e=>e.part.text).join('').trim()
        assert(output&&!events.some(e=>e.type==='error'),'missing CLI output')
        turns.push({ok:check(test,turn,output,calls),calls,output})
      }
      const result={id:test.id,ok:turns.every(t=>t.ok),requests:turns.reduce((n,t)=>n+t.calls.length,0),turns}
      results.push(result)
      console.error(version,test.id,result.requests,result.ok?'pass':'fail')
    }
    const calls=results.flatMap(r=>r.turns.flatMap(t=>t.calls))
    return {version,passed:results.filter(r=>r.ok).length,requests:calls.length,reviews:calls.filter(c=>c.role==='review').length,results}
  }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})}
}
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'astra-routing-replay-'))
  try{
    const host=(await run(bin,['--version'],{cwd:root,env:envFor(root),timeout:10000})).stdout.trim()
    assert(/\b[v]?2\.6\.7\b/.test(host),'Expected OpenCode v2.6.7, got '+host)
    const pair=await Promise.allSettled([replay(baseline,path.join(root,'A')),replay(current,path.join(root,'B'))])
    for(const arm of pair)if(arm.status==='rejected')throw arm.reason
    const [before,after]=pair.map(x=>x.value)
    const delta=before.requests-after.requests
    console.log(JSON.stringify({host,tasks:cases.length,turns:cases.reduce((n,c)=>n+c.turns.length,0),policy,before,after,
      fewerRequests:delta,reductionPercent:before.requests?Math.round(delta*1000/before.requests)/10:null},null,2))
    if(after.passed!==cases.length)process.exitCode=1
  }finally{await fs.rm(root,{force:true,recursive:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})

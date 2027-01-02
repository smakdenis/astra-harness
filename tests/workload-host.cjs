'use strict'
// Exercise all three arms on OpenCode. Synthetic values ONLY. The server
// replays reference answers to check control flow, never score real models.
const assert=require('node:assert/strict')
const http=require('node:http'),path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {once}=require('node:events')
const {benchmark,fixedReviewPlan}=require('./paired-bench.cjs')
function reviewReply(prompt){
  const approval={verdict:'pass',defects:[]}
  if(prompt.includes('"checks"'))approval.checks=[
    {id:1,ok:true,evidence:'Сверены исходные значения в условии.'},
    {id:2,ok:true,evidence:'Итог воспроизведён по данным задачи.'}]
  return approval
}
const suite=require('./workload-suite.cjs')
async function main(){
  const bin=process.env.OPENCODE_BIN
  assert(bin&&path.isAbsolute(bin))
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-workload-'))
  const env={PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:path.join(dir,'config'),
    XDG_CACHE_HOME:path.join(dir,'cache'),XDG_DATA_HOME:path.join(dir,'data'),XDG_STATE_HOME:path.join(dir,'state'),
    APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'localappdata'),OPENCODE_DISABLE_MODELS_FETCH:'1',
    OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const seed=21021,work=suite.generate(seed),calls=[]
  const models=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna']
  // Check the strict response shape before starting any expensive CLI sessions.
  for(const task of work.filter(t=>t.requireReview)){
    const plan=fixedReviewPlan(task.turns.map(text=>({role:'user',text})),JSON.stringify(task.expected))
    assert(plan.approve(JSON.stringify(reviewReply(plan.prompt))),task.id+' invalid review fixture')
  }
  const server=http.createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    const input=JSON.parse(body)
    assert.equal(req.url,'/v1/chat/completions')
    assert(models.includes(input.model)&&!input.tools?.length)
    const prompt=input.messages.filter(m=>m.role==='user').map(m=>typeof m.content==='string'?m.content:m.content.map(p=>p.text).join('')).join('\n')
    const isReview=prompt.includes('Независимая проверка.')
    const task=work.find(t=>t.turns.some(q=>prompt.includes(q.slice(0,32))))
    assert(task,'unknown prompt on loopback')
    const last=prompt.includes(task.turns.at(-1).slice(0,32))
    const answer=isReview?reviewReply(prompt):last?task.expected:task.initial
    const content=JSON.stringify(answer)
    calls.push({id:task.id,isReview,model:input.model})
    const prefix={id:'fixture',object:'chat.completion.chunk',created:123,model:input.model}
    const rows=[{...prefix,choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
      {...prefix,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}}]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(rows.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  try{
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const cfg=path.join(env.XDG_CONFIG_HOME,'opencode')
    fs.mkdirSync(cfg,{recursive:true})
    const provider={name:'Local',package:'@opencode/ai/providers/openai-compatible',
      settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'mock'},
      models:Object.fromEntries(models.map(name=>[name,{name,
        variants:['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}})),
        limit:{context:96000,output:8192},capabilities:{tools:false,input:['text'],output:['text']}}]))}
    fs.writeFileSync(path.join(cfg,'opencode.jsonc'),JSON.stringify({providers:{fixture:provider}}))
    fs.writeFileSync(path.join(cfg,'astra-auto-policy.json'),JSON.stringify({localProviders:['fixture'],maxOutput:1024,maxRequests:3}))
    const report=await benchmark({bin,env,workload:true,seed,equalReview:true,limit:work.length,maxRequests:3,ceiling:78,
      fixed:'fixture/'+models[0]+'#high',secondFixed:'fixture/'+models[1]+'#high',reviewer:'fixture/'+models[2]+'#high',
      run:true,authorize:true,progress:n=>console.log(n,work[n-1].id,calls.length)})
    assert.equal(report.totalGenerationRequests,calls.length)
    const failures=[]
    for(const p of report.pairs){
      for(const key of ['fixed','auto','secondFixed']){
        if(!p[key].pass)failures.push([p.id,key,p[key].correct,p[key].accepted,p[key].reviewObserved])
        assert.equal(p[key].turns.length,work.find(t=>t.id===p.id).turns.length)
      }
    }
    assert.deepEqual(failures,[])
    assert.equal(report.summary.auto.missingRequiredReview,0)
    assert.equal(calls.filter(c=>c.isReview).length,12)
    assert.equal(report.target20.comparable,true,report.target20.reason)
    assert.equal(report.target20.met,false)
    console.log('RC21_WORKLOAD_HOST_OK',report.limit,'tasks',report.turns,'turns per arm',calls.length,'loopback calls, no live claims')
  }finally{
    server.closeAllConnections()
    server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})

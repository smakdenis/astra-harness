'use strict'
// Opt-in adversarial *grader* fixture. The isolated loopback worker always returns
// an empty container. The simulated reviewer approves even incorrect answers.
// No inference provider, account, model download or external network is needed.
const test=require("node:test"),assert=require("node:assert/strict"),path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {benchmark}=require('./paired-bench.cjs')
test('external grading catches wrong answers even after a favorable review',async t=>{
  assert(process.env.OPENCODE_BIN&&path.isAbsolute(process.env.OPENCODE_BIN),'Set OPENCODE_BIN to an absolute OpenCode CLI path')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paired-host-'))
  const env={PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:path.join(dir,'config'),
    XDG_CACHE_HOME:path.join(dir,'cache'),XDG_DATA_HOME:path.join(dir,'data'),XDG_STATE_HOME:path.join(dir,'state'),
    APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'localappdata'),OPENCODE_DISABLE_MODELS_FETCH:'1',
    OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const calls=[]
  const server=require('node:http').createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    const input=JSON.parse(body)
    calls.push({model:input.model,reasoning:input.reasoning_effort,maxTokens:input.max_tokens??input.max_completion_tokens,tools:input.tools?.length??0})
    const content=/Ищи ошибки и неподтверждённые|Реши исходную задачу независимо/.test(JSON.stringify(input.messages))?'{"verdict":"pass","defects":[]}':JSON.stringify(input.messages).includes('JSON-массив')?'[]':'{}'
    const prefix={id:'fixture',object:'chat.completion.chunk',created:123,model:input.model}
    const rows=[{...prefix,choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
      {...prefix,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}}]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(rows.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true})})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const cfg=path.join(env.XDG_CONFIG_HOME,'opencode'),policyFile=path.join(cfg,'astra-auto-policy.json')
  fs.mkdirSync(cfg,{recursive:true})
  const definition={name:'Test',variants:['low','xhigh'].map(id=>({id,settings:{reasoningEffort:id}})),
    limit:{context:64000,output:8192},capabilities:{tools:false,input:['text'],output:['text']}}
  const provider={name:'Local',package:'@opencode/ai/providers/openai-compatible',
    settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'mock'},
    models:{sample:definition,sibling:{...definition,name:'Sibling'}}}
  fs.writeFileSync(path.join(cfg,'opencode.jsonc'),JSON.stringify({providers:{fixture:provider}}))
  require('node:child_process').execFileSync(process.execPath,[path.resolve(__dirname,'../package/global-team.cjs'),cfg,path.join(dir,'unused')],{cwd:dir,env})

  fs.writeFileSync(policyFile,JSON.stringify({localProviders:['fixture'],maxOutput:1024,maxRequests:4}))
  const result=await benchmark({env,bin:path.resolve(process.env.OPENCODE_BIN),fixed:'fixture/sample#xhigh',secondFixed:'fixture/sibling#low',run:true,authorize:true,seed:5179,challenge:true,limit:6,maxRequests:2,ceiling:32})
  console.log({falseAccepted:result.summary.falseAccepted,requests:result.totalGenerationRequests,
    reviewRequests:result.summary.auto.reviewRequests,missingRequiredReview:result.summary.missingRequiredReview})
  for(const key of ['fixed','secondFixed','auto'])assert(result.pairs.every(p=>!p[key].correct&&!p[key].pass))
  assert(result.pairs.filter(p=>p.kind!=='code').every(p=>!p.auto.accepted))
  assert.equal(result.summary.falseAccepted,0)
  assert(result.summary.auto.reviewRequests>=1)
  assert(result.totalGenerationRequests<=32)
  assert.equal(calls.length,result.totalGenerationRequests)
  assert(calls.every(c=>!c.tools))
})
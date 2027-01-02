'use strict'
// Transport calibration ONLY. The isolated loopback server always supplies
// canned answers for each turn and a positive verdict.
// Synthetic usage counts only visible message and reply text. It cannot
// establish reasoning ability, real model savings, quota or billing.
const test=require("node:test"),assert=require("node:assert/strict"),path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {benchmark}=require('./paired-bench.cjs')
test('Loopback calibration with canned responses, no inference',async t=>{
  assert(process.env.OPENCODE_BIN&&path.isAbsolute(process.env.OPENCODE_BIN),'Set OPENCODE_BIN to an absolute OpenCode CLI path')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paired-host-'))
  const env={PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:path.join(dir,'config'),
    XDG_CACHE_HOME:path.join(dir,'cache'),XDG_DATA_HOME:path.join(dir,'data'),XDG_STATE_HOME:path.join(dir,'state'),
    APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'localappdata'),OPENCODE_DISABLE_MODELS_FETCH:'1',
    OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const meterRoot=process.env.ASTRA_TEST_METER
  assert(meterRoot&&path.isAbsolute(meterRoot),'Set ASTRA_TEST_METER to the absolute path of the isolated tokenizer install')
  const bpe=require(path.join(meterRoot,'node_modules/js-tiktoken')).getEncoding('o200k_base')
  const count=s=>bpe.encode(s,[],[]).length
  const queue=[]
  const first=require('./review-challenge.cjs').initialAnswers(5179)
  const calls=[]
  const server=require('node:http').createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    const input=JSON.parse(body)
    calls.push({model:input.model,reasoning:input.reasoning_effort,maxTokens:input.max_tokens??input.max_completion_tokens,tools:input.tools?.length??0})
    const q=JSON.stringify(input.messages)
    const ex=queue.find(t=>t.turns.some(x=>q.includes(x.slice(0,15))))
    const expected=ex?.turns.length===2&&!q.includes(ex.turns[1].slice(0,15))?first.get(ex.id):ex?.expected
    const content=q.includes('Ищи ошибки и неподтверждённые')?'{"verdict":"pass","defects":[]}':JSON.stringify(expected??{})
    const n=input.messages.reduce((n,m)=>n+count(m.content),0)
    const o=count(content)
    const prefix={id:'fixture',object:'chat.completion.chunk',created:123,model:input.model}
    const rows=[{...prefix,choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
      {...prefix,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:n,completion_tokens:o,total_tokens:n+o}}]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(rows.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true})})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const cfg=path.join(env.XDG_CONFIG_HOME,'opencode'),policyFile=path.join(cfg,'astra-auto-policy.json')
  fs.mkdirSync(cfg,{recursive:true})
  const padded=process.env.ASTRA_FIXTURE_GLOBAL==='1'
  if(padded)fs.writeFileSync(path.join(cfg,'AGENTS.md'),'Fixture only. '+ 'alpha '.repeat(680))
  const definition={name:'Test',variants:['low','xhigh'].map(id=>({id,settings:{reasoningEffort:id}})),
    limit:{context:64000,output:8192},capabilities:{tools:false,input:['text'],output:['text']}}
  const provider={name:'Local',package:'@opencode/ai/providers/openai-compatible',
    settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'mock'},
    models:{sample:definition,sibling:{...definition,name:'Sibling'},judge:{...definition,name:'Judge'}}}
  fs.writeFileSync(path.join(cfg,'opencode.jsonc'),JSON.stringify({providers:{fixture:provider}}))
  require('node:child_process').execFileSync(process.execPath,[path.resolve(__dirname,'../package/global-team.cjs'),cfg,path.join(dir,'unused')],{cwd:dir,env})

  fs.writeFileSync(policyFile,JSON.stringify({localProviders:['fixture'],maxOutput:1024,maxRequests:4}))

  for(const suite of ['review-challenge','operations']){
    const start=calls.length
    queue.length=0
    queue.push(...require('./'+suite+'.cjs').generate(5179))
    const result=await benchmark({env,bin:path.resolve(process.env.OPENCODE_BIN),meterRoot,fixed:'fixture/sample#xhigh',secondFixed:'fixture/sibling#low',reviewer:'fixture/judge#low',equalReview:true,run:true,authorize:true,seed:5179,challenge:suite==='review-challenge',operations:suite==='operations',limit:6,maxRequests:2,ceiling:suite==='review-challenge'?36:24})
    assert.equal(result.totalGenerationRequests,calls.length-start)
    assert.ok(calls.every(c=>c.tools===0))
    for (const k of ['fixed','secondFixed','auto']){
       const arm=k==='secondFixed'?result.vsSecondFixed.fixed:result.summary[k]
       const m=arm.inputMeter
       assert.equal(arm.passed,6,'Canned reply mismatch')
       assert.equal(arm.missingRequiredReview,0)
       assert.equal(m.profiles,arm.requests)
       assert.equal(m.residual,0)
       if(padded)assert.ok(m.coreInstructions>=arm.requests*680)
       console.log(suite,k,{requests:arm.requests,visibleInput:m.visible,withCannedOutput:arm.all})
    }
    console.log('Synthetic text savings only, %',result.summary.savingPctPerPass.all,result.vsSecondFixed.savingPctPerPass.all)
  }
})

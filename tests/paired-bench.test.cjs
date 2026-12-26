'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),path = require('node:path'),os = require('node:os')
const {benchmark,measure,summarize} = require('./paired-bench.cjs')
const fixed='mock/sol#high', sessionID='case-id'
const zero={input:0,output:0,reasoning:0,cache:{read:0,write:0}}
const tokens={input:13,output:5,reasoning:2,cache:{read:9,write:1}}
const attempt=(role,requested,cost)=>({role,requested,actual:requested,cost,tokens,requests:1})
const events=(usage=zero,cost=0)=>[
  {type:'step_start',sessionID},
  {type:'text',sessionID,part:{text:'4'}},
  {type:'step_finish',sessionID,part:{reason:'stop',tokens:usage,cost}}
].map(x=>JSON.stringify(x)).join('\n')
function fixture(attempts=[]){
  const wire=attempts.flatMap(a=>Array.from({length:a.requests},()=>({request:a.requested})))
  return {stdout:events(),wire,limit:4,trace:[{v:1,sessionID,complete:true,accepted:true,requests:wire.length,attempts}]}
}

test('dry by default, diverse, reproducible, bounded and blind',async()=>{
  const opt={fixed,seed:421,limit:6,bin:'never-call-this'}
  const plan=await benchmark(opt)
  assert.equal(plan.dryRun,true)
  assert.equal(plan.requestCeiling,plan.turns*9)
  assert.equal(plan.families.length,6)
  const holdout=await benchmark({...opt,offset:8,limit:32})
  assert.equal(holdout.families.length,8)
  const reserved=require('./blind-suite.cjs').generate(opt.seed).slice(8)
  assert.equal(holdout.suiteHash,require('node:crypto').createHash('sha256').update(JSON.stringify(reserved)).digest('hex'))
  assert.equal(holdout.turns+(await benchmark({...opt,limit:8})).turns,(await benchmark({...opt,limit:40})).turns)
  await assert.rejects(benchmark({...opt,offset:8,limit:33}),/--limit/)
  await assert.rejects(benchmark({...opt,offset:-1}),/--offset/)
  assert.deepEqual(await benchmark(opt),plan)
  assert.notEqual((await benchmark({...opt,seed:422})).suiteHash,plan.suiteHash)
  assert.doesNotMatch(JSON.stringify(plan),/prompt|expected|answer/)
  for(const override of [{authorize:false},{fixed:'astra-auto/auto'},{limit:undefined},{maxRequests:0},{limit:0},{maxRequests:25}]){
    await assert.rejects(benchmark({...opt,run:true,authorize:true,...override}),/--limit|--max-requests|--fixed/)
  }
})

test('fixed model and variant must agree on wire, assistant and requested route',()=>{
  const sample={fixed,stdout:events(tokens),wire:[{request:fixed},{sessionID,actual:fixed}],limit:1}
  const {metrics,text}=measure(sample)
  assert.equal(text,'4')
  assert.equal(metrics.uncached,20)
  assert.equal(metrics.all,30)
  assert.equal(metrics.cost,null)
  for(const wire of [[],[{request:fixed}],[{request:fixed},{sessionID,actual:'mock/sol#low'}],
    [{request:'mock/sol'},sample.wire[1]],[...sample.wire,{request:fixed}]])assert.throws(()=>measure({...sample,wire}))
})

test('all retries and review count, zero subscription price stays unknown, deterministic result is free',()=>{
  const calls=[attempt('worker','mock/small',.25),attempt('worker',fixed,.25),attempt('review','mock/other',.5)]
  const {metrics}=measure(fixture(calls))
  assert.deepEqual([metrics.requests,metrics.uncached,metrics.all,metrics.cost],[3,60,90,1])
  calls[1].cost=0
  assert.equal(measure(fixture(calls)).metrics.cost,null)
  const local=measure(fixture()).metrics
  assert.deepEqual([local.requests,local.uncached,local.all,local.cost],[0,0,0,0])
})

test('incomplete or inconsistent telemetry must not produce a savings figure',()=>{
  for(const edit of [
    r=>r.trace=[],r=>r.trace.push(r.trace[0]),r=>r.trace[0].complete=false,
    r=>r.trace[0].requests++,r=>r.trace[0].attempts[0].actual=null,
    r=>r.trace[0].attempts[0].tokens=null,r=>r.trace[0].attempts[0].tokens=zero,
    r=>r.trace[0].attempts[0].role='review',r=>r.trace[0].attempts.push({...attempt('worker',fixed,null),requests:0}),
    r=>r.trace[0].attempts[0].tokens={...tokens,input:2**53},
    r=>r.wire[0].request='mock/other',r=>r.wire=[],r=>r.prior='wrong',
    r=>r.stdout=events(tokens),r=>r.stdout=events().replace('"stop"','"length"'),
    r=>r.stdout+='\n'+JSON.stringify({type:'tool_use',sessionID}),r=>r.stdout+='\ninvalid'
  ]){
    const sample=fixture([attempt('worker',fixed,.25)])
    edit(sample)
    assert.throws(()=>measure(sample),String(edit))
  }
})

test('paired regressions, latencies and costs per pass include all failed tasks',()=>{
  const row=(ms,uncached,correct,accepted,cost)=>({ms,uncached,all:uncached*2,requests:1,correct,accepted,pass:correct&&accepted,cost})
  const pairs=[{id:'a',fixed:row(30,10,true,true,1),auto:row(20,5,false,true,null)},
               {id:'b',fixed:row(10,30,false,true,2),auto:row(40,5,true,true,1)}]
  const s=summarize(pairs)
  assert.deepEqual([s.fixed.p50ms,s.fixed.p95ms,s.auto.p50ms,s.auto.p95ms],[10,30,20,40])
  assert.deepEqual([s.wins,s.losses,s.falseAccepted,s.qualityDelta],[1,1,1,0])
  assert.deepEqual(s.savingPctPerPass,{uncached:75,all:75,reportedUSD:null})
  assert.equal(summarize([pairs[0]]).savingPctPerPass.all,null)
  assert.equal(s.pairedExactP,1)
  assert.equal(summarize(Array.from({length:6},(_,id)=>({...pairs[0],id}))).pairedExactP,2/64)
  assert.throws(()=>summarize([pairs[0],pairs[0]]))
})

test('standalone process uses a private workspace, resumes one arm only and never persists raw data',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paired-fixture-'))
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  const script=path.join(dir,'fixture.cjs'),out=path.join(dir,'result.json')
  // Load a synthetic CLI in a clean Node child. No real OpenCode binary or network.
  fs.writeFileSync(script,`
    const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
    const env=process.env,args=[path.basename(process.argv[1]),...process.argv.slice(2)],fixed=env.ASTRA_PAIR_FIXED
    const sessionID=fixed?'fixed-id':'auto-id',trace=env.ASTRA_BENCH_TRACE
    const log=o=>fs.appendFileSync(env.ASTRA_PAIR_LOG,JSON.stringify(o)+'\\n')
    assert.deepEqual(args.slice(0,4),['run','--standalone','--format','json'])
    assert.equal(args.includes('--session'),args.at(-1)==='synthetic-followup')
    if(args.includes('--session'))assert.equal(args[args.indexOf('--session')+1],sessionID)
    assert.deepEqual(fs.readdirSync('.').sort(),['.opencode','opencode.jsonc'])
    assert.ok(fs.existsSync('.opencode/plugins/paired-gate/index.ts'))
    assert.ok(!JSON.stringify(args).includes('secret-oracle'))
    if(fixed){
      log({request:fixed});log({sessionID,actual:fixed})
    }else{
      assert.ok(path.isAbsolute(trace)&&!trace.startsWith(process.cwd()+path.sep))
      assert.equal(fs.statSync(trace).size,0)
      fs.appendFileSync(trace,JSON.stringify({v:1,sessionID,requests:0,attempts:[],complete:true,accepted:true})+'\\n')
    }
    const tokens=fixed?${JSON.stringify(tokens)}:${JSON.stringify(zero)}
    const emit=o=>fs.writeSync(1,JSON.stringify({sessionID,...o})+'\\n')
    emit({type:'text',part:{text:'private-output'}})
    emit({type:'step_finish',part:{reason:'stop',tokens,cost:0}})
    process.exit(0)
  `)
  const suite={
    generate:()=>[{kind:'conversation',id:'case',turns:['synthetic-first','synthetic-followup'],expected:'secret-oracle'}],
    grade:(task,a)=>task.expected==='secret-oracle'&&a==='private-output'
  }
  const opts={run:true,authorize:true,suite,fixed,limit:1,out,bin:process.execPath,
    env:{...process.env,XDG_CONFIG_HOME:dir,NODE_OPTIONS:'--require='+JSON.stringify(script)}}
  const report=await benchmark(opts)
  assert.equal(report.complete,true)
  assert.deepEqual([report.summary.fixed.requests,report.summary.auto.requests,report.summary.auto.passed],[2,0,1])
  const saved=fs.readFileSync(out,'utf8')
  assert.deepEqual(JSON.parse(saved),report)
  assert.doesNotMatch(saved,/private-output|secret-oracle|synthetic-first|fixed-id|auto-id/)
  await assert.rejects(benchmark(opts),/EEXIST/)
  assert.equal(fs.readFileSync(out,'utf8'),saved)
  const interrupted=path.join(dir,'interrupted.json')
  await assert.rejects(benchmark({...opts,out:interrupted,bin:path.join(dir,'missing')}),/fixed turn 1/)
  const partial=JSON.parse(fs.readFileSync(interrupted,'utf8'))
  assert.equal(partial.complete,false)
  assert.equal(partial.summary,undefined)
})

test('actual OpenCode on loopback reconciles fixed, local, follow-up, review and denied routes',
  {skip:!process.env.OPENCODE_BIN,timeout:150000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paired-host-'))
  const env={PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:path.join(dir,'config'),
    XDG_CACHE_HOME:path.join(dir,'cache'),XDG_DATA_HOME:path.join(dir,'data'),XDG_STATE_HOME:path.join(dir,'state'),
    APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'localappdata'),OPENCODE_DISABLE_MODELS_FETCH:'1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  const calls=[]
  const server=require('node:http').createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    const input=JSON.parse(body)
    calls.push({model:input.model,reasoning:input.reasoning_effort,maxTokens:input.max_tokens??input.max_completion_tokens,tools:input.tools?.length??0})
    const content=JSON.stringify(input.messages).includes('Ищи ошибки и неподтверждённые')?'{"verdict":"pass","defects":[]}':'4'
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
  const suite={
    generate:()=>[
      {kind:'math',id:'local',turns:['calculate 2+2']},
      {kind:'reply',id:'conversation',turns:['Подтверди значение четыре, только число','Теперь повтори ответ, только число']},
      {kind:'review',id:'checked',turns:['Сколько букв в слове луна? Только число. Независимая проверка.']}
    ],
    grade:(_,answer)=>answer==='4'
  }
  const opts={env,bin:path.resolve(process.env.OPENCODE_BIN),fixed:'fixture/sample#xhigh',run:true,authorize:true,suite,limit:3}
  fs.writeFileSync(policyFile,JSON.stringify({discover:false,providers:[]}))
  await assert.rejects(benchmark(opts))
  assert.equal(calls.length,0)
  fs.writeFileSync(policyFile,JSON.stringify({localProviders:['fixture'],maxOutput:1024,maxRequests:4}))
  const report=await benchmark(opts)
  const {fixed,auto}=report.summary
  assert.deepEqual(report.pairs.map(p=>p.auto.turns.map(t=>t.requests)),[[0],[1,1],[2]])
  assert.deepEqual(report.pairs.at(-1).auto.turns[0].attempts.map(t=>t.role),['worker','review'])
  assert.deepEqual([fixed.passed,auto.passed,fixed.all,auto.all,auto.reportedUSD],[3,3,84,84,null])
  assert.equal(calls.length,fixed.requests+auto.requests)
  assert.ok(calls.every(c=>!c.tools&&c.maxTokens===1024))
  assert.equal(calls[0].reasoning,'xhigh')
  assert.equal(calls[1].reasoning,'low')
  assert.notEqual(calls.at(-1).model,calls.at(-2).model)
})

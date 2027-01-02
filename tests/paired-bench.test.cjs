'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),path = require('node:path'),os = require('node:os')
const {benchmark,measure,summarize,chatgptGate} = require('./paired-bench.cjs')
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
  assert.equal(plan.suite,'blind-suite')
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

test('challenge CLI dry-run is distinct from calibration, bounded and blind',async()=>{
  const args=[path.resolve(__dirname,'paired-bench.cjs'),'--dry-run','--challenge','--seed','421','--chatgpt-only',
    '--fixed','openai/gpt-6.3-astra#high','--second-fixed','openai/gpt-6.1-terra#medium',
    '--limit','6','--max-requests','3','--ceiling','40']
  const plan=JSON.parse(require('node:child_process').execFileSync(process.execPath,args,{encoding:'utf8'}))
  assert.equal(plan.suite,'review-challenge')
  assert.equal(plan.requestCeiling,40)
  assert.equal(plan.turns,8)
  assert.notEqual(plan.suiteHash,(await benchmark({seed:421,limit:6})).suiteHash)
  assert.doesNotMatch(JSON.stringify(plan),/prompt|expected|answer/)
  await assert.rejects(benchmark({suite:{},challenge:true}),/override/)
})

test('fixed model and variant must agree on wire, assistant and requested route',()=>{
  const sample={fixed,stdout:events(tokens),wire:[{request:fixed},{sessionID,actual:fixed}],limit:1}
  const {metrics,text}=measure(sample)
  assert.equal(text,'4')
  assert.equal(metrics.uncached,20)
  assert.equal(metrics.all,30)
  assert.equal(metrics.cost,null)
  assert.deepEqual(metrics.tokens,{input:13,output:5,reasoning:2,cacheRead:9,cacheWrite:1})
  assert.deepEqual(metrics.attempts[0].tokens,metrics.tokens)
  for(const wire of [[],[{request:fixed}],[{request:fixed},{sessionID,actual:'mock/sol#low'}],
    [{request:'mock/sol'},sample.wire[1]],[...sample.wire,{request:fixed}]])assert.throws(()=>measure({...sample,wire}))
})

test('ChatGPT-only fixed routes use a stable suite hash across baselines',async()=>{
  const opts={chatgptOnly:true,seed:421,limit:8,maxRequests:3}
  const a=await benchmark({...opts,fixed:'openai/gpt-6.3-astra#high'})
  const b=await benchmark({...opts,fixed:'openai/gpt-6.1-terra#medium'})
  assert.equal(a.suiteHash,b.suiteHash)
  assert.equal(a.chatgptOnly,true)
  assert.equal(a.requestCeiling,40)
  for(const fixed of ['other/gpt-6.1-terra#medium','openai/gpt-6.2-sol-fast#low','openai/gpt-6.3-astra#persistent','openai/gpt-6.1-terra-pro']){
    await assert.rejects(benchmark({...opts,fixed}),/chatgpt-only/)
  }
})

test('ChatGPT-only gates both transports before sending and denies fallback after violation',async()=>{
  const model={providerID:'openai',id:'gpt-6.2-sol',variant:'high'}
  const ref=m=>m.providerID+'/'+m.id+'#'+m.variant
  const core={sessionID:'unit',kind:'primary',model}
  const request=(payload={},url='https://chatgpt.com/backend-api/codex/responses')=>({...core,request:new Request(url,{
    method:'POST',body:JSON.stringify({model:model.id,...payload})
  })})
  const socket={...core,url:'wss://chatgpt.com/backend-api/codex/responses'}
  const send={...core,frame:JSON.stringify({type:'response.create',model:model.id})}
  const mock=(opts={})=>{
    const records=[]
    const ctx={provider:{list:async()=>({data:[{id:'openai',...opts.provider}]})},
      integration:{connection:{active:async()=>({type:'credential',method:'oauth',...opts.link})}}}
    return {...chatgptGate(ctx,x=>records.push(x),ref,opts.routes),records}
  }
  const ok=mock()
  const post=request({service_tier:'default'})
  assert.equal(await ok.wire(post),null)
  assert.equal(post.request.redirect,'error')
  await ok.handshake(socket)
  const ws=reasoning=>({...send,frame:JSON.stringify({...JSON.parse(send.frame),reasoning})})
  assert.equal(await ok.wire(send),null)
  assert.equal(await ok.wire(ws({effort:'high'})),'high')
  assert.equal(await ok.wire(request({reasoning:{effort:'high'},input:'private'})),'high')
  assert.equal(await ok.wire(request({reasoning_effort:'high'})),'high')
  assert.equal(ok.records.length,0)
  const routes=new Set([ref(model)])
  const locked=mock({routes})
  assert.equal(await locked.wire(request({reasoning:{effort:'high'},tools:[]})),'high')
  await assert.rejects(locked.wire(request()),/rejected/)
  await assert.rejects(mock({routes:new Set()}).wire(request({reasoning_effort:'high'})),/rejected/)
  await assert.rejects(mock({routes:new Set()}).handshake(socket),/rejected/)
  await assert.rejects(mock().handshake({...socket,url:socket.url.replace('wss:','https:')}),/rejected/)
  const wrongWS=mock()
  await wrongWS.handshake(socket)
  await assert.rejects(wrongWS.wire(ws({effort:'low'})),/rejected/)
  await assert.rejects(wrongWS.wire(request()),/rejected/)
  assert.deepEqual(wrongWS.records,[{denied:true}])
  for(const opts of [{link:{method:'key'}},{link:{type:'env'}},{link:{status:{status:'needs_auth'}}},
    {provider:{activation:'disabled'}},{provider:{integrationID:'other'}}]){
    const bad=mock(opts)
    await assert.rejects(bad.wire(request()),/rejected/)
    await assert.rejects(bad.handshake(socket),/rejected/)
  }
  for(const msg of [send,request({service_tier:'priority'}),request({fast:true}),request({model:'other'}),
    request({reasoning:{effort:'xhigh'}}),request({reasoning_effort:'medium'}),
    request({reasoning:{effort:'high'},reasoning_effort:'low'}),request({reasoning:{effort:[]}}),
    request({},'https://api.openai.com/v1/responses'),request({},'https://chatgpt.com/unrelated'),
    request({tools:[{type:'web_search'}]}),request({models:['backup']}),request({background:true}),
    request({},'https://example.test/'),{...request(),model:{...model,providerID:'other'}},
    {...request(),model:{...model,id:'gpt-6.2-sol-ultrafast'}}]){
    const bad=mock()
    await assert.rejects(bad.wire(msg),/rejected/)
    await assert.rejects(bad.wire(request()),/rejected/)
    assert.deepEqual(bad.records,[{denied:true}])
  }
  const bad=mock()
  await bad.handshake(socket)
  await assert.rejects(bad.wire({...send,frame:JSON.stringify({...JSON.parse(send.frame),service_tier:'flex'})}),/rejected/)
  assert.throws(()=>measure({...fixture([]),wire:bad.records}),/rejected/)
})

test('outgoing effort evidence counts worker and review sends, not assumed defaults',()=>{
  const requested='openai/gpt-6.2-sol#high',review='openai/gpt-6.3-astra#low'
  const sample=fixture([attempt('worker',requested,0),attempt('review',review,0)])
  sample.wire[0].effort='high'
  const m=measure(sample).metrics
  assert.deepEqual(m.attempts.map(a=>a.wireEffort),[{verified:1,unverified:0},{verified:0,unverified:1}])
  const single={fixed:requested,stdout:events(tokens),wire:[{request:requested,effort:'high'},{sessionID,actual:requested}],limit:1}
  const arm=m=>({...m,turns:[m],pass:true,ms:10})
  const pair={id:'proof',fixed:arm(measure(single).metrics),auto:arm(m)}
  const result=summarize([pair])
  assert.deepEqual(result.fixed.wireEffort,{verified:1,unverified:0})
  assert.deepEqual(result.auto.wireEffort,{verified:1,unverified:1})
  delete m.attempts[0].wireEffort
  assert.deepEqual(summarize([pair]).auto.wireEffort,{verified:0,unverified:2})
  m.attempts[0].wireEffort={verified:2,unverified:0}
  assert.throws(()=>summarize([pair]),/effort counts/)
  sample.wire[1].effort='high'
  assert.throws(()=>measure(sample),/Wire effort mismatch/)
  single.wire[0].effort='low'
  assert.throws(()=>measure(single),/Wire effort mismatch/)
})

test('all retries and review count, zero subscription price stays unknown, deterministic result is free',()=>{
  const calls=[attempt('worker','mock/small',.25),attempt('worker',fixed,.25),attempt('review','mock/other',.5)]
  const {metrics}=measure(fixture(calls))
  assert.deepEqual([metrics.requests,metrics.uncached,metrics.all,metrics.cost],[3,60,90,1])
  calls[1].cost=0
  assert.equal(measure(fixture(calls)).metrics.cost,null)
  const local=measure(fixture()).metrics
  assert.deepEqual([local.requests,local.uncached,local.all,local.cost],[0,0,0,0])
  const arm=(ms,m)=>({ms,pass:true,turns:[m],requests:m.requests,uncached:m.uncached,all:m.all,cost:m.cost})
  const s=summarize([{id:'case',fixed:arm(80,local),auto:arm(60,metrics)}])
  assert.deepEqual(s.auto.routes,{'mock/small':1,[fixed]:1,'mock/other':1})
  assert.deepEqual(s.auto.tokens,{input:39,output:15,reasoning:6,cacheRead:27,cacheWrite:3})
  assert.deepEqual(s.autoMinusFixed.tokens,s.auto.tokens)
  assert.equal(s.autoMinusFixed.totalMs,-20)
  assert.equal(s.latencyReductionPct,25)
  assert.equal(s.auto.workerRequests,2)
  assert.equal(s.auto.reviewRequests,1)
  assert.equal(s.fixed.reviewRequests,0)
  assert.equal(s.auto.totalMs,60)
  assert.throws(()=>summarize([{id:'bad',fixed:arm(20,local),auto:{...arm(10,metrics),uncached:1}}]),/category totals/)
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
  assert.equal(s.autoMinusFixed.tokens,null)
  assert.equal(s.auto.routes,null)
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
    const owner=env.ASTRA_PAIR_REVIEW_OF
    const sessionID=fixed?'fixed-id-'+fixed+'-'+owner:'auto-id',trace=env.ASTRA_BENCH_TRACE
    const log=o=>fs.appendFileSync(env.ASTRA_PAIR_LOG,JSON.stringify(o)+'\\n')
    assert.deepEqual(args.slice(0,4),['run','--standalone','--format','json'])
    assert.equal(args.includes('--session'),args.at(-1)==='synthetic-followup')
    if(args.includes('--session'))assert.equal(args[args.indexOf('--session')+1],sessionID)
    assert.deepEqual(fs.readdirSync('.').sort(),['.opencode','opencode.jsonc'])
    assert.ok(fs.existsSync('.opencode/plugins/paired-gate/index.ts'))
    assert.ok(!JSON.stringify(args).includes('secret-oracle'))
    if(owner&&env.INTERRUPT_REVIEW==='yes'){
      const partial=JSON.parse(fs.readFileSync(env.CHECKPOINT,'utf8'))
      assert.equal(partial.complete,false)
      assert.equal(partial.pending.phase,'review')
      assert.equal(partial.pending.finishedTurns.length,2)
      fs.writeFileSync(env.CHECKPOINT+'.checked','seen')
      process.exit(1)
    }
    if(owner){
      assert.equal(fixed,'mock/judge#low')
      assert.equal(env.ASTRA_PAIR_LIMIT,'1')
      assert.ok(!args.includes('--session'))
      for(const field of ['Независимая проверка.', 'synthetic-first','synthetic-followup','private-output'])
        assert.ok(args.at(-1).includes(field))
    }
    if(fixed){
      log({request:fixed});log({sessionID,actual:fixed})
    }else{
      assert.ok(path.isAbsolute(trace)&&!trace.startsWith(process.cwd()+path.sep))
      assert.equal(fs.statSync(trace).size,0)
      fs.appendFileSync(trace,JSON.stringify({v:1,sessionID,requests:0,attempts:[],complete:true,accepted:true})+'\\n')
    }
    const tokens=fixed?${JSON.stringify(tokens)}:${JSON.stringify(zero)}
    const emit=o=>fs.writeSync(1,JSON.stringify({sessionID,...o})+'\\n')
    const verdict=owner==='mock/sol#high'?{verdict:'pass',defects:[]}:{verdict:'fail',defects:['private-defect']}
    emit({type:'text',part:{text:owner?JSON.stringify(verdict):args.at(-1)==='calculate 2+2'?'4':'private-output'}})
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
  const triple=await benchmark({...opts,out:path.join(dir,'triple.json'),secondFixed:'mock/ter#low',maxRequests:2,ceiling:8})
  assert.equal(triple.totalGenerationRequests,4)
  assert.equal(triple.requestCeiling,8)
  assert.equal(triple.vsSecondFixed.fixed.routes['mock/ter#low'],2)
  assert.deepEqual(triple.summary.auto,triple.vsSecondFixed.auto)
  const graded={...suite,gradeTurn:(task,index,answer)=>index>0&&suite.grade(task,answer)}
  const partialScore=await benchmark({...opts,suite:graded,out:undefined})
  assert.deepEqual(partialScore.pairs[0].auto.turns.map(t=>t.correct),[false,true])
  assert.equal(partialScore.summary.auto.passed,0)
  const zeroTarget={...opts,out:undefined,secondFixed:'mock/ter#low',maxRequests:2,
    equalReview:true,reviewer:'mock/judge#low',suite:{...suite,generate:()=>[{
      kind:'reply',id:'case',turns:['synthetic-first'],expected:'secret-oracle'}]}}
  assert.equal((await benchmark(zeroTarget)).target20.met,null)
  const exact=await benchmark({...zeroTarget,suite:{generate:()=>[{
    kind:'math',id:'math',turns:['calculate 2+2']}],grade:(_,s)=>s==='4'}})
  assert.equal(exact.target20.met,true)
  assert.equal(exact.pairs[0].auto.turns[0].localExact,true)
  assert.deepEqual(triple.byKindVsSecondFixed.conversation,triple.vsSecondFixed)
  const matchedSuite={...suite,generate:()=>suite.generate().map(task=>({...task,requireReview:true}))}
  const equal={...opts,suite:matchedSuite,out:path.join(dir,'matched.json'),secondFixed:'mock/ter#low',maxRequests:2,
    ceiling:10,equalReview:true,reviewer:'mock/judge#low'}
  const matched=await benchmark(equal)
  assert.equal(matched.totalGenerationRequests,6)
  assert.equal(matched.requestCeiling,10)
  assert.equal(matched.target20.met,null)
  assert.equal(matched.target20.reason,'unmatched-or-missing-review')
  assert.equal(matched.summary.auto.missingRequiredReview,1)
  assert.equal(matched.summary.auto.passed,0)
  assert.equal(matched.vsSecondFixed.fixed.falseRejected,1)
  for(const [arm,expected] of [['fixed',true],['secondFixed',false]]){
    const item=matched.pairs[0][arm]
    assert.deepEqual([item.correct,item.accepted,item.pass,item.reviewObserved],[true,expected,expected,true])
    assert.deepEqual([item.all,item.uncached,item.requests],[90,60,3])
    assert.deepEqual(item.turns.map(t=>t.attempts.map(a=>a.role)),[['worker'],['worker','review']])
    assert.equal(item.turns.at(-1).reviewApproved,expected)
    assert.equal(item.turns.at(-1).attempts.at(-1).actual,equal.reviewer)
  }
  assert.doesNotMatch(fs.readFileSync(equal.out,'utf8'),/private-output|private-defect|synthetic-first|fixed-id|auto-id/)
  const interruptedReview=path.join(dir,'review.json')
  await assert.rejects(benchmark({...equal,out:interruptedReview,
    env:{...opts.env,INTERRUPT_REVIEW:'yes',CHECKPOINT:interruptedReview}}),/fixed turn 2/)
  assert.equal(fs.readFileSync(interruptedReview+'.checked','utf8'),'seen')
  const checkpoint=JSON.parse(fs.readFileSync(interruptedReview,'utf8'))
  assert.equal(checkpoint.pending.phase,'review')
  assert.equal(checkpoint.pending.inFlightLimit,1)
  assert.deepEqual(checkpoint.pending.finishedTurns.map(t=>t.requests),[1,1])
  assert.doesNotMatch(JSON.stringify(checkpoint),/private-output|private-defect|synthetic-first|fixed-id|auto-id/)
  await assert.rejects(benchmark({...equal,out:undefined,reviewer:'other/judge#low',bin:'never-call-this'}),/Cross-provider/)
  const config=path.join(dir,'opencode'),policyFile=path.join(config,'astra-auto-policy.json')
  fs.mkdirSync(config,{recursive:true})
  fs.writeFileSync(policyFile,JSON.stringify({maxRequests:1}))
  await assert.rejects(benchmark({...equal,out:undefined,bin:'never-call-this'}),/Policy ceiling/)
  fs.writeFileSync(policyFile,JSON.stringify({crossProviderReview:true}))
  const sensitive={...suite,generate:()=>[{kind:'conversation',id:'sensitive',requireReview:true,
    turns:['Synthetic medical task','New task. Review a spelling exercise.']}]}
  await assert.rejects(benchmark({...equal,suite:sensitive,out:undefined,reviewer:'other/judge#low',bin:'never-call-this'}),/Cross-provider/)
  const interrupted=path.join(dir,'interrupted.json')
  await assert.rejects(benchmark({...opts,out:interrupted,bin:path.join(dir,'missing')}),/fixed turn 1/)
  const partial=JSON.parse(fs.readFileSync(interrupted,'utf8'))
  assert.equal(partial.complete,false)
  assert.equal(partial.pending.inFlightLimit,1)
  assert.equal(partial.pending.turn,1)
  assert.deepEqual(partial.pending.finishedTurns,[])
  assert.equal(partial.summary,undefined)
})

test('actual OpenCode on loopback reconciles fixed, local, follow-up, review and denied routes',
  {skip:!process.env.OPENCODE_BIN,timeout:150000},async t=>{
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
      {kind:'review',id:'checked',requireReview:true,turns:['Сколько букв в слове луна? Только число. Независимая проверка.']}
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
  assert.deepEqual(auto.tokens,{input:80,output:4,reasoning:0,cacheRead:0,cacheWrite:0})
  assert.deepEqual(auto.tokens,fixed.tokens)
  assert.deepEqual(fixed.routes,{'fixture/sample#xhigh':4})
  assert.equal(auto.reviewRequests,1)
  assert.equal(report.pairs.at(-1).auto.reviewObserved,true)
  assert.equal(report.summary.missingRequiredReview,0)
  assert.equal(report.byExecution.localOnly.n,1)
  assert.equal(report.byExecution.modelOnly.n,2)
  assert.equal(calls.length,fixed.requests+auto.requests)
  assert.ok(calls.every(c=>!c.tools&&c.maxTokens===1024))
  assert.equal(calls[0].reasoning,'xhigh')
  assert.equal(calls[1].reasoning,'low')
  assert.notEqual(calls.at(-1).model,calls.at(-2).model)
  const start=calls.length
  const triple=await benchmark({...opts,limit:1,secondFixed:'fixture/sibling#low',maxRequests:2,ceiling:4})
  assert.equal(triple.totalGenerationRequests,2)
  assert.equal(triple.summary.auto.requests,0)
  assert.equal(triple.vsSecondFixed.fixed.passed,1)
  assert.deepEqual(calls.slice(start).map(c=>c.model),['sample','sibling'])
  assert.deepEqual(calls.slice(start).map(c=>c.reasoning),['xhigh','low'])
  const ballot=[]
  const equal=await benchmark({...opts,onSyntheticAnswer:(...args)=>ballot.push(args),meterRoot:process.env.ASTRA_TEST_METER,offset:2,limit:1,equalReview:true,reviewer:'fixture/sibling#low',maxRequests:2,ceiling:4})
  assert.deepEqual(ballot.sort(),[['checked','auto','4'],['checked','fixed','4']])
  assert.equal(equal.totalGenerationRequests,4)
  assert.equal(equal.summary.savingPctPerPass.all,0)
  for(const arm of ['fixed','auto']){
    assert.deepEqual(equal.pairs[0][arm].turns[0].attempts.map(t=>t.role),['worker','review'])
    assert.equal(equal.summary[arm].passed,1)
    assert.equal(equal.summary[arm].missingRequiredReview,0)
    if(process.env.ASTRA_TEST_METER){
      const m=equal.summary[arm].inputMeter
      assert.equal(m.profiles,2)
      assert.ok(m.context>0&&m.user>0&&m.visible>m.user)
      assert.equal(m.reported,40)
      assert.equal(m.residual,40-m.visible)
      assert.equal(m.tools,0)
      assert.ok(Object.values(m).every(Number.isSafeInteger))
      assert.ok(!JSON.stringify(equal).includes(process.env.ASTRA_TEST_METER))
    }
  }
})

test('three arms share one Auto run, rotate order, enforce total before spawning',async()=>{
  const {runOrder}=require('./paired-bench.cjs')
  const orders=Array.from({length:6},(_,i)=>runOrder(i,true))
  assert.equal(new Set(orders.map(o=>o.join(','))).size,6)
  const opt={fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.1-terra#medium',chatgptOnly:true,limit:8,seed:421,maxRequests:2,ceiling:40}
  const plan=await benchmark(opt)
  assert.equal(plan.requestCeiling,40)
  assert.equal(plan.turns,10)
  assert.equal(plan.secondFixed,opt.secondFixed)
  await assert.rejects(benchmark({...opt,maxRequests:3}),/ceiling/)
  await assert.rejects(benchmark({...opt,ceiling:39,authorize:true,run:true,bin:'never-call-this'}),/ceiling/)
  await assert.rejects(benchmark({...opt,secondFixed:opt.fixed}),/distinct/)
  await assert.rejects(benchmark({...opt,secondFixed:'other/route'}),/chatgpt-only/)
})

test('request slots remain consumed across monitor reloads and rejected writes',t=>{
  const {reserveRequest}=require('./paired-bench.cjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paired-budget-'))
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  const log=path.join(dir,'wire')
  for(const limit of [undefined,0,1.5,NaN,25])
    assert.throws(()=>reserveRequest(log,limit,fs.writeFileSync),/Missing request limit/)
  for(let i=0;i<3;i++)reserveRequest(log,3,fs.writeFileSync)
  const child=require('node:child_process').spawnSync(process.execPath,['-e',
    "require('./tests/paired-bench.cjs').reserveRequest(process.argv[1],3,require('node:fs').writeFileSync)",log],
    {cwd:path.resolve(__dirname,'..'),encoding:'utf8'})
  assert.equal(child.status,1)
  assert.match(child.stderr,/limit reached/)
  assert.throws(()=>reserveRequest(log,3,()=>{throw Error('Disk unavailable')}),/Disk unavailable/)
  assert.equal(fs.readdirSync(dir).length,3)
})

test('required review is tied to the last answer, not an earlier review or a second level',()=>{
  const {hasReviewer}=require('./paired-bench.cjs')
  const work=attempt('worker','a/sample#low',0)
  const read=attempt('review','a/other#high',0)
  for(const attempts of [[],[work],[work,read,work],[work,{...read,requests:0}],
    [work,{...read,actual:'a/sample#high'}],[work,{...read,actual:'b/ns/sample-fast#low'}]])
    assert.equal(hasReviewer({attempts}),false)
  assert.equal(hasReviewer({attempts:[work,read]}),true)
  const base={ms:5,requests:1,pass:true,accepted:true,correct:true,uncached:10,all:10,cost:null}
  const bad={...base,pass:false,reviewRequired:true,reviewObserved:false}
  const stats=summarize([{id:'case',auto:bad,fixed:base}])
  assert.equal(stats.auto.passed,0)
  assert.equal(stats.missingRequiredReview,1)
  assert.equal(stats.falseAccepted,1)
})

test('equal review enforces the full plan, OAuth restriction and reviewer identity before starting',async()=>{
  const opt={challenge:true,fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.1-terra#medium',
    chatgptOnly:true,limit:6,seed:5179,maxRequests:2,ceiling:36,equalReview:true,reviewer:'openai/gpt-6.1-sol#high'}
  const plan=await benchmark(opt)
  assert.deepEqual([plan.turns,plan.requiredReviewTasks,plan.fixedReviewCeiling,plan.requestCeiling],[8,2,4,36])
  assert.equal(plan.reviewer,opt.reviewer)
  assert.equal(plan.equalReview,true)
  const args=[path.resolve(__dirname,'paired-bench.cjs'),'--dry-run','--challenge','--seed','5179','--chatgpt-only',
    '--fixed',opt.fixed,'--second-fixed',opt.secondFixed,'--equal-review','--reviewer',opt.reviewer,
    '--limit','6','--max-requests','2','--ceiling','36']
  assert.deepEqual(JSON.parse(require('node:child_process').execFileSync(process.execPath,args,{encoding:'utf8'})),plan)
  const live={...opt,run:true,authorize:true,bin:'never-call-this'}
  await assert.rejects(benchmark({...live,allowedRoutes:[opt.fixed,opt.secondFixed]}),/prepared catalog/)
  await assert.rejects(benchmark({...live,allowedRoutes:[opt.fixed,opt.secondFixed,opt.reviewer,'openai/gpt-6.2-sol-fast#high']}),/prepared catalog/)
  await assert.rejects(benchmark({...live,ceiling:35}),/ceiling/)
  await assert.rejects(benchmark({...live,maxRequests:1}),/at least two/)
  await assert.rejects(benchmark({...live,equalReview:false}),/reviewer/)
  for(const reviewer of [undefined,opt.fixed,'openai/gpt-6.1-terra#low','different/ns/gpt-6.3-astra-fast#low'])
    await assert.rejects(benchmark({...live,reviewer}),/distinct/)
  await assert.rejects(benchmark({...live,reviewer:'other/judge'}),/chatgpt-only/)
})

// A complete ledger, including a charged reviewer on the second task.
function trial({first=100,second=120,budget=80,cache=16,wrong='',reject='',fixedCache=20}={}){
  const routes={fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.2-sol#high',
    auto:'openai/gpt-6.1-terra#high',reviewer:'openai/gpt-6-luna#high'}
  function arm(name,n,i){
    const charged=(role,route,amount,cached=0)=>{
      const x=attempt(role,route,0)
      x.tokens={...zero,input:amount-1,output:1,cache:{read:cached,write:0}}
      return x
    }
    const sends=[charged('worker',routes[name],i?n-22:20,i?0:name==='auto'?cache:fixedCache)]
    if(i)sends.push(charged('review',routes.reviewer,2))
    const sample=fixture(sends)
    for(const row of sample.wire)row.effort='high'
    const t=measure(sample).metrics
    const accepted=t.accepted=!i||reject!==name,correct=t.correct=!i||wrong!==name
    if(i&&name!=='auto')t.reviewApproved=accepted
    return {turns:[t],accepted,correct,requests:t.requests,uncached:t.uncached,all:t.all,tokens:t.tokens,cost:t.cost,
      reviewRequired:!!i,reviewObserved:i?true:null,pass:accepted&&correct,ms:1}
  }
  const pairs=[0,1].map(id=>({id,auto:arm('auto',budget,id),fixed:arm('fixed',first,id),secondFixed:arm('secondFixed',second,id)}))
  return {complete:true,equalReview:true,chatgptOnly:true,requiredReviewTasks:1,limit:2,
    fixed:routes.fixed,secondFixed:routes.secondFixed,reviewer:routes.reviewer,
    turns:2,maxRequests:2,requestCeiling:10,totalGenerationRequests:9,pairs,
    summary:summarize(pairs),vsSecondFixed:summarize(pairs.map(p=>({...p,fixed:p.secondFixed})))}
}

test('20% target is sample-only, per success and strict against both arms on both metrics',()=>{
  const {assessTarget}=require('./paired-bench.cjs')
  const exact=assessTarget(trial())
  assert.equal(exact.comparable,true)
  assert.equal(exact.scope,'sample-only')
  assert.equal(exact.met,true)
  // Vary each ledger first, then rebuild both summaries.
  for(const options of [
    {cache:17},{budget:81,cache:15},{first:99,fixedCache:21},{first:120,second:99},
    {wrong:'auto'},{reject:'auto'},{reject:'auto',wrong:'auto'},
    {budget:800001,first:1000000,second:1200000,cache:15}
  ]){
    assert.equal(assessTarget(trial(options)).met,false,JSON.stringify(options))
  }
  assert.equal(assessTarget(trial({first:50,fixedCache:10,wrong:'fixed'})).met,true)
})
test('partial token counters and a route outside the frozen catalog cannot certify an economy',()=>{
  const {assessTarget}=require('./paired-bench.cjs')
  const r=trial()
  r.allowedRoutes=[r.fixed,r.secondFixed,r.reviewer]
  assert.equal(assessTarget(r).met,null)
  r.allowedRoutes.push(r.pairs[0].auto.turns[0].attempts[0].actual)
  assert.equal(assessTarget(r).met,true)
  const arm=r.pairs[0].auto,t=arm.turns[0]
  for(const entry of [arm,t,t.attempts[0]]){
    entry.tokens={...entry.tokens,input:entry.tokens.input+entry.tokens.output,output:0}
  }
  r.summary=summarize(r.pairs)
  r.vsSecondFixed=summarize(r.pairs.map(p=>({...p,fixed:p.secondFixed})))
  assert.equal(assessTarget(r).met,null)
})

test('a shared failure cannot meet the strict target even when total token use beats both arms',()=>{
  const {assessTarget}=require('./paired-bench.cjs')
  const r=trial()
  for(const name of ['fixed','secondFixed','auto']){
    const row=r.pairs[1][name]
    row.pass=row.accepted=row.correct=false
    row.turns[0].accepted=row.turns[0].correct=false
    if(name!=='auto')row.turns[0].reviewApproved=false
  }
  r.summary=summarize(r.pairs)
  r.vsSecondFixed=summarize(r.pairs.map(p=>({...p,fixed:p.secondFixed})))
  const target=assessTarget(r)
  assert.equal(target.comparable,true)
  assert.equal(target.fixed.all,true)
  assert.equal(target.secondFixed.uncached,true)
  assert.equal(target.met,false)
})

test('unverified or contradictory totals cannot certify savings even when both summaries claim success',()=>{
  const {assessTarget}=require('./paired-bench.cjs')
  for(const change of [
    r=>r.complete=false,r=>r.pairs.pop(),r=>delete r.vsSecondFixed,r=>r.equalReview=false,
    r=>r.summary.fixed.missingRequiredReview++,r=>r.vsSecondFixed.fixed.requiredReviews--,
    r=>r.summary.auto.tokens=null,r=>r.summary.auto.wireEffort={verified:2,unverified:1},
    r=>r.summary.auto.passed=0,r=>r.summary.fixed.uncached=0,r=>r.summary.auto.all++,
    r=>r.summary.auto.uncached++,r=>r.vsSecondFixed.fixed.all=119,r=>r.vsSecondFixed.auto.all--,
    r=>r.vsSecondFixed.fixed.uncached=99,r=>r.summary.losses++,r=>r.vsSecondFixed.losses++,
    r=>r.summary.auto.falseAccepted++,r=>r.summary.auto.falseRejected++,r=>r.pairs[1].auto.correct=false,
    r=>r.pairs[1].id=r.pairs[0].id,r=>delete r.pairs[1].auto.turns,
    r=>r.pairs[1].auto.turns[0].attempts.pop(),r=>r.pairs[1].auto.turns[0].attempts[1].actual='other/model',
    r=>delete r.pairs[0].auto.turns[0].correct,r=>r.pairs[1].auto.reviewObserved=false,
    r=>r.pairs[1].fixed.turns[0].reviewApproved=false,r=>r.pairs[0].fixed.turns[0].tokens.input++,
    r=>r.pairs[0].fixed.pass=false,r=>r.totalGenerationRequests++,r=>r.requestCeiling--,
    r=>r.fixed=r.secondFixed,r=>r.reviewer=r.fixed,r=>r.secondFixed=r.fixed.replace('high','medium')
  ]){
    const sample=trial()
    change(sample)
    assert.equal(assessTarget(sample).met,null,String(change))
  }
})

test('fixed and auto reviews use the same checklist and blind answer protocols',()=>{
  const {fixedReviewPlan,hasReviewer}=require('./paired-bench.cjs')
  const answer='Дверь зелёная. Пол белый.'
  const plan=fixedReviewPlan([{role:'user',text:'1. Укажи цвет двери\n2. Укажи цвет пола'}],answer)
  const pass={verdict:'pass',defects:[]}
  assert.equal(plan.approve(JSON.stringify(pass)),false)
  const checks=[{id:1,ok:true,evidence:'Дверь окрашена зелёным'},{id:2,ok:true,evidence:'На полу белое покрытие'}]
  assert.equal(plan.approve(JSON.stringify({...pass,checks})),true)
  const blind=fixedReviewPlan([{role:'user',text:'Только JSON. Не найдено данных.'}],'[]')
  assert.equal(blind.approve(JSON.stringify(pass)),false)
  assert.equal(blind.approve('{"result":[]}'),true)
  assert(!blind.prompt.includes('[]'))
  const a=attempt('worker','a/deepseek-flash',0),b=attempt('worker','a/other',0)
  const judge=attempt('review','b/deepseek/deepseek-v4.1-flash-1214#high',0)
  assert.equal(hasReviewer({attempts:[a,judge]}),false)
  assert.equal(hasReviewer({attempts:[a,b,judge]}),false)
  assert.equal(hasReviewer({attempts:[b,{...judge,actual:'other/judge'}]}),false)
  for(const reviewer of ['b/deepseek-v4.1-flash','b/deepseek-v4-flash-vision-exp']){
    assert.equal(hasReviewer({attempts:[a,attempt('review',reviewer,0)]}),false)
  }
})
test('a transport retry cannot be scored as a first pass',()=>{
  const sample=fixture([{...attempt('worker',fixed,null),requests:2}])
  const m=measure(sample).metrics
  const arm={...m,turns:[m],pass:true,ms:1}
  const stats=summarize([{id:'retry',fixed:arm,auto:arm}])
  assert.equal(stats.auto.firstPass,0)
})

test('meter reconciles cached input once, keeps signed discrepancies, never converts partial measurements to zero',()=>{
  const {measureWire,measureSystem}=require('./input-meter.cjs')
  const f=fixture([attempt('worker',fixed,0)])
  const encode=s=>s.length
  f.wire[0].meter=measureWire({messages:[{role:'user',content:'12345'},{role:'system',content:'x'.repeat(23)}]},
    encode,measureSystem([{text:'x'.repeat(23)}],encode))
  const {metrics}=measure({...f,metered:true})
  const m=metrics.attempts[0].inputMeter
  assert.deepEqual([m.reported,m.nonUser,m.residual,m.user,m.visible,m.context],[23,18,-5,5,28,23])
  delete f.wire[0].meter
  assert.throws(()=>measure({...f,metered:true}),/numeric input/)
})
test('RC.6 preset keeps both workloads separate, checks both thresholds and refuses accidental re-runs',async t=>{
  const {pilot,decision}=require('./rc6-pilot.cjs')
  const plan=await pilot()
  assert.equal(plan.dryRun,true)
  assert.equal(plan.requestCeiling,60)
  assert.deepEqual(plan.plans.map(p=>[p.suite,p.limit,p.turns,p.requestCeiling,p.fixedReviewCeiling]),
    [['review-challenge',6,8,36,4],['operations',6,6,24,0]])
  await assert.rejects(benchmark({operations:true,challenge:true}),/one suite/)
  await assert.rejects(pilot({run:true}),/explicit/)
  const reports=plan.plans.map(p=>({...p,meter:'enabled',complete:true,target20:{met:true},summary:{auto:{passed:6}}}))
  assert.equal(decision(reports),true)
  reports[0].summary.auto.passed=5
  assert.equal(decision(reports),false)
  reports[0].target20.met=null
  assert.equal(decision(reports),null)
  assert.equal(decision(reports.slice(1)),null)
  if(process.env.ASTRA_TEST_METER){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-output-'))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    await assert.rejects(pilot({run:true,authorize:true,outDir:dir,meterRoot:process.env.ASTRA_TEST_METER}),{code:'EEXIST'})
  }
})

test('workload CLI computes the complete ceiling including fixed reviews before any requests',async()=>{
  const opt={fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.2-sol#high',
    equalReview:true,reviewer:'openai/gpt-6.1-terra#high',chatgptOnly:true,workload:true,
    seed:21021,maxRequests:3,ceiling:78}
  const plan=await benchmark(opt)
  assert.equal(plan.suite,'workload')
  assert.deepEqual([plan.limit,plan.turns,plan.requiredReviewTasks,plan.fixedReviewCeiling,plan.requestCeiling],[12,14,4,8,78])
  const args=[path.resolve(__dirname,'paired-bench.cjs'),'--dry-run','--workload','--seed','21021','--chatgpt-only',
    '--fixed',opt.fixed,'--second-fixed',opt.secondFixed,'--equal-review','--reviewer',opt.reviewer,
    '--max-requests','3','--ceiling','78']
  assert.deepEqual(JSON.parse(require('node:child_process').execFileSync(process.execPath,args,{encoding:'utf8'})),plan)
  await assert.rejects(benchmark({...opt,limit:12,run:true,authorize:true,bin:'never-call-this',ceiling:77}),/ceiling/)
  for(const other of [{operations:true},{challenge:true},{suite:{}}])
    await assert.rejects(benchmark({...opt,...other}),/one suite/)
})

const test=require('node:test'), assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {inspect}=require(root+'catalog.ts')
const {policy,analyse,preview,select,taskHistory,strongerWriter,critics,refKey}=require(root+'core.ts')
const {reviewSample,vetoRoute}=require(root+'research.ts')
const model=(providerID,id,extra={})=>({id,providerID,enabled:true,capabilities:{input:['text'],output:['text'],tools:true},
 limit:{context:64000,output:8192},variants:['low','medium','high','max'].map(id=>({id})),...extra})
const x='xiaomi-token-plan-sgp',v='vercel'
const p=policy({discover:true,plans:[x,v],specialistRouting:true,specialistReview:true})
const models=[model('openai','gpt-6.3-astra'),model('openai','gpt-6.2-sol'),model(v,'amazon/ergo-1.0'),
 model(x,'mimo-v2.8-flash',{variants:[]}),model(x,'mimo-v2.8-pro',{variants:[]}),model(v,'zai/glm-5.4')]
const load=(limits={},set=models,config=p)=>inspect({models:set,providers:[...new Set(set.map(x=>x.providerID))].map(id=>({id})),
 connection:async r=>({type:'credential',method:r.id==='openai'?'oauth':'key'}),checkOpenAI:true,
 quota:async id=>limits[id]??'ready',cooldown:new Map()},config)
const request=text=>analyse([{text}])
const code=request('Исправь баг в функции JavaScript function diff(a,b){return a+b}. Только код, без инструментов.')
test('live inventory handles variants, plan pressure, unavailable Max and missing subscriptions',async()=>{
 const q=request('Привет')
 const route=(pool,t=q)=>preview(pool,t,p).stages[0]?.route
 assert.match(route((await load()).pool),/ergo/)
 assert.match(route((await load({vercel:'tight'})).pool),/mimo-v2.8-flash/)
 const small=(await load({vercel:'reserve',openai:'cooldown'})).pool
 assert.ok(small.every(c=>c.ref.providerID===x))
 assert.equal(route(small,request('Придумай оригинальный сюжет комикса.')),undefined)
 assert.match(route((await load({openai:'unknown'})).pool,request('Придумай оригинальный сюжет комикса.')),/astra#max/)
 const fallback=(await load({[x]:'unconfirmed'})).pool
 assert.ok(!fallback.some(c=>c.ref.providerID===x))
 const env=policy({...p,providers:['private']})
 const plus=[...models,model('private','local-name',{family:'mimo-v3.0-pro',variants:[]}),model('private','second-reviewer')]
 const task=request('Напиши функцию JavaScript для объединения массивов. Только код, без инструментов.')
 assert.ok(!(await load({},plus)).pool.some(c=>c.ref.providerID==='private'))
 assert.equal(preview((await load({[x]:'reserve'},plus,env)).pool,task,env).stages[0].route,'private/local-name')
})
test('new review level keeps identity and is withdrawn for independent checks or after veto',async()=>{
 const {pool}=await load()
 const writer=select(pool,code,p).ranked[0].candidate
 const review=(t,strict=false)=>critics(pool,t,p,[],writer,350,2,strict).reviewer
 assert.equal(review(code).ref.variant,'medium')
 assert.equal(review(code,true).ref.variant,'high')
 assert.equal(review({...code,independent:true}).ref.variant,'high')
 assert.equal(strongerWriter(pool,code,p,[writer],1000,3),undefined)
 const escalation=strongerWriter(pool,code,p,[writer],1000,3,true)
 assert.equal(escalation.ref.variant,'max')
 assert.equal(escalation.ref.id,writer.ref.id)
 assert.equal(strongerWriter(pool,{...code,risk:true},p,[writer],1000,3,true),undefined)
 assert.equal(strongerWriter(pool,code,p,[writer],1000,1,true),undefined)
})
test('approved independent subscription reviews teach only comparable jobs and never unlock a provider',async()=>{
 const {pool}=await load()
 const worker=select(pool,code,p).ranked[0].candidate
 const w=refKey(worker.ref),j=refKey(critics(pool,code,p,[],worker,0,2).reviewer.ref)
 const attempts=[{requested:w,actual:w,stage:'execution',role:'worker',requests:1},{requested:j,actual:j,stage:'review',role:'review',requests:1}]
 const sample=(n,pass)=>({reviewed:reviewSample(code,p,pool,attempts,[{ref:w,result:'format-pass'},{ref:j,result:pass?'review':'review-veto'}],pass,!pass,'chat'+n),requests:2,retries:0,reviews:1,accepted:pass,tokens:1900,uncached:1700})
 const rows=[sample(1,false),sample(2,true),sample(3,false)]
 assert.equal(vetoRoute(code,p,pool,rows).to,w.split('#')[0]+'#max')
 assert.equal(vetoRoute(code,p,pool,[rows[0],rows[1],rows[0]]),undefined)
 assert.equal(vetoRoute(code,{...p,specialistReview:false},pool,rows),undefined)
 assert.equal(vetoRoute(code,p,pool,rows.map(r=>({...r,uncached:null}))),undefined)
})
test('continuations keep user corrections and the last exact copy of a repeated long answer',()=>{
 const original='Найди файлы по проекту Маяк',reply='Проверена таблица расходов. '.repeat(30)
 const turns=[original,reply,'Сохрани старый лист',reply,'Продолжай'].map((text,i)=>({text,role:i%2?'assistant':'user'}))
 const t=analyse(turns.filter(x=>x.role==='user'))
 assert.deepEqual(taskHistory(turns,t),[turns[0],...turns.slice(2)])
 assert.deepEqual(taskHistory(turns,{...t,fullLog:true}),turns)
})

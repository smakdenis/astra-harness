const test=require('node:test'),assert=require('node:assert/strict')
const {inspect,passModels,passRequest}=require('../package/project/.opencode/plugins/astra-auto/catalog.ts')
const {policy,preview,analyse,select,VERSION}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const off='deepseek/deepseek-v4.1-flash',best=off+'-1214'
const model=(id,providerID='vercel',extra={})=>({id,providerID,enabled:id!==off,capabilities:{input:['text'],output:['text'],tools:true},
  limit:{context:64000,output:8192},variants:['low','medium','high','xhigh','max'].map(id=>({id})),...extra})
const v=[...passModels].map(id=>model(id)),gpt=['gpt-6.1-terra','gpt-6.2-sol','gpt-6.3-astra'].map(id=>model(id,'openai'))
const base=policy({discover:true,plans:['vercel']})
const source=(models,extra={})=>({models,providers:[...new Set(models.map(m=>m.providerID))].map(id=>({id})),
  connection:async p=>({type:'credential',method:p.id==='openai'?'oauth':'key'}),quota:async()=>'ready',cooldown:new Map(),...extra})
const read=(...texts)=>analyse(texts.map(text=>({text})))
const plan=(pool,text,p=base)=>preview(pool,read(text),p)
const first=(pool,text,p=base)=>plan(pool,text,p).stages[0]?.route
const xiaomi='xiaomi-token-plan-sgp',pro=xiaomi+'/mimo-v2.6-pro',flash=xiaomi+'/mimo-v2.6-flash'
const direct='deepseek/deepseek-v4-pro'
const specialists=policy({discover:true,plans:['vercel'],allowModels:[pro,flash,direct],manualModels:[direct],
  specialistRouting:true,specialistReview:true,creativeMaxOutput:12288})
const allModels=[...v,...gpt,model('mimo-v2.6-pro',xiaomi,{variants:[]}),model('mimo-v2.6-flash',xiaomi,{variants:[]}),
  model('mimo-v2.6-pro-ultraspeed',xiaomi),model('deepseek-v4-pro','deepseek',{variants:[]})]
test('specialists use the plans, preserve Max, and route technical review independently',async()=>{
  const {pool,rows}=await inspect(source(allModels),specialists)
  assert.equal(rows.find(m=>m.model.endsWith('ultraspeed')).status,'plan-not-allowed')
  assert.equal(rows.find(m=>m.provider==='deepseek').manualOnly,true)
  const expected=[
    ['Привет','vercel/amazon/ergo-1.0'],
    ['Извлеки данные. Только JSON',flash],
    ['Напиши функцию JavaScript для объединения массивов. Только код, без инструментов.',pro],
    ['Исправь баг в функции JavaScript function sum(a,b){return a-b}. Только текст.','vercel/zai/glm-5.4'],
    ['Сравни регламенты обработки заявок и перечисли исключения. Только текст.','vercel/moonshotai/kimi-k3.1-pro'],
    ['Найди кратчайший путь из A в B при весах AB5, AC1, CB2. Без инструментов.','vercel/'+best],
    ['Придумай оригинальный сюжет комикса про город будущего.','openai/gpt-6.3-astra#max'],
    ['Исправь баг в файле src/worker.ts, проверь сборку.','openai/gpt-6.2-sol'],
    ['2+2','local']
  ]
  for(const [text,route] of expected){
    for(const entries of [pool,[...pool].reverse()]){
      const actual=first(entries,text,specialists)
      assert.ok(actual===route||actual?.startsWith(route+'#'),text+' → '+actual)
    }
  }
  const task=expected[2][0]
  assert.match(plan(pool,task,specialists).stages.at(-1).route,/^openai\/gpt-6\.2-sol#/)
  const isolated=plan(pool,task,{...specialists,specialistReview:false})
  assert.ok(isolated.stages.every(x=>!x.route.includes('mimo-v2.6-flash')))
  assert.ok(isolated.stages.every(x=>x.route.split('/')[0]===isolated.stages[0].route.split('/')[0]))
  const alone=pool.filter(x=>x.ref.providerID===xiaomi)
  assert.equal(first(alone,task,{...specialists,specialistReview:false}),pro)
  assert.equal(plan(alone,task+' Нужна независимая проверка.',specialists).blocked,true)
  assert.equal(first(alone,expected[7][0],specialists),undefined)
  const {canReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const [worker,judge]=[pro,'openai/gpt-6.2-sol'].map(k=>pool.find(c=>c.ref.providerID+'/'+c.ref.id===k))
  assert.ok(canReview(worker,judge,read(task),specialists))
  for(const change of [{tools:true},{historyOnly:true},{sameProviderReview:true},{local:true},{risk:true},{fullLog:true},{last:'дальше'},{modalities:['file']},{privatePhotos:true},{goal:'Без сети',last:'Без сети'}])
    assert.ok(!canReview(worker,judge,{...read(task),...change},specialists))
  assert.ok(!canReview(worker,{...judge,subscription:false},read(task),specialists))
  assert.ok(!canReview(judge,worker,read(task),specialists))
})
test('128 available specialist combinations keep all stages inside the active route set',async()=>{
  const {pool}=await inspect(source(allModels),specialists)
  const families=['gpt','glm','kimi','deepseek','ergo','mimo-v2.6-flash','mimo-v2.6-pro']
  const tasks=['Привет','Извлеки данные. Только JSON','Сравни регламенты обработки заявок. Без инструментов.',
    'Реши задачу комбинаторики. Нужна независимая проверка.',
    'Напиши функцию JavaScript для объединения массивов. Только код, без инструментов.',
    'Исправь баг в файле src/worker.ts, проверь сборку.','Придумай оригинальный сюжет комикса.',
    'Разработай дизайн и собери сайт с галереей.']
  for(let mask=0;mask<128;mask++){
    const active=pool.filter(x=>x.ref.providerID==='deepseek'||families.some((f,i)=>mask&(1<<i)&&x.alias.startsWith(f)))
    const keys=new Set(active.map(x=>x.ref.providerID+'/'+x.ref.id))
    for(const text of tasks){
      const prediction=plan(active,text,specialists)
      const routes=prediction.stages.map(x=>x.route.split('#')[0])
      assert.equal(prediction.requests,0)
      assert.ok(routes.every(k=>keys.has(k)&&k!==direct))
      if(prediction.blocked){assert.equal(routes.length,0);continue}
      if(prediction.reviewRequired)assert.ok(prediction.stages.some(x=>x.stage==='review'))
      if(prediction.creative)assert.match(prediction.stages[0].route,/-astra#max$/)
      if(prediction.tier>=2||prediction.reviewRequired)
        assert.ok(!routes.some(k=>/ergo-|mimo-.*-flash|glm-.*-flash/.test(k)),text+' → '+routes.join(','))
    }
  }
})
test('only unwrap standalone result fences and leave strict validation and review intact',()=>{
  const {specialistFormat,unwrapResult,validate}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const data=read('Извлеки данные. Только JSON объект. Без инструментов.')
  const raw='{"x":0}',wrapped='~~~json\n'+raw+'\n~~~'
  assert.equal(specialistFormat(data),'json')
  assert.equal(unwrapResult('json',wrapped),raw)
  assert.ok(!validate(data,unwrapResult('json','~~~json\n{"x":1,"x":2}\n~~~')).ok)
  for(const unsafe of [wrapped+'\nВозможна ошибка.',wrapped+'\n'+wrapped,'Вариант:\n'+wrapped,wrapped.slice(0,-1),wrapped.replace('json','js')])
    assert.equal(unwrapResult('json',unsafe),unsafe)
  for(const change of [{delivery:{}},{risk:true},{tools:true},{last:'дальше'},{modalities:['image']},{expected:raw}])
    assert.equal(specialistFormat({...data,...change}),undefined)
  assert.equal(specialistFormat(read('Напиши функцию JavaScript. Только код функции, без инструментов.')),'code')
  assert.equal(specialistFormat(read('Напиши функцию JavaScript. Только код в одном блоке, без инструментов.')),undefined)
  assert.equal(unwrapResult('code','~~~js\n  x()\n~~~'),'  x()')
})
test('reserve, explicit-only API, cooldown, exclusions and overrides precede specialization',async()=>{
  const {pool}=await inspect(source(allModels),specialists)
  const pin='Модель: '+direct+'. Проверь ответ'
  assert.equal(first(pool,pin,specialists),direct)
  for(const q of ['Реши задачу комбинаторики','Переведи: текст.\n'+pin,'Используй DeepSeek. Ответь кратко.']){
    assert.ok(!select(pool,read(q),specialists).ranked.some(x=>x.key===direct))
  }
  assert.ok(!select(pool,read(pin,'Продолжай'),specialists).ranked.some(x=>x.key===direct))
  assert.throws(()=>policy({manualModels:['deepseek/*']}))
  assert.throws(()=>policy({specialistRouting:'on'}))
  assert.throws(()=>policy({specialistReview:1}))
  assert.match(first(pool,'Используй только Astra Max. Переведи фразу',specialists),/astra#max$/)
  for(const quota of ['reserve','unconfirmed','unavailable','cooldown']){
    const restricted=await inspect(source(allModels,{quota:async()=>quota}),specialists)
    for(const q of ['Извлеки данные. Только JSON','Реши задачу комбинаторики','Привет'])
      assert.match(first(restricted.pool,q,specialists),/^openai\//)
  }
  const off={...specialists,disabledModels:[direct,flash]}
  assert.ok(!select(pool,read(pin),off).ranked.some(x=>x.key===direct))
  assert.notEqual(first(pool,'Извлеки данные. Только JSON',off),flash)
  const cooled=await inspect(source(allModels,{cooldown:new Map([[pro,Date.now()+60000]])}),specialists)
  assert.ok(!cooled.pool.some(x=>x.ref.providerID+'/'+x.ref.id===pro))
})
test('eight enabled Vercel models, mixed catalog, creative and independent review',async()=>{
  const {pool,rows}=await inspect(source([...gpt,...v]),base)
  assert.equal(rows.filter(m=>m.provider==='vercel'&&m.status==='eligible').length,8)
  assert.equal(rows.find(m=>m.model===off).status,'model-disabled')
  const expected=[
    ['Привет','amazon/ergo-1.0#low'],['Переведи: house',best+'#low'],
    ['Извлеки данные. Только JSON',best+'#low'],
    ['Исправь баг в файле','zai/glm-5.4#high'],['Полный аудит проекта','moonshotai/kimi-k3.1-pro#xhigh']
  ]
  for(const [text,route] of expected){
    assert.equal(first(pool,text),'vercel/'+route)
    assert.equal(first([...pool].reverse(),text),'vercel/'+route)
  }
  assert.equal(first(pool,'Рассчитай сумму'),'openai/gpt-6.1-terra#medium')
  assert.equal(first(pool,'Придумай необычный фасад'),'openai/gpt-6.3-astra#max')
  assert.equal(first(pool,'Создай дизайн сайта и реализуй его'),'openai/gpt-6.3-astra#max')
  const review=plan(pool,'Переведи: house. Нужна независимая проверка.').stages
  assert.equal(review.length,2)
  assert(review[1].route.startsWith('vercel/')&&!review[1].route.includes('deepseek'))
  assert.equal(first(pool,'Вычисли: 321 × 123'),'local')
})
test('GLM 5.4 needs live eligibility and cannot be substituted for an explicit pin',async()=>{
  const latest='zai/glm-5.4'
  assert.equal(passModels.size,9)
  const {pool}=await inspect(source(v),base)
  assert.equal(first(pool,'Используй только GLM 5.4'),'vercel/'+latest+'#low')
  const disabled=v.map(m=>m.id===latest?{...m,enabled:false}:m)
  const old=await inspect(source([...gpt,...disabled]),base)
  assert.equal(first(old.pool,'Исправь баг в файле'),'vercel/zai/glm-5.3#high')
  assert.equal(first(old.pool,'Используй только GLM 5.4'),undefined)
  for(const p of [policy({discover:true}),policy({plans:['vercel'],disabledModels:['vercel/'+latest]})]){
    const excluded=await inspect(source(v),p)
    assert(!excluded.pool.some(c=>c.ref.id===latest))
  }
})
test('all 512 switch combinations apply to every stage, including strict model pins',async()=>{
  for(let mask=0;mask<2**v.length;mask++){
    const models=v.map((m,i)=>({...m,enabled:!!(mask&1<<i)}))
    const {pool}=await inspect(source(models),base)
    const allowed=new Set(models.filter(m=>m.enabled).map(m=>'vercel/'+m.id))
    assert.equal(new Set(pool.map(c=>c.ref.id)).size,allowed.size)
    for(const text of ['Переведи: hello','Придумай необычную входную группу','Создай дизайн сайта и реализуй его','Исправь баг в файле','Проведи аудит. Используй только Kimi K3.1 Pro']){
      const result=plan(pool,text)
      for(const row of result.stages)assert(allowed.has(row.route.split('#')[0]),row.route)
      if(!mask)assert(result.blocked)
    }
  }
})
test('absent/unhealthy/unauthorized plan never spends, shadows none of the permitted routes',async()=>{
  let checked=0
  const alt=source([...v,...gpt],{quota:async()=>{checked++;return 'ready'}})
  const restricted=await inspect(alt,policy({discover:true}),true)
  assert.equal(checked,0)
  assert(restricted.rows.some(x=>x.status==='plan-not-allowed'))
  for(const extra of [{connection:async x=>x.id==='vercel'?undefined:{type:'credential',method:'oauth'}},
    {quota:async()=>{throw Error('offline')}},{quota:async()=>'reserve'},{quota:async()=>'unconfirmed'},
    {providers:[{id:'vercel',activation:'disabled'},{id:'openai'}]},{cooldown:new Map([['vercel',Date.now()+60000]])}]){
    const {pool}=await inspect({...alt,...extra},base)
    assert.equal(first(pool,'Переведи: hello'),'openai/gpt-6.1-terra#low')
    assert(!pool.some(c=>c.ref.providerID==='vercel'))
  }
  assert.equal((await inspect(source([model('outside/list')]),base)).pool.length,0)
  assert.equal((await inspect(source(v,{connection:async()=>({type:'credential',status:{status:'needs_auth'}})}),base)).pool.length,0)
})
test('exact opt-in for unknown providers, environment auth, disabled overrides and model cooldown',async()=>{
  const unknown=source([model('new/model','future'),model('new/other','future')],{connection:async()=>({type:'env'})})
  const opts=policy({allowModels:['future/new/model']})
  const filtered=await inspect(unknown,opts)
  assert(filtered.pool.length>0&&filtered.pool.every(c=>c.ref.id==='new/model'))
  assert.equal((await inspect(unknown,base)).pool.length,0)
  assert.equal((await inspect(unknown,policy({connected:true}))).pool.length,10)
  assert.equal((await inspect(unknown,{...opts,disabledModels:opts.allowModels})).pool.length,0)
  const now=Date.now()
  unknown.cooldown.set('future/new/model#low',now+30000)
  assert.equal((await inspect(unknown,opts)).pool.length,4)
  unknown.cooldown.set('future/new/model',now+30000)
  assert.equal((await inspect(unknown,opts)).pool.length,0)
  assert.throws(()=>policy({plans:['arbitrary']}))
  assert.throws(()=>policy({allowModels:['vercel/*']}))
  assert.throws(()=>policy({disabledModels:['missing-slash']}))
})
test('hard constraints, typed model names and measured failures override profile assumptions',async()=>{
  const {pool}=await inspect(source([...gpt,...v]),base)
  assert.equal(first(pool,'Придумай сайт. Используй Kimi K3.1 Pro High'),'vercel/moonshotai/kimi-k3.1-pro#high')
  assert.equal(first(pool,'Используй только DeepSeek 1214'),'vercel/'+best+'#low')
  assert.equal(first(pool,'Используй только DeepSeek V4.1 Flash'),undefined)
  assert.equal(first(pool,'Используй только GLM 5.3 Flash'),'vercel/zai/glm-5.3-flash#low')
  assert.equal(first(pool,'Придумай лобби. Используй только Kimi K3'),'vercel/moonshotai/kimi-k3#xhigh')
  assert(!read('Переведи: Используй только GLM 5.3').choice)
  assert(!read('Сравни Kimi K3 и GLM 5.3').choice)
  assert(!read('Поясни «Используй Kimi K3»').choice)
  assert.equal(first(pool,'Привет. Только локально'),undefined)
  assert.equal(first(pool,'Переведи: hello',{...base,prefer:['openai']}),'openai/gpt-6.1-terra#low')
  const observations=Array.from({length:10},(_,i)=>({task:String(i),tier:0,version:VERSION,ref:'vercel/'+best+'#low',kind:'text',ok:false}))
  assert.notEqual(select(pool,read('Переведи: hello'),base,observations).ranked[0].key,'vercel/'+best+'#low')
})
test('Token Pass HTTP envelope forbids mismatched models, other hosts, redirects and alternate routing',async()=>{
  const url='https://ai-gateway.vercel.sh/v1/messages'
  const make=(model=best,endpoint=url)=>new Request(endpoint,{method:'POST',body:JSON.stringify({model,fast:true,models:['fallback'],service_tier:'priority',
    providerOptions:{gateway:{only:['other'],order:['other'],models:['other'],fast:true},other:{keep:true}}})})
  const locked=await passRequest(await passRequest(make(),best),best)
  assert.equal(locked.redirect,'error')
  assert.deepEqual(await locked.json(),{model:best,providerOptions:{gateway:{only:['token-pass']},other:{keep:true}}})
  await assert.rejects(passRequest(make(off),best))
  await assert.rejects(passRequest(make('unknown'),'unknown'))
  await assert.rejects(passRequest(make(best,'https://example.test/v1/messages'),best))
  await assert.rejects(passRequest(make(best,'https://ai-gateway.vercel.sh/v1/other'),best))
})
test('Token Pass locks all three wire formats without altering local tool or reasoning definitions',async()=>{
  const model='zai/glm-5.4'
  for(const [path,tool] of [['messages',{name:'read',input_schema:{type:'object'}}],
    ['responses',{type:'function',name:'read',parameters:{type:'object'}}],
    ['chat/completions',{type:'function',function:{name:'read'}}]]){
    const url='https://ai-gateway.vercel.sh/v1/'+path
    const routes={byok:{other:[]},order:['elsewhere'],only:['other'],fallback:'other',fallbacks:['other'],
      models:['other'],fast:true,sort:'cost',provider_options:{gateway:{only:['other']}}}
    const request=(tools,endpoint=url)=>new Request(endpoint,{method:'POST',body:JSON.stringify({
      model,tools,...routes,provider:'other',gateway:routes,serviceTier:'priority',
      providerOptions:{gateway:{...routes,caching:'auto',zeroDataRetention:true},zai:{thinking:true}}
    })})
    const locked=await passRequest(await passRequest(request([tool]),model),model)
    assert.deepEqual(await locked.json(),{model,tools:[tool],providerOptions:{
      gateway:{only:['token-pass'],caching:'auto',zeroDataRetention:true},zai:{thinking:true}}})
    await assert.rejects(passRequest(request([],url+'?provider=other'),model))
    await assert.rejects(passRequest(request([{type:'web_search'}]),model))
  }
})
test('plan helper is project-scoped, dry by default, idempotent and preserves the existing policy',t=>{
  const {enable}=require('../tools/enable-plan.cjs')
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'plan-test-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const project=path.join(root,'project')
  fs.mkdirSync(project)
  const input={configDir:root,project,plan:'vercel'}
  const file=path.join(root,'astra-auto-policy.json')
  assert(!enable(input).applied&&!fs.existsSync(file))
  const existing={providers:['home'],discover:true,connected:false,disabledModels:['vercel/'+off],maxRequests:3,untouched:true}
  const windowsPolicy='\uFEFF'+JSON.stringify(existing)
  fs.writeFileSync(file,windowsPolicy)
  const result=enable({...input,apply:true})
  const raw=JSON.parse(fs.readFileSync(file))
  assert.equal(fs.readFileSync(result.backup,'utf8'),windowsPolicy)
  assert.deepEqual(raw,{...existing,planProjects:{vercel:[project]}})
  assert.equal(policy(raw).plans,undefined)
  assert.equal(policy(raw,root).plans,undefined)
  assert.deepEqual(policy(raw,project).plans,['vercel'])
  assert(enable({...input,apply:true}).alreadyAllowed)
  assert.throws(()=>enable({...input,apply:true,plan:'paid'}))
  fs.unlinkSync(file)
  assert(enable({...input,apply:true}).applied)
  assert.equal(policy(JSON.parse(fs.readFileSync(file)),project).maxRequests,24)
})

test('mixed catalog: creative comparison, analysis, extraction and spreadsheet work',async()=>{
  const {pool}=await inspect(source([...gpt,...v,model('gpt-6.1-sol','openai')]),base)
  const expected=[
    ['Сравни три концепции дизайна отеля','creative','openai/gpt-6.3-astra#max'],
    ['Исследуй рынок оконных систем Москвы','research','vercel/moonshotai/kimi-k3.1-pro#high'],
    ['Найди свежие тендеры на проектирование школ','research','vercel/moonshotai/kimi-k3.1-pro#high'],
    ['Очисти Excel-файл от дублей и проверь формулы','spreadsheet','openai/gpt-6.2-sol#xhigh'],
    ['Исправь баг в файле calc.py','code','vercel/zai/glm-5.4#high'],
    ['Извлеки адреса и площади из списка лотов. Только JSON','extract','vercel/'+best+'#low']
  ]
  for(const [text,kind,route] of expected){
    const p=plan(pool,text)
    assert.equal(p.kind,kind,text)
    assert.equal(p.stages[0]?.route,route,text)
    if(kind==='extract')assert.equal(p.stages.length,1)
    else{
      assert.equal(p.stages[1]?.stage,'review',text)
      assert.notEqual(p.stages[1].route.split('#')[0],route.split('#')[0])
    }
  }
  assert(!read('Сравни стоимость дизайна двух отелей').creative)
  assert(!read('Переведи: очисти Excel от дублей').tools)
  assert.equal(read('Извлеки номера тендеров из списка').kind,'extract')
  assert.equal(read('Сравни исследования теплоизоляции').kind,'research')
  assert.equal(read('Проверь Excel','Теперь исправь формулы').kind,'spreadsheet')
  assert.equal(read('Проверь Excel','Новая задача: переведи слово').kind,'text')
  assert.equal(analyse([{text:'Очисти дубли',files:[{uri:'file:///tmp/a.xlsx',name:'a.xlsx'}]}]).kind,'spreadsheet')
})
test('mandatory review denies missing capacity, solo conflicts and same-model variants',async()=>{
  const {pool}=await inspect(source([...gpt,...v]),base)
  const one=pool.filter(x=>x.ref.id==='gpt-6.2-sol')
  for(const q of ['Обнови файл отчёта','Удали файл demo.txt','Опубликуй отчёт','Переведи договор','Исследуй рынок фасадов','Исправь формулы в plan.xlsx']){
    const p=plan(pool,q)
    assert(p.reviewRequired&&!p.blocked,q)
    assert(plan(one,q).blocked,q)
    assert(plan(pool,q+'. Без делегирования.').blocked,q)
    assert(plan(pool,q,{...base,maxRequests:1}).blocked,q)
  }
  assert(plan(pool,'Обнови файл отчёта',{...base,maxRequests:2}).blocked)
  assert(!plan(pool,'Обнови файл отчёта',{...base,maxRequests:3}).blocked)
  assert(!plan(pool,'Переведи: house').reviewRequired)
  assert(!read('Обнови файл','Ты доделал?').independent)
})
test('bare integer expressions are local, ambiguous input stays on the normal route',()=>{
  for(const q of ['(12 + 9) × 4','12*7','42 + 42','168 ÷ 2']){
    assert.equal(read(q).expected,'84')
    assert.equal(first([],q),'local')
  }
  for(const q of ['2026-12-27','03/04/2026','+7-123-123','9 × 2 м²','1/0','7 ÷ 3','(2+2)!','2+2; run()'])
    assert.equal(read(q).expected,undefined,q)
  assert.equal(first([],'12*7',{...base,localExact:false}),undefined)
})

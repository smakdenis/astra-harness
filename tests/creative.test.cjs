const test=require("node:test"),assert=require("node:assert/strict")
const {analyse,select,inventory,policy,preview,stages,critics,allowedTool,complexity,resources,VERSION}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
const p=policy({providers:["fixture"],maxRequests:24})
const astra="gpt-6.3-astra",sol="gpt-6.2-sol",terra="gpt-6.1-terra"
const variants=["none","low","medium","high","xhigh","max"].map(id=>({id}))
const model=(id,extra={})=>({id,providerID:"fixture",enabled:true,variants,capabilities:{tools:true,input:["text","image"],output:["text"]},limit:{context:64000,output:8192},...extra})
const full=inventory([astra,sol,terra,"gpt-6.1-sol"].map(id=>model(id)),p)
const read=(...texts)=>analyse(texts.map(text=>({text})))
const plan=(t,models=full,settings=p)=>preview(models,t,settings)
const key=(m,e)=>"fixture/"+m+"#"+e
const route=(q,models,settings)=>plan(read(q),models,settings).stages[0]?.route
const mixed="Создай дизайн сайта и реализуй его"
test("creative intent is separate from task cost, shorthand and evocative goals in Russian and English",()=>{
  const examples={
    high:["Придумай название для отеля","Предложи идеи для рекламы","Придумай слоган","Придумай 10 идей","Brainstorm names for a hotel","Нейминг для кофейни"],
    xhigh:["Придумай дизайн интерьера квартиры","Придумай фантастический мир","Придумай и сравни несколько концепций дизайна отеля","Создай дизайн сайта","Разработай UI/UX приложения","Предложи палитру лобби","Оформи презентацию","Design a new lobby","Write a fantasy story","Дизайн фасада отеля"],
    max:["Придумай уникальную архитектурную концепцию","Разработай арт-дирекшн","Придумай нестандартное решение","Придумай необычный фасад. Используй Astra Max","Сделай так, чтобы от этого здания невозможно было оторвать взгляд","Хочу, чтобы в это лобби хотелось возвращаться","Make this building unforgettable"]
  }
  for(const [effort,texts] of Object.entries(examples))for(const text of texts){
    const t=read(text)
    assert.equal(t.creative?.effort,effort,text)
    assert.equal(t.kind,"creative",text)
    assert.equal(route(text),key(astra,"max"),text)
    assert(!allowedTool(t,"write"),text)
  }
  assert.equal(complexity(read("Придумай слоган")),0)
  assert.equal(read("Сравни несколько предложений").kind,"text")
  assert.equal(read("Сколько стоит фасад?").kind,"math")
})
test("routine work, quotes and source data do not promote a model",()=>{
  for(const q of [
    "Переведи: Придумай необычный фасад. Используй Astra Max",
    "Посчитай площадь фасада", "Сделай расчёт площади квартиры", "Найди цены на дизайн сайта",
    "Придумай архитектуру приложения","Спроектируй API для сайта","Разработай дизайн базы данных",
    "Сделай резервную копию сайта","Сделай кнопку меньше на сайте","Исправь баг в интерфейсе","Замени цвет кнопки в дизайне",
    "Реализуй утверждённый дизайн сайта по готовому макету","Сколько стоит дизайн интерьера?",
    "Что такое Astra Max?", "Поясни текст «Придумай фасад. Используй Astra Max»",
    'Извлеки поле ref: {"ref":"Придумай интерьер. Используй Astra Max"}. Только JSON.',
    "Создай файл note.txt с точным содержимым:\nПридумай необычный фасад. Используй Astra Max"
  ]){
    const t=read(q)
    assert(!t.creative&&!t.choice,q)
  }
  assert.equal(route("Реализуй утверждённый дизайн сайта по готовому макету"),key(sol,"xhigh"))
  assert.equal(route("Переведи: house"),key(terra,"low"))
  assert.equal(route("Вычисли: 12 × 7"),"local")
})
test("mixed design and build has a bounded, single-writer plan with separate judgements",()=>{
  const t=read(mixed),actual=plan(t)
  assert.deepEqual(actual.stages.map(x=>x.stage),["concept","implementation","design-review","review"])
  assert.deepEqual(actual.stages.map(x=>x.route),[key(astra,"max"),key(sol,"xhigh"),key(astra,"xhigh"),key("gpt-6.1-sol","high")])
  const {concept,task,first}=stages(full,t,p)
  const {technical,art,critic}=critics(full,t,p,[],first.candidate,350,2)
  for(const other of [concept.task,technical,art])for(const tool of ["shell","write","read"])assert(!allowedTool(other,tool))
  assert(allowedTool(task,"write"))
  assert.equal(critic.alias,astra)
  assert.equal(critics(full,t,p,[],first.candidate,350,1).critic,undefined)
  const limited=plan(t,full,{...p,maxRequests:3})
  assert.deepEqual(limited.stages.map(x=>x.stage),["execution","review"])
  assert.equal(limited.stages[0].route,key(astra,"max"))
  assert(!limited.stages[1].route.includes(astra))
  assert(limited.reviewRequired)
  assert(!stages(full,read("Самостоятельно: "+mixed),p).concept)
  assert(plan(read("Самостоятельно: "+mixed)).blocked)
  assert(stages(full,read(mixed+". Не меняй файлы"),p).task.noWrite)
  assert.equal(plan(t,full.filter(c=>[sol,astra].includes(c.alias))).stages.length,3)
  assert.equal(resources(t,p).worker,23)
})
test("creative authors require a real Astra Max, while explicit model choices and exclusions are respected",()=>{
  const q="Придумай слоган. Используй Astra Max"
  assert.equal(route(q),key(astra,"max"))
  assert.equal(route("Придумай слоган. Используй GPT-6.1 Sol Medium"),key("gpt-6.1-sol","medium"))
  assert.equal(route("Придумай слоган. Модель: fixture/gpt-6.1-terra#low"),key(terra,"low"))
  assert.equal(route("Придумай слоган. Не используй Astra Max"),key(astra,"high"))
  const partial=full.filter(c=>c.ref.variant!=="max")
  assert(plan(read(q),partial).blocked)
  assert.deepEqual(plan(read(q),partial).stages,[])
  assert(plan(read("Придумай слоган. Используй только Astra Max"),partial).blocked)
  assert(plan(read(q+". Только локально")).blocked)
  assert(plan(read("Придумай необычный фасад"),partial).blocked)
  assert(plan(read(mixed),partial).blocked)
  assert.equal(route("Придумай слоган. Используй Astra High"),key(astra,"high"))
  assert.equal(route("Придумай слоган. Не используй Sol"),key(astra,"max"))
  assert.equal(route("Придумай слоган. Не используй Astra High"),key(astra,"max"))
  const policyHint=policy({...p,preferByKind:{creative:[key(sol,"high")]}})
  assert.equal(route(q,full,policyHint),key(astra,"max"))
  assert.equal(route("Придумай слоган",full,policyHint),key(astra,"max"))
  const spoofed=inventory([model(astra,{modelID:sol}),model(terra)],p)
  assert(plan(read("Придумай слоган"),spoofed).blocked)
  const actual=inventory([model("alias",{modelID:astra}),model(sol)],p)
  assert.equal(route("Придумай слоган",actual),key("alias","max"))
})
test("follow-up, approved handoff, data boundaries and unrelated task reset",()=>{
  const q="Придумай интерьер квартиры. Только локально. Не меняй файлы."
  const t=read(q,"Сделай его теплее","Ещё один вариант")
  assert(t.local&&t.noWrite&&t.creative&&t.startIndex===0)
  const build=read(q,"Берём второй вариант","Теперь реализуй его")
  assert(build.implementation&&!build.creative&&build.startIndex===0&&build.local&&build.noWrite)
  const routine=read(q,"Новая задача: Посчитай площадь квартиры")
  assert(!routine.creative&&!routine.local&&routine.startIndex===1)
  assert.equal(read(q,"Теперь посчитай площадь").kind,"math")
  const visual=analyse([{text:"Придумай необычный фасад",files:[{uri:"data:image/png;base64,QQ=="}]}])
  assert.equal(visual.kind,"vision")
  const pool=full.map(c=>c.alias===astra?{...c,input:["text"]}:c)
  assert.equal(plan(visual,full).stages[0].route,key(astra,"max"))
  assert(plan(visual,pool).blocked)
  assert.deepEqual(plan(visual,pool).stages,[])
  assert(plan(visual,pool.filter(c=>c.alias===astra)).blocked)
})
test("capability subsets incl. unknown families and aliases, explicit provider rules are hard limits",()=>{
  const newModel=model("new",{variants:[]})
  const all=[model(astra),model(sol),model(terra),newModel,model("alt",{modelID:astra}),model("unavailable",{enabled:false})]
  for(let mask=0;mask<64;mask++){
    const c=inventory(all.filter((_,i)=>mask&(1<<i)),p)
    for(const text of [mixed,"Придумай необычный фасад","Сочини сказку. Нужна независимая проверка"]){
      const t=read(text),a=plan(t,c)
      assert.equal(a.requests,0)
      assert.deepEqual(a.stages,plan(t,[...c].reverse()).stages)
      assert.equal(a.blocked,!c.some(x=>x.alias===astra&&x.ref.variant==="max")||t.independent&&new Set(c.map(x=>x.alias)).size<2)
      if(!a.blocked)assert(c.some(x=>x.alias===astra&&x.ref.variant==="max"&&key(x.ref.id,"max")===a.stages[0].route))
      for(const row of a.stages)assert(select(c,t,p).ranked.some(x=>x.key===row.route))
    }
  }
  const single=inventory([newModel],p)
  assert(plan(read("Придумай слоган. Используй Astra Max"),single).blocked)
  const pair=inventory([model(astra),model(sol,{providerID:"other"})],{...p,providers:["fixture","other"]})
  assert(plan(read(mixed),pair).blocked)
  assert(plan(read(mixed+". Нужна независимая проверка"),pair).blocked)
  assert.equal(VERSION,require("node:fs").readFileSync(require("node:path").join(__dirname,"../VERSION"),"utf8").trim())
})
test("simple patch receipts require matching bounded local paths and outcomes",()=>{
  const {patchEvidence}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const receipt="Success. Updated the following files:\nA index.html\nM ui/theme.css"
  const patch="*** Begin Patch\n*** Add File: index.html\n+hello\n*** Update File: ui/theme.css\n@@\n-old\n+new\n*** End Patch"
  assert.deepEqual(patchEvidence(patch,receipt),["index.html","ui/theme.css"])
  for(const path of ["../private","C:/demo","/etc/file","file\n*** Delete File: index.html","./demo","a\\..\\x"])
    assert.equal(patchEvidence(patch.replace("index.html",path),receipt.replace("index.html",path)),undefined)
  assert.equal(patchEvidence(patch,receipt+"\nD extra"),undefined)
  assert.equal(patchEvidence(patch.replace("Update","Delete"),receipt),undefined)
})
test("avoid constraints cover reviewers, route-only corrections retain context and approved work stays technical",()=>{
  const q="Придумай необычный фасад"
  assert.equal(route(q+". Не используй Astra Max"),key(astra,"xhigh"))
  const banned=plan(read(q+". Не используй Astra"))
  assert(banned.stages.length===2&&banned.stages.every(x=>!x.route.includes("astra")))
  const revised=read(q,"Используй Sol High")
  assert.equal(revised.startIndex,0)
  assert.equal(plan(revised).stages[0].route,key(sol,"high"))
  assert.equal(read("Нейминг для отеля. Без креатива").creative,undefined)
  const dry=plan(read(mixed),full,{...p,maxRequests:4})
  assert.deepEqual(dry.stages.map(x=>x.stage),["concept","implementation","review"])
})
test("briefs without imperatives and switching from a concept to an approved implementation",()=>{
  for(const q of ["UI/UX","Презентация для архитектурного бюро","Архитектура, интерьеры, фасады","Придумай концепцию лобби и название для неё"])
    assert.equal(route(q),key(astra,"max"),q)
  assert.equal(route("Техническая реализация утверждённого дизайна"),key(sol,"xhigh"))
  assert(!read("Техническая реализация утверждённого дизайна").tools)
  assert.equal(route("Дизайн сайта, сколько стоит?"),key(terra,"medium"))
  assert.equal(route("Новая задача: Используй Astra Max. Придумай слоган"),key(astra,"max"))
  const previous="Придумай дизайн сайта. Используй Astra Max"
  assert.equal(plan(read(previous,"Теперь реализуй его")).stages[0].route,key(sol,"xhigh"))
  assert.equal(plan(read(previous,"Теперь реализуй его. Используй Astra High")).stages[0].route,key(astra,"high"))
})
test("local web bundle needs one independent decision with two explicit checks",()=>{
  const {jointSiteReview,siteReviewPoints,reviewVerdict}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const goal="Сделай сайт для фотографий в index.html. Без shell, сети."
  const t=read(goal),dry=plan(t)
  assert(jointSiteReview(t))
  const split=stages(full,t,p)
  assert(split.concept)
  assert(!jointSiteReview(split.task)) // implementation no longer has the original intent
  assert.deepEqual(dry.stages.map(x=>x.stage),["concept","implementation","review"])
  assert.deepEqual(dry.reviewChecks,["design","implementation"])
  assert.equal(dry.stages[0].route,key(astra,"max"))
  assert.notEqual(dry.stages[1].route.split("#")[0],dry.stages[2].route.split("#")[0])
  assert(dry.reviewRequired&&!dry.blocked)
  const points=siteReviewPoints(t,["Сохранить размер"])
  assert.equal(points.length,3)
  assert.equal(points[0],"Сохранить размер")
  assert.match(points[1],/Дизайн/)
  assert.match(points[2],/Техника/)
  assert(!reviewVerdict('{"verdict":"pass","defects":[]}',2))
  assert(plan(t,[full.find(x=>x.alias===dry.stages[1].route.split("#")[0])??full[0]]).blocked)
  for(const other of [read(goal+" Нужны два рецензента."),read(goal+" Нужны две проверки."),read(goal+" Separate checks."),
    read(goal,"Продолжай"),read(mixed),{...t,modalities:["image"]},{...t,noNetwork:false},{...t,noShell:false},{...t,noWrite:true},{...t,risk:true}]){
    assert(!jointSiteReview(other))
    assert.deepEqual(siteReviewPoints(other,["x"]),["x"])
  }
  assert.equal(plan(read(goal+" Нужны две проверки.")).stages.length,4)
})
test("only file-only site implementation opts into a separate output cap",()=>{
  const {outputCap,reviewTask,siteWriteGuide}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const goal="Сделай сайт для фотографий в index.html. Без shell, сети."
  const t=read(goal)
  const settings=policy({...p,localSiteMaxOutput:12288})
  const split=stages(full,t,settings)
  assert.equal(outputCap(split.task,p),4096)
  assert.equal(outputCap(split.task,settings),12288)
  const small={...split.first.candidate,output:256}
  const overridden=policy({...p,localSiteMaxOutput:256})
  assert.equal(select([small],split.task,overridden).ranked.length,1)
  assert.equal(select([small],split.task,settings).ranked.length,0)
  assert.equal(select([small],split.task,policy({...settings,maxOutput:256})).ranked.length,0)
  const exact=split.task.bytes+8192+8192
  assert.equal(select([{...split.first.candidate,context:exact}],split.task,settings).ranked.length,1)
  assert.equal(select([{...split.first.candidate,context:exact-1}],split.task,settings).ranked.length,0)
  assert.equal(outputCap(split.concept.task,settings),4096)
  assert.equal(outputCap(reviewTask(t),settings),4096)
  assert.equal(outputCap(reviewTask(split.task),settings),4096)
  for(const other of [read(goal+" Нужны два рецензента."),read(goal,"Продолжай"),read(mixed),
    {...t,noNetwork:false},{...t,noShell:false},{...t,noWrite:true},{...t,risk:true}])
    assert.equal(outputCap(stages(full,other,settings).task,settings),4096)
  for(const n of [0,255,17000,4096.5,"8192",null])assert.throws(()=>policy({localSiteMaxOutput:n}))
  assert.match(siteWriteGuide(12288,true),/отдельными вызовами в одном ответе/)
  assert.doesNotMatch(siteWriteGuide(12288,false),/отдельными вызовами в одном ответе/)
  assert.doesNotMatch(siteWriteGuide(4096,true),/отдельными вызовами в одном ответе/)
})
test("site patch recovery is temporary and leaves room for reasoning",()=>{
  const {siteWriteGuide}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  for(const cap of [256,2048,4096,8192,12288,16384]){
    const guide=siteWriteGuide(cap,true)
    const [first,normal,retry]=[...guide.matchAll(/до (\d+)/g)].map(m=>Number(m[1]))
    assert(retry<first&&first<cap/2&&normal>first&&normal<cap*0.7)
    assert.match(guide,/После восстановления вернись/)
    assert.match(guide,/Для пустого файла/)
    assert.match(guide,/Перечитывай только нужные участки, если нет требования прочитать целиком/)
    assert.doesNotMatch(siteWriteGuide(cap,false),/Для пустого файла/)
  }
})
test("gallery guidance covers the path from browsing to selection and reversible visibility",()=>{
  const {siteDirection}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const brief="Создай сайт фотогалереи. INTERNAL_TOKEN"
  const compact=siteDirection(brief,true)
  const {siteReviewPoints}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const task=read("Сделай сайт для фотографий в index.html. Без shell, сети.")
  const {reviewInstructions}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const points=siteReviewPoints(task,[])
  assert.match(points[0],/CSS.*768 px/)
  for(const point of points)assert(reviewInstructions(points).includes(point))
  assert.doesNotMatch(siteReviewPoints({...task,goal:"Сделай сайт для документации в index.html. Без shell, сети.",last:"Сделай сайт для документации в index.html. Без shell, сети."},[]).join(" "),/768 px/)
  assert.doesNotMatch(siteDirection("Сделай сайт, каталог файлов в assets",true),/сцены/)
  assert.match(compact,/сохраняя выбор/)
  assert.match(compact,/менять работу прямо в ней/)
  for(const prompt of [compact,siteDirection(brief)]){
    assert.match(prompt,/первый ряд — несколько работ рядом/)
    assert.match(prompt,/главная роль у сцены/)
    assert.match(prompt,/Управление и результат должны быть видны вместе/)
    assert.match(prompt,/сохрани пропорции/)
    assert.match(prompt,/из карточки без обязательного открытия полного кадра/)
    assert.match(prompt,/из самого просмотра после перелистывания/)
  }
  assert.doesNotMatch(siteDirection("Сделай сайт с документацией",true),/примерка/)
  assert.match(compact,/без повторной загрузки/)
  assert.doesNotMatch(compact,/INTERNAL_TOKEN/)
  const guide=siteDirection(brief)
  assert(compact.length<guide.length)
  assert.match(guide,/сохраняя выбор/)
  assert.match(guide,/без повторной загрузки/)
  assert.doesNotMatch(guide,/INTERNAL_TOKEN/)
  assert.doesNotMatch(siteDirection("Сделай сайт с документацией"),/снятие с публикации/iu)
})
test("site delivery cues belong only to confirmed write receipts in the provider copy",()=>{
  const {siteMessages}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const part=(name,id,extra={})=>({type:"tool-result",id,name,result:{type:"text",value:"ok"},...extra})
  const history=[{role:"tool",content:[part("patch","a"),part("edit","b",{running:true}),part("patch","c",{providerExecuted:true}),
    part("read","d"),part("write","e",{result:{type:"content",value:[{type:"text",text:"saved"}]}}),part("patch","other")]}]
  const ids=new Set(["a","b","c","d","e"]),empty=new Set()
  const provider=siteMessages(history,empty,ids)
  assert.deepEqual(siteMessages(provider,empty,ids),provider)
  assert.equal((JSON.stringify(provider).match(/контроль записи/g)||[]).length,2)
  assert.equal(provider[0].content[0].result.value.split("\n")[0],"ok")
  assert.equal(provider[0].content[4].result.value[0].text,"saved")
  assert.doesNotMatch(JSON.stringify(history),/контроль записи/)
  assert.equal(siteMessages(history,empty),history)
})
test("local site evidence uses the full window without escalating reviewer effort from proof bytes",()=>{
  const {reviewTask}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const pool=full.map(c=>({...c,maxInput:145000,context:150000}))
  const t=read("Создай сайт для выставки. Запиши index.html. Без shell, сети.")
  const {first}=stages(full,t,p)
  const review=(task,bytes)=>critics(pool,task,p,[],first.candidate,bytes,5)
  const small=review(t,0),large=review(t,65000)
  assert.equal(large.technical.bytes,t.bytes+65000)
  assert.equal(complexity(large.technical),3)
  assert.equal(small.reviewer.ref.variant,"high")
  assert.equal(large.reviewer.ref.variant,"high")
  const tiny=full.map(c=>({...c,maxInput:30000}))
  assert.equal(select(tiny,large.technical,p).ranked.length,0)
  for(const other of [{...t,risk:true},{...t,noNetwork:false},{...t,bytes:48000},read(t.goal+" Нужны два рецензента.")])
    assert.equal(select(pool,reviewTask(other,65000),p).ranked[0].candidate.ref.variant,"xhigh")
})

test('RC.19 preserves the full review payload and separates data from its frame',()=>{
  const {siteReviewText}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const observedFiles=['index.html','app.js','style.css','DESIGN.md'].map(path=>({
    path,sha256:'checksum-'+path,text:'===ASTRA_FILE===\n'+'содержимое\n'.repeat(500)+'Особое условие '+path+'\n===ASTRA_FILE_1===\n'
  }))
  const sourceFiles=[{path:'instructions.md',sha256:'source',text:'Заголовок\n\n'+('строка\n'.repeat(900))+'Ключевая поправка\n'}]
  const material=[{role:'user',text:'Сохрани все поправки. ===ASTRA_FILE_2==='}]
  const evidence={observedFiles,sourceFiles,concept:'авторский замысел',steps:[{operations:[{tool:'patch'}]}]}
  const input=JSON.stringify(evidence)
  const prompt=siteReviewText(material,'отчёт',evidence,['доступность'],{complete:true})
  const [head,...files]=prompt.split('\n===ASTRA_FILE_3===\n')
  assert.deepEqual(files,[...observedFiles,...sourceFiles].map(f=>f.text))
  const meta=JSON.parse(head.slice(head.lastIndexOf('\n')+1))
  assert.deepEqual(meta.material,material)
  assert.deepEqual(meta.steps,evidence.steps)
  assert.equal(meta.concept,evidence.concept)
  assert.deepEqual(meta.files.map(f=>f.sha256),[...observedFiles,...sourceFiles].map(f=>f.sha256))
  assert.equal(JSON.stringify(evidence),input)
})

test('RC.19 static checks never execute scripts and only resume a complete named snapshot',()=>{
  const {localSiteChecks,savedSiteSummary}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const {Script}=require('node:vm')
  const parse=code=>new Script(code)
  const html='<html><head><link href="./app.css" rel="stylesheet"></head><body><main id="first"></main><script src="app.js?v=3"></script></body></html>'
  const file=(path,text)=>({path,text,sha256:require('node:crypto').createHash('sha256').update(text).digest('hex')})
  const snapshot=(body=html,js='throw Error("must not run")',css='main{display:grid}')=>({
    observedFiles:[file('index.html',body),file('app.js',js),file('app.css',css)]
  })
  const goal='Создай сайт в index.html, app.js, app.css.'
  const base=snapshot()
  const stamps=new Map(base.observedFiles.map(f=>[f.path,'stamp:'+f.sha256]))
  const resume=(data,brief=goal)=>savedSiteSummary(brief,data,localSiteChecks(data,parse),stamps)
  const checked=localSiteChecks(base,parse)
  assert.equal(checked.complete,true)
  assert.deepEqual(checked.errors,[])
  assert.match(resume(base),/index.html/)
  assert.equal(resume(base,goal+' Также DESIGN.md.'),undefined)
  assert.equal(resume(base,'сайт'),undefined)
  assert.equal(resume(snapshot(html,'let changed=1')),undefined)
  assert.equal(localSiteChecks(snapshot(html.replace('<main','<div id="first"></div><main')),parse).errors.length,1)
  assert.equal(localSiteChecks(snapshot(html,'const broken='),parse).errors.length,1)
  assert.equal(localSiteChecks(snapshot(html,undefined,' '),parse).errors.length,1)
  assert.equal(localSiteChecks(snapshot(html.replace('<script','<script type="module"')),parse),undefined)
  assert.equal(localSiteChecks(snapshot(html.replace('<script','<script src="unknown.js"></script><script')),parse).complete,false)
  assert.equal(localSiteChecks(snapshot(html.replace('<script','<script src="app.js"></script><script')),parse).errors.length,1)
})

test('RC.19 flags missing plural categories on confirmed receipts without changing user input',()=>{
  const {pluralHint,siteMessages}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const js='const p = new Intl.PluralRules("ru-RU"); const forms = {one:"работа",few:"работы",other:"работ"}; const label = `06 ${forms[p.select(count)]}`'
  const hint=pluralHint(js)
  assert.match(hint,/many/)
  assert.match(hint,/undefined/)
  assert.equal(pluralHint(js.replace('other:', 'many:"работ",other:')),undefined)
  assert.equal(pluralHint(js.replace('ru-RU','en-US')),undefined)
  assert.equal(pluralHint(js.replace(')]}',')] ?? forms.other}')),undefined)
  assert.equal(pluralHint(js.replace('ru-RU','zz-UNKNOWN')),undefined)
  const part={type:'tool-result',name:'patch',id:'ok',result:{type:'text',value:'done'}}
  const messages=[{role:'user',content:'original'},{role:'tool',content:[part,{...part,id:'other'}]}]
  const apply=m=>siteMessages(m,new Set(),new Set(),new Map([['ok',hint]]))
  const sent=apply(messages)
  assert.equal(sent[0].content,'original')
  assert.match(sent[1].content[0].result.value,/many/)
  assert.equal(sent[1].content[1].result.value,'done')
  assert.deepEqual(apply(sent),sent)
  assert.equal(part.result.value,'done')
})

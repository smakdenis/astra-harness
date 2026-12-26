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
    assert.equal(route(text),key(astra,effort),text)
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
  assert(!stages(full,t,{...p,maxRequests:3}).concept)
  assert(!stages(full,read("Самостоятельно: "+mixed),p).concept)
  assert.equal(plan(read("Самостоятельно: "+mixed)).stages.length,1)
  assert(stages(full,read(mixed+". Не меняй файлы"),p).task.noWrite)
  assert.equal(plan(t,full.filter(c=>[sol,astra].includes(c.alias))).stages.length,3)
  assert.equal(resources(t,p).worker,23)
})
test("explicit request, nearby effort, hard constraint, no invented variants, no privilege escalation",()=>{
  const q="Придумай слоган. Используй Astra Max"
  assert.equal(route(q),key(astra,"max"))
  assert.equal(route("Придумай слоган. Используй GPT-6.1 Sol Medium"),key("gpt-6.1-sol","medium"))
  assert.equal(route("Придумай слоган. Модель: fixture/gpt-6.1-terra#low"),key(terra,"low"))
  assert.equal(route("Придумай слоган. Не используй Astra Max"),key(astra,"high"))
  const partial=full.filter(c=>c.ref.variant!=="max")
  assert.equal(route(q,partial),key(astra,"xhigh"))
  assert(plan(read(q),partial).substitution)
  assert(plan(read("Придумай слоган. Используй только Astra Max"),partial).blocked)
  assert(plan(read(q+". Только локально")).blocked)
  assert.equal(route("Придумай необычный фасад",partial),key(astra,"xhigh"))
  const policyHint=policy({...p,preferByKind:{creative:[key(sol,"high")]}})
  assert.equal(route(q,full,policyHint),key(astra,"max"))
  assert.equal(route("Придумай слоган",full,policyHint),key(sol,"high"))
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
  assert.equal(plan(visual,pool).stages[0].route,key(sol,"max"))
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
      assert.equal(a.blocked,!c.length||t.independent&&new Set(c.map(x=>x.alias)).size<2)
      for(const row of a.stages)assert(select(c,t,p).ranked.some(x=>x.key===row.route))
    }
  }
  const single=inventory([newModel],p)
  assert.equal(route("Придумай слоган. Используй Astra Max",single),"fixture/new")
  const pair=inventory([model(astra),model(sol,{providerID:"other"})],{...p,providers:["fixture","other"]})
  assert.equal(plan(read(mixed),pair).stages.length,1)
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
    assert.equal(route(q),key(astra,"xhigh"),q)
  assert.equal(route("Техническая реализация утверждённого дизайна"),key(sol,"xhigh"))
  assert(!read("Техническая реализация утверждённого дизайна").tools)
  assert.equal(route("Дизайн сайта, сколько стоит?"),key(terra,"medium"))
  assert.equal(route("Новая задача: Используй Astra Max. Придумай слоган"),key(astra,"max"))
  const previous="Придумай дизайн сайта. Используй Astra Max"
  assert.equal(plan(read(previous,"Теперь реализуй его")).stages[0].route,key(sol,"xhigh"))
  assert.equal(plan(read(previous,"Теперь реализуй его. Используй Astra High")).stages[0].route,key(astra,"high"))
})

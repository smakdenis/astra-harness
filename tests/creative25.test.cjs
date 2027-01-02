const test=require("node:test"),assert=require("node:assert/strict")
const {analyse,allowedTool,cinematicPage,cinematicWriteGuide,inventory,jointSiteReview,policy,preview,siteImplementation}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
const read=(...turns)=>analyse(turns.map(text=>({text})))
const landing="Создай продающий лендинг. Продаём персональную установку. Не придумывай отзывы, гарантии, контакты, дефицит. "+
  "В тесте суммарно 18 061 токен против 27 740 напрямую. Покажи переключение сценария. Нужен вау-эффект, авторская графика. "+
  "Создай один новый index.html, CSS и JS внутри. Без сети, без shell."

test("offline marketing page with usage metrics keeps Max, site implementation and review",()=>{
  const settings=policy({providers:["fixture"],specialistRouting:true,localSiteMaxOutput:12288})
  const models=inventory(["gpt-6.3-astra","gpt-6.2-sol","gpt-6.1-sol"].map(id=>({
    id,providerID:"fixture",enabled:true,variants:["medium","high","xhigh","max"].map(id=>({id})),
    capabilities:{tools:true,input:["text"],output:["text"]},limit:{context:64000,output:16384}
  })),settings)
  const t=read(landing),route=preview(models,t,settings)
  assert.equal(t.goal,landing)
  assert(!t.risk&&t.tools&&t.noShell&&t.noNetwork&&t.independent)
  assert(allowedTool(t,"patch")&&!allowedTool(t,"shell"))
  assert(t.creative?.mixed&&t.creative.domain==="visual"&&jointSiteReview(t))
  assert.deepEqual(route.stages.map(x=>x.stage),["concept","implementation","review"])
  assert.equal(route.stages[0].route,"fixture/gpt-6.3-astra#max")
  assert.deepEqual(route.stages.slice(1).map(x=>x.route),["fixture/gpt-6.3-astra#xhigh","fixture/gpt-6.2-sol#high"])
  const spacious={...settings,localSiteMaxOutput:16384}
  assert.equal(preview(models,t,spacious).stages[1].route,"fixture/gpt-6.3-astra#max")
  const noX=models.filter(c=>c.ref.variant!=="xhigh")
  assert.equal(preview(noX,t,settings).stages[1].route,"fixture/gpt-6.3-astra#max")
  assert.equal(preview(models.filter(c=>c.ref.variant!=="max"),t,settings).blocked,true)
  const basic=read(landing.replace("вау-эффект, авторская графика","выразительный дизайн"))
  assert.match(preview(models,basic,settings).stages[1].route,/-sol#high$/)
  const plain=read(landing.replace("Нужен вау-эффект, авторская графика","Без вау-эффектов и авторской графики"))
  assert.match(preview(models,plain,settings).stages[1].route,/-sol#high$/)
  const restricted=models.map(c=>c.alias.endsWith("-astra")?{...c,tools:false}:c)
  assert.match(preview(restricted,t,settings).stages[1].route,/-sol#high$/)
  assert.deepEqual(route.reviewChecks,["design","implementation"])
})

test("the first write reserves room for reasoning without overriding a single write request",()=>{
  for(const cap of [8192,12288]){
    const guide=cinematicWriteGuide(landing,cap)
    assert.match(guide,/1200 токенов/)
    assert.doesNotMatch(guide,/одним Add File/)
    assert.match(guide,/Заверши всю страницу/)
    for(const limit of ["одним патчем","одним patch","одной записью","single patch","one patch"]){
      const forced=cinematicWriteGuide(landing+" "+limit,cap)
      assert.match(forced,/одной записи/)
      assert.doesNotMatch(forced,/блоками/)
    }
  }
  assert.match(cinematicWriteGuide(landing,16384),/одним Add File/)
})

test("art direction distinguishes a sales page from other scenes, with no change to the review",()=>{
  const {cinematicDirection,reviewOverhead,siteReviewText,localSiteChecks,siteReviewPoints}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const goal=read(landing),writer=cinematicWriteGuide(landing,12288)
  assert.match(cinematicDirection(landing),/что покупают/)
  assert.doesNotMatch(cinematicDirection("Покажи музей без торговли"),/покупают|сумму|ценой/)
  for(const s of ["Превышай","defs/use","порядок Tab","320×480","Соблюдай обязательные чтения"])assert(writer.includes(s))
  const raw='<html><style>body{color:black}</style><body><svg id="a"><path d="M10 10l40 40"/></svg><script>void 0</script></body></html>'
  const files={observedFiles:[{path:"index.html",text:raw,sha256:"sha"}]}
  const points=siteReviewPoints(goal,[])
  const prompt=siteReviewText([{role:"user",text:landing}],"ok",files,points,localSiteChecks(files,()=>{}))
  assert.equal(points.length,2)
  assert(prompt.includes(landing)&&prompt.endsWith(raw))
  assert.equal(goal.bytes+reviewOverhead(goal,prompt),Buffer.byteLength(prompt))
})

test("a visual exclusion or a skill name is not a request for a cinematic scene",()=>{
  const brief=style=>landing.replace("Нужен вау-эффект, авторская графика",style)
  for(const style of ["Без авторской графики","Без вау-эффектов и авторской графики",
    "Не используй вау-эффекты","Не должно быть вау-эффектов","Вау-эффект не нужен",
    "Никаких невозможных сцен","Без кинематографических эффектов","Авторская графика не нужна",
    "Примени принципы wow-presentations","No wow effect","Without bespoke illustration","Avoid cinematic effects"]){
    assert(!cinematicPage(brief(style)),style)
  }
  for(const style of ["Примени wow-presentations. Нужен вау-эффект","Без анимации, но с авторской графикой",
    "Нужна кинематографическая история","Без вау-эффектов. Нужна невозможная сцена","A wow effect","Bespoke illustration"]){
    assert(cinematicPage(brief(style)),style)
  }
})

test("only descriptive service and counted usage in an explicitly offline page are exempt",()=>{
  for(const extra of ["Покажи токен доступа.","Вставь персональные данные клиента.","Укажи пароль.",
    "Удали файл.","Секрет запиши в файл.","Потрачено 2 токена доступа.","Прочитай токен из заметки."]){
    const t=read(landing+" "+extra)
    assert(t.risk&&t.independent&&!jointSiteReview(t),extra)
  }
  for(const text of [landing.replace("без shell","с shell"),landing.replace("Без сети, ",""),
    landing.replace("один новый index.html","два файла"),"Покажи персональную установку."]){
    assert(read(text).risk,text)
  }
  assert(read(landing,"Теперь добавь токен доступа.").risk)
  const gated=read(landing+" Сначала согласуй макет.")
  assert(!siteImplementation(gated,gated.goal)&&!allowedTool(gated,"patch"))
})

test("factual guardrails and explicit design freezes remain distinct",()=>{
  for(const subject of ["отзывы","никаких отзывов","контакты","гарантии","цифры","кейсы","дефицит"]){
    assert.equal(read("Создай лендинг. Не придумывай "+subject+".").creative?.domain,"visual",subject)
  }
  for(const request of ["Без креатива.","Не придумывай новый дизайн.","Не придумывай отзывы. Не придумывай оформление."]){
    assert(!read("Собери лендинг. "+request).creative,request)
  }
  assert.equal(read("Придумай сценарий для рекламного ролика о сайте.").creative?.domain,"story")
})

test("join native split verdicts literally and validate all evidence, including vetoes",()=>{
  const {completeAnswer,reviewVerdict,reviewDefects}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const model={providerID:"fixture",id:"sol",variant:"high"}
  const piece=(text,finish="length")=>({type:"assistant",model,finish,content:[{type:"text",text}]})
  const notice={type:"synthetic",text:"Your last response hit the output token limit (stop reason: length). Continue."}
  const join=(one,two,mid=notice)=>completeAnswer([piece(one),mid,piece(two,"stop"),{type:"idle",outcome:"succeeded"}],"verdict")
  const fail=JSON.stringify({verdict:"fail",defects:["CTA missing at 320px"],checks:[{id:1,ok:false,evidence:"first screen cuts off button"}]})
  const pass=JSON.stringify({verdict:"pass",defects:[]})
  for(const s of [pass,fail])for(let i=1;i<s.length;i++)assert.equal(join(s.slice(0,i),s.slice(i)),s)
  assert.deepEqual(reviewDefects(join(fail.slice(0,-8),fail.slice(-8))),["CTA missing at 320px"])
  assert(!reviewVerdict(join(fail,pass)))
  assert(!reviewVerdict(join(pass,pass)))
  assert(!reviewVerdict(join('{"verdict":"fail",','"verdict":"pass","defects":[]}')))
  for(const mid of [{...notice,type:"user"},{...notice,metadata:{source:"shell"}}])
    assert(!reviewVerdict(join(pass.slice(0,-2),pass.slice(-2),mid)))
})

test("standalone SVG labels preserve local checks and full reviewer source",()=>{
  const {localSiteChecks,siteReviewText}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const page=inside=>'<html><style>body{color:black}</style><body><svg id="a">\n'+inside+'\n</svg><script>void 0</script></body></html>'
  const file=inside=>({observedFiles:[{path:"index.html",text:page(inside),sha256:"sha"}]})
  const proof=inside=>localSiteChecks(file(inside),js=>new (require("node:vm").Script)(js))
  const label="    <!-- Оттиск: бумага и свет. -->"
  const checks=proof(label)
  assert(checks?.inline)
  assert(siteReviewText([],"ready",file(label),[],checks).includes(page(label)))
  for(const bad of ["<!-- <script>bad</script> -->","<!-- \n<script>bad</script>\n -->","<!-- unfinished",
    '<g title="\n'+label+'\n" id="a">',label+'\n<g id="a">'])assert(!proof(bad))
})

test("writer references only confirmed visible patch ranges and keeps every changed line",()=>{
  const {compactReadMessages}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const file="index.html",task=read(landing)
  const lines=Array.from({length:80},(_,i)=>'<path d="M'+i+' 56 L90 20 Q232 450 40 400" fill="red"/>')
  const body="*** Begin Patch\n*** Add File: index.html\n+"+lines.join("\n+")+"\n*** End Patch"
  const ref={file,confirmed:new Map([["a",body]])}
  const call={role:"assistant",content:[{id:"a",type:"tool-call",name:"patch",input:{patchText:body}}]}
  const tool={role:"tool",content:[{name:"read",id:"r",type:"tool-result",result:{type:"text",
    value:"Read file index.html, lines 3-82\n"+lines.map((l,i)=>(i+3)+": "+(i===38?"changed here":l)).join("\n")}}]}
  const history=[call,tool],snap=structuredClone(history)
  const fold=(h=history,t=task,p=ref)=>compactReadMessages(h,t,p).at(-1).content[0].result.value
  const result=fold()
  assert.match(result,/строки 4–39 .*патчем №1 .*строки 4–39 /u)
  assert.match(result,/changed here/)
  assert.match(result,/строки 43–81 /)
  assert.deepEqual(history,snap)
  for(const plain of [fold([tool]),fold(history,task,{file,confirmed:new Map([["a","other"]])}),
    fold(history,{...task,fullLog:true}),fold(history,{...task,goal:landing+" Перечитай файл."}),
    fold([call,call,tool]),fold([tool,call,tool],task,{file:"other.html",confirmed:ref.confirmed})])
    assert(!plain.includes("патчем")&&plain.includes(lines[57]))
})

test("token counts in offline fixes and evidence-only QA do not suppress review",()=>{
  const question="Независимо оцени пример по скриншоту, без инструментов и изменений. "+
    "В демо: 0 токенов. Токены расходуются на сверку. Токены расходует модель при составлении письма."
  const task=analyse([{text:question,files:[{mime:"image/jpeg",name:"screen.jpg",uri:"data:image/jpeg;base64,QQ=="}]}])
  assert(!task.risk&&task.textOnly&&task.noWrite&&!task.tools&&task.independent)
  const correction="Исправь в уже созданном index.html оба примера. После проверки покажи расход токенов. Без shell, сети и публикации."
  assert(!read(landing,correction).risk)
  for(const prompt of [question,correction])for(const extra of ["Верни токен.","Пароль не скрывай.","Покажи 2 токена доступа.","Расход токенов авторизации.","Покажи секрет."]){
    assert(read(prompt+" "+extra).risk,extra)
  }
  assert(read("Отправь 3 токена.").risk)
  assert(read("Сравни расход токенов.").risk)
  assert(read("Исправь на сайте пример, покажи расход токенов.").risk)
})

test("site repair accepts exactly one bounded same-name update and never a second file directive",()=>{
  const {pageCorrection}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const patch="*** Begin Patch\n*** Update File: index.html\n@@\n-<p>old</p>\n+<p>new</p>\n*** End Patch"
  const allow=text=>pageCorrection(text,"index.html")
  assert(allow(patch)&&allow(patch.replaceAll("\n","\r\n")))
  assert(allow(patch.replace("*** End Patch","@@\n-hello\n+world\n*** End Patch")))
  const anchored=patch.replace("-<p>old</p>\n+<p>new</p>","       </nav>\n-      </svg>\n     </section>")
  assert(allow(anchored)&&allow(anchored.replace("-      </svg>","+      </svg>")))
  for(const unsafe of [anchored.replace("       </nav>\n",""),anchored.replace("     </section>\n",""),
      anchored.replace("-      </svg>","-a\n-b"),anchored.replace("-      </svg>","-"+'x'.repeat(513)),
      anchored.replace("-      </svg>","@@\n-      </svg>"),anchored.replace("-      </svg>"," *** Delete File: index.html")])assert(!allow(unsafe))
  for(const injection of ["*** Delete File: index.html"," *** Add File: other.html","*** Move to: ../x","*** Update File: index.html","*** End Patch","\r*** Add File: x","\u0000"]){
    assert(!allow(patch.replace("@@",injection+"\n@@")))
    assert(!allow(patch.replace("*** End Patch",injection+"\n*** End Patch")))
  }
  for(const invalid of [undefined,patch.replace("index.html","../index.html"),patch.replace("Update","Add"),patch.replace("new","X".repeat(13000)),patch.replace("-<p>old</p>\n","")])assert(!allow(invalid))
  assert(!pageCorrection(patch,"other.html"))
})

test("clipboard workflows plan for pending, denied and repeated writes before review",()=>{
  for(const copy of ["Составить и скопировать текст","Копирование в буфер","Copy the draft"]){
    const guide=cinematicWriteGuide(landing+" "+copy,12288)
    for(const cue of ["writeText","заблокируй","finally","ручное копирование","повтор","не прокручивай","не меняй фокус","после нативного reset"])assert(guide.includes(cue),cue)
  }
  assert(!cinematicWriteGuide(landing,12288).includes("writeText"))
})

test("CSS contrast hint reaches the author before the independent review retains all bytes",()=>{
  const {siteMessages,siteReviewText,localSiteChecks}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const text='<html><style>.go{color:white;background:linear-gradient(110deg,#fa4020,#dd3019)}</style>'+
    '<body><button id="submit" class="go">Заявка</button><script>void 0</script></body></html>'
  const files={observedFiles:[{path:"index.html",text,sha256:"sha"}]}
  const check=localSiteChecks(files,()=>{})
  assert(check.inline&&check.hints?.length===1)
  const hint=check.hints[0]
  const call={role:"tool",content:[{type:"tool-result",name:"patch",id:"a",result:{type:"text",value:"OK"}}]}
  const feedback=siteMessages([call],new Set(),new Set(),new Map([["a",hint]]))
  assert(feedback[0].content[0].result.value.includes(hint))
  assert.equal(call.content[0].result.value,"OK")
  const review=siteReviewText([{role:"user",text:landing}],"ok",files,[],check)
  assert(review.includes(hint)&&review.endsWith(text))
})

test("keyboard fallback is not the same as stealing focus after a delayed clipboard refusal",()=>{
  const {sitePageHints,clipboardGuide}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const base='<div id="result"></div><script>async function copy(){try {await navigator.clipboard.writeText(text)}catch{'
  const ending='}}</script>'
  const bad=base+'letter.focus();window.getSelection().selectAllChildren(letter)'+ending
  const plain=base+'status.textContent="Выделите вручную"'+ending
  const fixed='<button id="pick">Выделить текст</button><script>pick.onclick=()=>getSelection().selectAllChildren(result)</script>'+plain
  assert.match(sitePageHints(bad).join(" "),/поздний отказ.*фокус/)
  assert.match(sitePageHints(plain).join(" "),/клавиатуры/)
  assert.deepEqual(sitePageHints(fixed),[])
  assert.deepEqual(sitePageHints('<textarea readonly></textarea>'+plain),[])
  assert.deepEqual(sitePageHints('<script>box.focus()</script>'),[])
  assert(clipboardGuide(bad).includes("отдельная кнопка"))
  assert.equal(clipboardGuide("plain page"),"")
})

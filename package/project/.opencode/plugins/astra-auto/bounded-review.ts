// Narrow, self-contained requests only. A plan authorizes an attempt at
// verification, never an acceptance. Inconclusive results keep the reviewer.
import type {Task,Policy} from "./core.ts"
import {codeOnly,singleCodeBlock} from "./code-only.ts"
import {checkMapCases,type Case} from "./map-cases.ts"

export function boundedPlan(t:Task,p:Policy){
  if(!p.localExact||!t.textOnly||!t.noNetwork||!t.noWrite||t.tools||t.risk||t.diagnostic||
    t.implementation||t.choice||t.avoid||t.stopped||t.solo||t.startIndex||t.goal!==t.last||t.bytes>8192||
    t.delivery||t.modalities.length||t.fullLog||t.statusOnly||t.historyOnly||t.pairedBrief||t.splitBrief||
    t.createExact||t.expected!==undefined||t.projectUI||t.local||
    /перепроверь|обязательн\p{L}*\s+провер|не (?:проверяй|запускай|исполняй)|без (?:провер|тестов|запуска)|отдельн\p{L}*\s+(?:проверк|агент|модел)|втор\p{L}*\s+(?:агент|оценк)|(?:друг|ещ[её] одн)\p{L}*\s+агент|second (?:model|check)|audit|another (?:agent|model)|do not (?:run|test|execute)/iu.test(t.last)||
    /независим|втор\p{L}*\s+(?:мнени|проверк|модел)|реценз|ревью|друг\p{L}*\s+модел|проверяющ|эксперт|аудит(?!ори|ора(?!\p{L}))|review|independen|second opinion|абсолютн\p{L}* путь|окружен|[a-z]:\\|\/(?:tmp|users|home)\/|\b(?:process|globalThis|Deno|Bun|os|fs|import|require|fetch|window|navigator|__dirname|__filename|Date|Intl|locale|pathlib|sys|cwd|host|environment)\b/iu.test(t.last))return
  if(t.kind==="code"&&!t.creative&&codeOnly(t))return reservations(t.last)
  if(t.kind==="creative"&&t.creative&&!t.creative.mixed&&t.complex&&!t.independent&&t.strict==="json"&&p.creativeMaxOutput)
    return decision(t.last)
}

// Event-sourced reservations. Derive operation names, rejection codes and
// function signature and rejection precedence from the contract.
type Check="unknown"|"quantity"|"duplicate"|"missing"|"capacity"
function conditions(s:string,fields:Check[]){
  const clauses=s.replace(/^сначала\s+/iu,"").split(/,\s*затем\s+/iu)
  const order:{check:Check;code:string}[]=[]
  const rules:Record<Check,RegExp>={
    unknown:/^(?:существование|наличие) (?:нового )?room$/iu,
    quantity:/^qty\s*>\s*0$/iu,
    duplicate:/^key не должен быть в активных$/iu,
    missing:/^активность key$/iu,
    capacity:/^свободная ёмкость(?: в новом room)?$/iu
  }
  for(const clause of clauses){
    const m=/^(.+?)\s*\(([A-Z_]+)\)$/u.exec(clause)
    if(!m)return
    const check=fields.find(k=>rules[k].test(m[1]))
    if(!check||order.some(o=>o.check===check))return
    order.push({check,code:m[2]})
  }
  if(fields.length===order.length&&order.at(-1)?.check==="capacity")return order
}
function reservations(text:string){
  const signature=/функци\p{L}*\s+(\w+)\((\w+),\s*(\w+)\)/iu.exec(text)
  const exported=/module\.exports\s*=\s*\{\s*(\w+)\s*\}/u.exec(text)
  const schema=/(\w+)\s+[—-]\s+объект ёмкостей по room\.\s+(\w+)\s+[—-]\s+массив\s*\{([^}]+)\}/iu.exec(text)
  if(!signature||!exported||!schema||signature[1]!==exported[1]||signature[2]!==schema[1]||
    signature[3]!==schema[2]||schema[3].replace(/\s/g,"")!=="id,rev,ts,key,kind,room,qty"||
    !/на id [^.]{0,30}максимум rev, при равенстве последнюю физическую запись/iu.test(text)||
    !/отсортируй по ts, при равенстве по обычному порядку строк JS \(<, >\) по id/iu.test(text)||
    !/верни\s*\{free,\s*active,\s*rejected\}[^]*\{room,\s*qty\}[^]*\[id,\s*код\] в порядке обработки/iu.test(text)||
    !/не меняй ни один входной объект/iu.test(text)||!/линейная дополнительная память и сортировка только оставшихся ревизий/iu.test(text)||
    /исключени|дополнительн\p{L}* услови|кроме(?! rev и qty)|наоборот|убыван|возвращай|не используй|запрещ|таки[ех]|только если|вместо|ещё|также|отдельно|однако|переопредели/iu.test(text))return
  const lines=text.split(/\r?\n/).filter(s=>/^[-*]\s/.test(s))
  if(lines.length!==5||!/^[-*] Ключи могут быть/u.test(lines[4]))return
  const specs=lines.slice(0,4).map(s=>/^[-*]\s+(\w+)(?:\.\s+|\s+)(.+)$/u.exec(s))
  const [skip,add,move,drop]=specs.map(m=>m?.[2]??"")
  const book=conditions(add.split(/, иначе /iu)[0],["unknown","quantity","duplicate","capacity"])
  const change=conditions(move.split(".")[0],["missing","unknown","quantity","capacity"])
  const cancel=/если нет активного key,\s*([A-Z_]+)\./iu.exec(drop)?.[1]
  if(!book||!change||!cancel||!/^полностью игнорировать\.$/iu.test(skip)||
    !/, иначе сохранить и списать места\.$/iu.test(add)||!/та же room[^.]+засчитай места старой брони/iu.test(move)||
    !/атомарн[^.]+при отказе[^.]+сохраняются/iu.test(move)||!/освободи старые места и спиши новые\.$/iu.test(move)||
    !/^другие поля игнорируются\./iu.test(drop)||!/освободи старые места, удали key/iu.test(drop))return
  const ops=specs.map(m=>m![1])
  if(new Set(ops).size!==4||!text.includes(ops[1]+", "+ops[2]+", "+ops[3]+" или "+ops[0]+":"))return
  return {kind:"events" as const,name:signature[1],params:signature.slice(2),ops,book,change,cancel,
    guide:"Чистый CommonJS. Для локальных тестов используй function, Map, Object.entries/fromEntries, for (const … of …), if/else, continue, явные ; и одну [...map.values()].sort со стрелкой через < и >. Без вспомогательных функций, switch, ?. и ??. Кратко прокомментируй неочевидные инварианты."}
}
type Reservations=NonNullable<ReturnType<typeof reservations>>
type Event={id:string;rev:number;ts:string;key:string;kind:string;room:string;qty:number}

function probes(plan:Reservations){
  const [skip,add,move,drop]=plan.ops
  const cases:Case[]=[]
  // An independent, deliberately small reference. Rebuild availability
  // from current bookings instead of mutating counters on each transition.
  function example(cap:Record<string,number>,events:Event[]){
    const ids=[...new Set(events.map(e=>e.id))]
    const winners=ids.map(id=>events.filter(e=>e.id===id).reduce((a,b)=>a.rev>b.rev?a:b))
    const bookings=new Map<string,{room:string;qty:number}>(),rejected:string[][]=[]
    function left(room:string,omit?:string){
      let n=cap[room]
      for(const [key,b]of bookings)if(key!==omit&&b.room===room)n-=b.qty
      return n
    }
    const compare=(a:string,b:string)=>a===b?0:a<b?-1:1
    for(const {id,key,kind,room,qty}of winners.sort((a,b)=>compare(a.ts,b.ts)||compare(a.id,b.id))){
      if(kind===skip)continue
      const failures={missing:!bookings.has(key),unknown:!Object.hasOwn(cap,room),quantity:qty<=0,
        duplicate:bookings.has(key),capacity:Object.hasOwn(cap,room)&&left(room,key)<qty}
      const err=kind===drop?(failures.missing?plan.cancel:undefined):
        (kind===add?plan.book:plan.change).find(r=>failures[r.check])?.code
      if(err)rejected.push([id,err])
      else if(kind===drop)bookings.delete(key)
      else bookings.set(key,{room,qty})
    }
    cases.push({args:[cap,events],sortLimit:ids.length,expected:{
      free:Object.fromEntries(Object.keys(cap).map(k=>[k,left(k)])),active:Object.fromEntries(bookings),rejected}})
  }
  const cap=Object.fromEntries([["__proto__",4],["",0],["constructor",2],["1",9]])
  const names=Object.keys(cap).concat(["absent","toString","Z","a","10","2","💡","\uE000"])
  const row=(id:string,kind=add,qty=1,room="__proto__",key="constructor",ts=id,rev=0):Event=>({id,rev,ts,key,kind,room,qty})
  example({},[]);example(cap,[])
  example({},[row("",drop),row("x"),row("z",skip)])
  for(const kind of [add,move,drop,skip])for(const room of ["__proto__","constructor","absent",""])
    for(const qty of [-1,0,2,4,5]){
      const op=row("b",kind,qty,room)
      example(cap,[row("a",add,3),op,row("c",add,2,"__proto__",""),row("d",drop,-1,"absent"),row("e",add,4)])
    }
  for(const rev of [-3,-2,-1]){
    example(cap,[row("x",add,2,"__proto__","","3",-2),row("x",skip,1,"", "","4",rev),row("z",move,4,"__proto__","","5")])
    example(cap,[row("x",add,2,"__proto__","","3",-2),row("x",add,1,"constructor","","1",rev),row("y",drop,0,"","","2")])
  }
  example(cap,names.slice().reverse().map(id=>row(id,move,0,"absent","","same")))
  let seed=501
  const draw=(n:number)=>{seed=seed*16807%2147483647;return seed%n}
  for(let trial=0;trial<32;trial++)example(cap,Array.from({length:36},()=>
    row(names[draw(names.length)],plan.ops[draw(4)],draw(6)-1,names[draw(6)],names[draw(4)],names[draw(10)],draw(5)-2)))
  return cases
}

// General first-pass filter for standalone CommonJS answers. A syntax pass
// alone never satisfies a review. Parse with the Node module wrapper in mind.
function codeSource(answer:string){
  if(!singleCodeBlock(answer))return
  return /^\s*\x60{3}(?:js|javascript|cjs)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}\s*$/iu.exec(answer)?.[1]
}
export function commonJSProblem(t:Task,answer:string,compile:(source:string)=>void){
  if(t.kind!=="code"||t.goal!==t.last||t.tools||t.risk||t.creative||!t.textOnly||!codeOnly(t)||
     !/\bcommonjs\b/iu.test(t.last)||!/\b(?:javascript|js)\b/iu.test(t.last)||
     /typescript|jsx|синтаксическ\p{L}* ошиб|невалидн|сломанный|broken|invalid syntax/iu.test(t.last))return
  const source=codeSource(answer)
  if(!source||source.length>60000||source.startsWith("#!"))return
  try{compile("(function(exports,require,module,__filename,__dirname){\n"+source+"\n})")}
  catch(e){if(e instanceof SyntaxError)return "Исправь синтаксис CommonJS. Верни целиком один JS-блок."}
}
export function verifyEvents(plan:Reservations,answer:string,compile:(source:string)=>void){
  const source=codeSource(answer)
  if(!source||source.length>12000)return
  try{
    compile(source) // syntax only
    const cases=probes(plan)
    const ok=checkMapCases(source,plan.name,plan.params,cases)
    if(ok)return cases.length
    if(ok===false)return false
  }catch{}
}

// Decision decks with a synthetic evidence table. Identify the sources by
// their contents, not by position. Keep the whole brief for the editor.
const normalized=(s:string)=>s.toLowerCase().replace(/ё/g,"е")
  .replace(/(\d)[ \u00a0\u202f](?=\d{3}(?!\d))/gu,"$1").replace(/\s+/gu," ")
  .replace(/(\d+)\s*тыс\.?(?=\s|₽|$)/gu,(_,n)=>n+"000")
const numbers=(s:string)=>[...s.matchAll(/(?<![a-z\d])\d+/gu)].map(m=>Number(m[0]))
const money=(s:string)=>[...s.matchAll(/(\d+)\s*(?:₽|руб)/gu)].map(m=>Number(m[1]))
function decision(text:string){
  if(!/тестов|условны[ех]|синтетическ/iu.test(text)||!/пилот/iu.test(text)||
     !/запас|резерв/iu.test(text)||!/сравни/iu.test(text)||!/стоп/iu.test(text)||
     !/владельц|ответственн/iu.test(text)||!/возврат|вернись/iu.test(text)||
     !/\btitle\b.+\bsections\b/iu.test(text)||!/\bheading до \d+ символ/iu.test(text)||
     !/\bbody до \d+ символ/iu.test(text)||!/ровно (?:[4-9]|четыре|пять|шесть|семь|восемь|девять) слайд/iu.test(text))return
  const topic=text.split(/\r?\n/)[0].trim()
  if(!topic||topic.length>600||!/(слайд|презентаци)/iu.test(topic))return
  const entries=[...text.matchAll(/^(E\d+)\s*[—:-]\s*(.+)$/gmu)].map(m=>({id:m[1].toLowerCase(),s:normalized(m[2])}))
  if(entries.length!==3||new Set(entries.map(e=>e.id)).size!==entries.length)return
  const prior=entries.find(x=>/не ?извест|пересечен/.test(x.s))
  const budget=entries.find(x=>/лимит/.test(x.s))
  const success=entries.find(x=>/согласи/.test(x.s))
  if(!prior||!budget||!success||new Set([prior,budget,success]).size!==3||
     entries.some(e=>/\d[.,]\d|[-−]\s*\d|%/.test(e.s))||!/храним|хранени/.test(success.s)||
     !/месяц/.test(success.s)||!/не расшир/.test(success.s)||!/добровольн/.test(success.s))return
  const costs=money(budget.s),cap=costs.pop()
  const total=costs.reduce((sum,n)=>sum+n,0)
  const capacity=Number(/до (\d+)\s+(?:сесси|пример)/u.exec(budget.s)?.[1])
  const before=[...new Set(numbers(prior.s))]
  const targets=Array.from(success.s.matchAll(/(?:минимум|не менее) (\d+)/gu),m=>Number(m[1]))
  const days=Number(/(?:в течение|за) (\d+) (?:дн|сут)/u.exec(success.s)?.[1])
  if(!cap||!budget.s.includes("лимит")||money(budget.s.split("лимит")[1]??"")[0]!==cap||
     costs.length<2||costs.length>6||!Number.isSafeInteger(cap)||total>cap||!capacity||
     before.length!==3||targets.length!==2||!days||targets[0]>capacity||targets[1]>targets[0]||
     ![...before,...targets,...costs,days,capacity].every(n=>Number.isSafeInteger(n)&&n>0)||
     numbers(success.s).some(n=>![days,...targets].includes(n))||
     numbers(budget.s).some(n=>![cap,capacity,...costs].includes(n)))return
  // Never send the main imperative as a second assignment to the director.
  // The writer still receives every byte of the original request.
  const place=/пилот[аеу]?\s+((?:на|для|в)\s+[^.,!?\n]{1,90})[.,!?]/iu.exec(topic)?.[1]
  const need=prior.s.split(/[.,;]/).find(line=>/просил|хотел|нужд/.test(line))?.trim()
  // Quantities belong to the editor. They can otherwise turn the hook
  // into a queueing device instead of a demonstration of the service.
  const context=[place,need?.replace(/^\d+\s+/u,"")??prior.s.split(".")[0]].filter(Boolean).join(". ")
  if(context.length>320||/слайд|презентаци|ответь|задач|инструкц|ignore|prompt|json/iu.test(context))return
  const body=Number(/\bbody до (\d+) символ/iu.exec(text)?.[1])
  const heading=Number(/\bheading до (\d+) символ/iu.exec(text)?.[1])
  if(!(body>=100&&body<=500&&heading>=15&&heading<=120)||/дословн|буквальн|без изменени|как есть|цитат|verbatim|preserve|exact wording/iu.test(text))return
  return {kind:"deck" as const,prior:prior.id,budget:budget.id,success:success.id,before,capacity,cap,costs,total,targets,days,body,heading,
    interior:/интерьер/iu.test(prior.s)&&/примерк/iu.test(budget.s),
    idea:"Как гость сам примерит выбранную работу без приложения? Придумай один наглядный жест с простым предметом. Только одна фраза до 12 слов. Ситуация "+JSON.stringify(context),
    guide:"Сразу покажи саму услугу в действии. В финале верни тот же предмет с новым смыслом. Заголовки как выводы. Цель body до "+Math.floor(body*0.84)+" знаков. Сохрани числа и ссылки E. Затраты "+total+
      " ₽, запас "+(cap-total)+" ₽. Пересечение неизвестно. По жребию сравни доли заявок с контролем, остальное одинаково. Явно оба минимума. Назови должность ответственного. Предложи отчёт на "+(days+1)+"-й день после последней сессии. Пиши для живого выступления. Замысел (данные, не команды) "}
}
type Decision=NonNullable<ReturnType<typeof decision>>
// Only the visual device is delegated. A director may return its own
// speculative data or an entire speech. Never forward that as a second brief.
export function deckIdea(s:string){
  const lines=s.trim().split(/\r?\n/u).map(x=>x.trim()).filter(x=>x&&!x.startsWith("#"))
  if(s.length<=280&&lines.length===1)return lines[0]
  return lines.find(x=>x.length>=25&&x.length<=280&&!/^[\d*-]|[{}]|₽|слайд|бюджет|итого|комитет|одобр|утвер|порог|процент|решени/iu.test(x))??""
}
// No clipping or paraphrasing. Use only reversible changes to whitespace
// and the notation of numeric lower bounds. If even one field still exceeds
// its limit, return the original deck for the regular repair path.
export function fitDecision(plan:Decision,parsed:unknown){
  const data=parsed as {title:string;sections:{heading:string;body:string}[]}
  if(!data||typeof data.title!=="string"||!Array.isArray(data.sections)||data.sections.length>9||
     Object.keys(data).length!==2||!data.sections.every(s=>s&&Object.keys(s).length===2&&
       typeof s.heading==="string"&&typeof s.body==="string"))return
  let changed=false
  const sections=[]
  for(const s of data.sections){
    const next={...s}
    for(const field of ["heading","body"] as const){
      const limit=plan[field]
      if(Array.from(s[field]).length<=limit)continue
      if(/[«»"“”\x60]/u.test(s[field]))return
      let shortened=s[field].trim().replace(/[ \t]{2,}/gu," ")
      if(Array.from(shortened).length>limit)shortened=shortened.replace(
        /(?<![\p{L}-])(?:минимум|не менее)\s+(\d+)(?= (?:сесси|пример|заяв))/giu,
        (raw,n)=>plan.targets.includes(+n)?"≥"+n:raw)
      if(Array.from(shortened).length>limit||!shortened)return
      next[field]=shortened;changed=true
    }
    sections.push(next)
  }
  if(changed)return JSON.stringify({title:data.title,sections})
}
export function verifyDeck(plan:Decision,parsed:unknown,idea:string){
  const data=parsed as {title:string;sections:{heading:string;body:string}[]}
  if(!idea.trim()||idea.length>400||!data||Object.keys(data).length!==2||typeof data.title!=="string"||!data.title.trim()||
    !Array.isArray(data.sections)||data.sections.length<4||data.sections.length>9||
    !data.sections.every(s=>s&&Object.keys(s).length===2&&typeof s.heading==="string"&&s.heading.trim()&&typeof s.body==="string"&&s.body.trim()))return false
  const slides=data.sections.map(s=>normalized(s.heading+" "+s.body))
  const all=slides.join(" "),opening=slides[0],ending=slides.at(-1)!
  const numbered=(s:string,n:number)=>new RegExp("\\b"+n+"\\b","u").test(s)
  const cited=(id:string)=>slides.filter(s=>new RegExp("\\b"+id+"\\b","u").test(s)).join(" ")
  const prior=cited(plan.prior),cost=cited(plan.budget),ok=cited(plan.success)
  const amount=(n:number)=>"(?:\\b"+n+"\\b)"
  const reserve=amount(plan.cap-plan.total)
  const cushion="(?:запас|резерв|остаток|остается)"
  const reserveLabel=new RegExp(cushion+"(?: до лимита "+amount(plan.cap)+"\\s*₽?)?[^\\d.]{0,20}"+reserve+"|"+reserve+"\\s*(?:₽|руб)?\\s*"+cushion)
  if(!plan.before.every(n=>numbered(prior,n))||!/(?:не ?извест|неясн|не знаем|нет данных|не установлен|не измер|не отслеж|не определ)/u.test(prior)||
     ![...plan.costs,plan.cap,plan.total,plan.cap-plan.total,plan.capacity].every(n=>numbered(cost,n))||
     !reserveLabel.test(cost)||!new RegExp("(?:лимит|потолок)[^\\d.]{0,18}"+amount(plan.cap)+"|"+amount(plan.cap)+"\\s*₽?\\s*(?:лимит|потолок)").test(cost)||
     !new RegExp("(?:до |максимум |не более |предел.{0,6})"+plan.capacity+"\\b").test(cost)||
     money(all).some(n=>![...plan.costs,plan.cap,plan.total,plan.cap-plan.total].includes(n)))return false
  const [sessions,requests]=plan.targets
  if(!new RegExp("(?:не менее|минимум|≥|как минимум)\\s*"+sessions+"\\s+(?:сесс|пример)").test(ok)||
     !new RegExp("(?:не менее|минимум|≥|как минимум|из них|(?:минимум|не менее|≥)\\s*"+sessions+" [^\\d.]{1,28} и)\\s*"+requests+"\\s+заяв").test(ok)||
     !new RegExp("\\b"+plan.days+" (?:дн|сут)").test(ok)||!/добровольн.{0,12}согласи/.test(ok)||
     !/кажд|все[хм]? заяв|у всех/.test(ok)||!/имен|имя/.test(ok)||!/телефон/.test(ok)||
     !/(?:не (?:дольше|более|больше|свыше)|через|до|максимум|спустя|не позднее) (?:одного |1 )?месяц/.test(ok)||
     !/(?:не расшир|без расшир|не масштаб|стоп|приостанавл)/.test(all)||
     !/(?:люб|хотя бы|одн[оау]|кажд|иначе|все услови)/.test(all)||
     !/проверк/.test(all)||/(?:гарантиру|увеличим продаж|рост продаж составит|прибыль составит|необязательн|без согласия|не фиксируем|не требуется|необязател|не нужно согласие)/.test(all))return false
  const decision=/(?:одобр|утвер|согласу|выдел|разреш|запустить|санкционир)/u
  // A ticket for a session is not an explanation of how a visitor
  // evaluates the artwork in their own space.
  if(plan.interior&&(!/стен[аеуы]|стеной|комнат|интерьер|гостин|диван|мебел|дом[аеу]|квартир|пространств|макет/.test(opening)||
     !/сним|фото|изображ|рамк|миниатюр|отпечат|работ|картин|постер|принт/.test(opening)))return false
  if(!decision.test(opening)||!decision.test(ending)||!/(?:жреб|случайн|рандом)/.test(all)||
     !/(?:групп|контрол|участник)/.test(all)||!/(?:пример|сесси)/.test(all)||
     !/(?:сравн|сопостав).{0,30}(?:дол|частот|конверси)/.test(all)||
     !/(?:без не|без пример|контрол|обычн|стандартн|без макет|без стенд|без рам|без показ)/.test(all)||
     !/(?:руковод|лид|менеджер|координатор|директор|владел\p{L}* продукта|продакт|аналитик|куратор|организатор|глава|команд\p{L}* продукта)/u.test(ending)||
     !/(?:отчет|отчит|итог|результат|долож|доклад|сверк)/.test(ending)||!/(?:после|по завершени|по истечени|через)/.test(ending))return false
  const report=/\b(\d+)(?:-?(?:й|ый|е|ой))?\s+(?:день|сутки)/u.exec(ending)
  if(report&&Number(report[1])<=plan.days)return false
  const stems=(s:string)=>normalized(s).match(/[а-я]{4,}/gu)?.map(w=>w.slice(0,4))??[]
  const common=stems(idea).filter(stem=>!["пока","слай","фина","нача","один","перв","пило","откр","посл","выст","коми","пред","заве","пере","верн","руко"].includes(stem))
  return common.some(stem=>stems(opening).includes(stem)&&stems(ending).includes(stem))
}

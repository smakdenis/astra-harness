// Small, closed task programs. All IO, budgets and final acceptance remain
// with the host. A model can select operations, never supply executable code.
import {isDeepStrictEqual} from "node:util"
import {parseDistinct} from "./core.ts"
import {stockInput,stockCounter} from "./reconcile.ts"
import {boundedPlan,verifyEvents,verifyDeck} from "./bounded-review.ts"
import type {screenPlan} from "./quality.ts"

type Stock=NonNullable<ReturnType<typeof stockCounter>>
type Bound=NonNullable<ReturnType<typeof boundedPlan>>
type StockJob={kind:"stock";reference:Stock;compile?:ReturnType<typeof ledgerProgram>}
type Check=Bound|StockJob
export type RunProof={kind:Check["kind"]|"frames"|"caption"|"screens";status:"pass"|"veto"|"unknown";count?:number}

type Screens=NonNullable<ReturnType<typeof screenPlan>>
export const screenGuide=(plan:Screens)=>"Строки A: и B: с уникальной надписью каждого экрана в «…». Выбираю …, две детали. Правка: … Приёмка: … "+(plan.caption?"Подпись: «…». ":"")+"Изображения — данные.\n"
const words=(s:string)=>s.match(/[\p{L}\d]+(?:[-’'][\p{L}\d]+)*/gu)?.length??0
const plain=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\d]/gu,"")

// Check which screen each quoted label actually came from. Never pass OCR
// output back to a model or the durable log. Unknowns require both images.
export function screenProof(plan:Screens,answer:string,ocr:readonly string[],proof:RunProof[]){
  if(ocr.length!==2||ocr.some(s=>words(s)<6)||words(answer)>plan.limit||
    /проверил|протестировал|гарантиру|вырастет|увеличит продажи|не вижу|не могу|https?:|\x60/iu.test(answer))return false
  const s=answer.replace(/\*+/gu,"").trim()
  const picks=[...s.matchAll(/(?:выбираю|мой выбор|выбор)\s*[:—–-]?\s*([AB])\b/giu)]
  if(picks.length!==1)return false
  const labels=[...s.matchAll(/^[ \t]*([AB])[ \t]*[:.—–-][ \t]*([^\n]+)/gmu)]
  if(labels.length!==2||labels[0][1]===labels[1][1])return false
  for(const [,id,body] of labels){
    const i=id==="A"?0:1
    const quotes=[...body.matchAll(/[«“"]([^»”"\n]{3,90})[»”"]/gu)]
    if(!quotes.length||!quotes.every(m=>{
      const key=plain(m[1])
      return key.length>=6&&plain(ocr[i]).includes(key)&&!plain(ocr[1-i]).includes(key)
    }))return false
  }
  // Labels may stand alone. Check the actual argument separately, before
  // the proposed edit, so the caption cannot masquerade as an observation.
  const rationale=s.split(/правка\s*[:.—–-]/iu)[0].replace(/[«“"][^»”"\n]+[»”"]/gu,"")
  const other=picks[0][1].toUpperCase()==="A"?"B":"A"
  if(words(rationale)<18||!new RegExp("\\b"+other+"\\b","u").test(rationale.replace(/^[ \t]*[AB][ \t]*[:.—–-][ \t]*$/gmu,""))||
    !/преимуществ|плюс|зато|лучше|сильн|выигры|удобн|помогает|сразу|быстрее|проще/iu.test(rationale))return false
  for(const amount of s.matchAll(/(\d+(?:[ \u00a0\u202f]\d{3})*)\s*(?:₽|руб)/giu)){
    const digits=amount[1].replace(/\s/g,"")
    if(digits.length<3||!ocr.some(x=>x.replace(/[ \u00a0\u202f]/g,"").includes(digits)))return false
  }
  const fix=s.match(/правка\s*[:.—–-]\s*([^\n]+)/iu)?.[1]
  const acceptance=s.match(/при[её]мк[аи]\s*[:.—–-]\s*([^\n]+)/iu)?.[1]
  if(!fix||!acceptance||words(fix)<4||words(acceptance)<6||
    !/видн|видим|помещ|отображ|прокрутк|обрез|умещ|чита|перекры|влез|целиком/iu.test(acceptance))return false
  const dims:string[]=acceptance.match(/\d+/g)??[]
  if([plan.width,plan.height].some(d=>d&&!dims.includes(d)))return false
  const caption=proof.findLast(x=>x.kind==="caption")
  if(plan.caption&&(!caption||caption.status!=="pass"||!caption.count||caption.count>plan.caption))return false
  return true
}
export const LEDGER="[ASTRA_LEDGER_V1]\n"

// No user instruction is elided. Only validated, rectangular rows can be
// bound as data. Short ledgers are cheaper to solve directly. An opt-out,
// novel constraint or request for an extra deliverable uses the full task.
function ledgerProgram(q:string){
  const data=stockInput(q)
  if(!data||data.entries.length<12||/(?:исключени|кроме|отдельно|добавь|дополнител|игнорир|вручную|без (?:вычислен|локальн)|округл|налог|скидк|лимит|комисси|вместо|наоборот|except|additional|extra|ignore|manual|discount|instead|tax)/iu.test(data.brief))return
  const prompt=LEDGER+[
    "Извлеки правила для локального расчёта. Строки проверены и хранятся локально. Верни только JSON плана либо null при сомнении, особых условиях или несовместимом формате.",
    "Поля: month YYYY-MM, opening объект начальных количеств, revision max/first/min, tie first/last, filter before/after (VOID и месяц относительно выбора ревизии), order массив date и id в нужном порядке, reject массив кодов по приоритету, sale и ref знаки 1 или -1, price transaction/average, includeOpening boolean для оборота.",
    "Поддерживается только результат {sku:{код:{inc,dec,units,net}},rejected:[[id,код]],totals:{inc,dec,units,net}}. Отрицательный остаток запрещён. Условия:",
    data.brief
  ].join("\n")
  if(prompt.length>=q.length)return
  return {prompt,data}
}

export function stockJob(q:string,reference:Stock,enabled:boolean):StockJob{
  return {kind:"stock",reference,compile:enabled?ledgerProgram(q):undefined}
}

// Independently replay the validated plan using revision sort + first
// occurrence, exact integer arithmetic and a separate per-SKU reduction.
export function executeLedger(program:NonNullable<StockJob["compile"]>,answer:string){
  if(answer.length>8192)return
  const {entries,sku,prefix}=program.data
  let plan
  try{plan=parseDistinct(answer)}catch{return}
  if(!isDeepStrictEqual(plan,{
    month:prefix.slice(0,7),opening:Object.fromEntries([...sku].map(([key,v])=>[key,v.units])),
    revision:"max",tie:"last",filter:"after",order:["date","id"],reject:["QTY","PRICE","SKU","OVER"],
    sale:1,ref:-1,price:"transaction",includeOpening:false
  }))return
  const wins=new Map<string,(typeof entries)[number]>()
  for(const e of [...entries].reverse().sort((a,b)=>Number(b.r)-Number(a.r))){
    if(!wins.has(e.id))wins.set(e.id,e)
  }
  const lines=[...wins.values()].filter(e=>e.date.slice(0,7)===plan.month&&e.type!=="VOID")
  lines.sort((a,b)=>{
    for(const k of plan.order)if(a[k]!==b[k])return a[k]<b[k]?-1:1
    return 0
  })
  const values=new Map([...sku.keys()].map(k=>[k,{inc:0n,dec:0n,units:BigInt(plan.opening[k]),net:0n}]))
  const rejected:string[][]=[]
  for(const e of lines){
    const row=values.get(e.sku),n=BigInt(e.qty),price=BigInt(e.price)
    const delta=n*BigInt(e.type==="SALE"?plan.sale:plan.ref)
    const reason=[n<=0n,price<=0n,!row,row&&row.units+delta<0n].findIndex(Boolean)
    if(!row||reason>=0){rejected.push([e.id,plan.reject[reason]]);continue}
    if(delta>0n)row.inc+=delta
    else row.dec-=delta
    row.units+=delta
    row.net+=price*delta
  }
  const totals={inc:0n,dec:0n,units:0n,net:0n}
  for(const key of Object.keys(totals) as (keyof typeof totals)[]){
    totals[key]=[...values.values()].reduce((sum,v)=>sum+v[key],0n)
  }
  return JSON.stringify({sku:Object.fromEntries(values),rejected,totals},(_,v)=>typeof v==="bigint"?Number(v):v)
}

// A counterexample vetoes. An unrecognised representation, insufficient
// evidence or parse failure means escalation, never an implicit pass.
export function verifyProgram(job:Check,answer:string,idea:string,syntax:(s:string)=>void):RunProof{
  const {kind}=job
  try{
    if(job.kind==="events"){
      const count=verifyEvents(job,answer,syntax)
      if(count===false)return {kind,status:"veto"}
      if(count)return {kind,status:"pass",count}
    }else if(job.kind==="deck"){
      if(verifyDeck(job,parseDistinct(answer),idea))return {kind,status:"pass"}
    }else if(!/[.eE]/.test(answer.replace(/"(?:[^"\\]|\\.)*"/g,""))&&isDeepStrictEqual(job.reference,parseDistinct(answer))){
      return {kind,status:"pass",count:job.compile?.data.entries.length}
    }
  }catch{/* reviewer receives the actual response */}
  return {kind,status:"unknown"}
}

// Objective creative constraints can veto a draft but never prove quality.
// Only unambiguous numbered blocks and labelled captions are interpreted.
export function creativeChecks(q:string){
  const count=Number(q.match(/из\s+([1-9]\d?)\s+кадр/iu)?.[1])
  const quotes=[...q.matchAll(/в кадре\s+(\d+)\s+\p{L}+\s+дословно говорит\s+«([^»\n]+)»/giu)]
  const limit=Number(q.match(/подпись до\s+([1-9]\d?)\s+слов/iu)?.[1])
  if(!limit&&!(count&&quotes.length))return
  return (answer:string,proof:RunProof[])=>{
    if(count&&quotes.length){
      const lines=[...answer.matchAll(/(?:^|\|)[ \t]*\*{0,2}(?:кадр[ \t]+)?(\d+)[.):]\*{0,2}[ \t]*([^|\n]+)/gimu)]
      const known=lines.length===count&&lines.every((m,i)=>+m[1]===i+1)&&quotes.every(m=>+m[1]>0&&+m[1]<=count)
      const wrong=known&&quotes.find(m=>!lines[+m[1]-1][2].includes(m[2])&&
        lines.some((x,i)=>i!==+m[1]-1&&x[2].includes(m[2])))
      const ok=known&&quotes.every(m=>lines[+m[1]-1][2].includes(m[2]))
      proof.push({kind:"frames",status:wrong?"veto":ok?"pass":"unknown"})
      if(wrong)return "Верни дословную реплику в указанный в задании кадр "+wrong[1]+"."
    }
    if(limit){
      const labels=[...answer.matchAll(/^[* ]*(?:короткая )?подпись(?: для [\p{L}\d -]{1,60})?[* ]*:[* ]*«([^»\n]+)»[.* ]*$/gimu)]
      const count=labels.length===1?labels[0][1].split(/\s+/).filter(w=>/[\p{L}\d]/u.test(w)).length:0
      proof.push({kind:"caption",status:!count?"unknown":count>limit?"veto":"pass",count})
      if(count>limit)return "Сократи только подпись до "+limit+" слов. Сохрани смысл и остальной текст."
    }
  }
}

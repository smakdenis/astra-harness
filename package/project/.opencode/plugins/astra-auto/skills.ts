// A project learns combinations of reviewed operations, never prompts,
// model-generated code, filenames, example answers or permission changes.
import type {Task} from "./core.ts"
import type {Domain} from "./quality.ts"
import {qualityPlan} from "./quality.ts"
import type {Attempt, Sample} from "./research.ts"

const operations={
  evidence:[/источник|выдум|не подтверж|не обоснован|домыс|факт|атрибуц|evidence|unsupported|source/iu,
    "Отдели наблюдения от выводов. Проверь каждое спорное утверждение по доступному источнику."],
  coverage:[/пропущ|пропуск|отсутств|не указ|не учт|упущ|missing|omit/iu,
    "Сопоставь итог с каждым обязательным пунктом и последней поправкой."],
  totals:[/итог|арифмет|расч[её]т|сумм|количеств|остат(?:ок|к)|единиц|процент|знаменател|amount|total|quantity/iu,
    "Пересчитай итог другим способом. Сверь исходные строки, знак, единицы и знаменатель."],
  boundary:[/грани[цч]|(?<!\p{L})пуст|дубл|повтор|порядок|ревизи|отказ|edge case|duplicate|empty|order/iu,
    "Проверь крайний случай и повтор операции. Сопоставь состояние до и после отказа."],
  continuity:[/персонаж|между кадрами|непрерыв|последовательност|не совпада|геро[йя]|continuity|character/iu,
    "Сопоставь ключевые детали каждого кадра с первым. Объясняй изменения событием в сцене."],
  measurable:[/критери|при[её]мк|уже выполн|эффект|цель|целев|конверси|acceptance|criterion|goal/iu,
    "Свяжи правку с целью. Критерий успеха должен отличать исправленный вариант от исходного."],
  layout:[/мобильн|прокрутк|обрезан|перекры|нечита|проход|планировк|отступ|наезд|overflow|clip|overlap/iu,
    "Сверь размеры и видимость главного объекта в заданных границах. Не предполагай другие размеры."],
  wording:[/тон|стил[ья]|штамп|канцеляр|голос|аудитори|клише|tone|voice|style/iu,
    "Сохрани голос и интонацию для заданной аудитории. Замени общие слова конкретной деталью."],
  length:[/сократи|длин|объ[её]м|лимит|слов|символ|characters|length|words/iu,
    "Проверь длину каждой ограниченной части в единицах из задания, сохраняя обязательные детали."]
} as const
export type Op=keyof typeof operations
const codes=Object.keys(operations) as Op[]
const allowed:Record<Domain,Op[]>={
  site:["measurable","layout","boundary","wording"],slides:["totals","layout","measurable","wording"],
  comic:["continuity","layout","wording"],image:["layout","continuity","measurable"],
  space:["layout","totals","measurable"],software:["boundary","measurable"],
  workbook:["boundary","totals"],analysis:["totals","measurable","boundary"],
  writing:["wording","measurable"],general:[]
}
export function recipe(t:Task,defects:string):Op[]{
  const available=new Set<Op>(["coverage","evidence","length",...qualityPlan(t).domains.flatMap(d=>allowed[d])])
  return codes.filter(k=>available.has(k)&&operations[k][0].test(defects)).slice(0,3)
}
export type SkillEvent={scope:string;turn:string;ops:Op[];event:"learn"|"used"|"stop"}
export function skillScope(t:Task){
  if(t.risk||t.privatePhotos||t.historyOnly||t.statusOnly||t.stopped||t.solo||t.createExact||
     t.expected!==undefined||t.fullLog||t.choice||t.avoid||t.diagnostic||
     /^(?:переведи|скопируй|извлеки|дословно|translate|copy|extract)(?:\s|:)/iu.test(t.last))return
  const domains=qualityPlan(t).domains.sort().join("+")
  const form=t.delivery?t.delivery.files.map(f=>f.format).sort().join("+"):
    t.tools?"tools":t.modalities.length?"vision":t.strict??"text"
  return [domains,t.kind,form,t.creative?.domain??"plain"].join("/")
}
const valid=(s:SkillEvent)=>typeof s.scope==="string"&&/^[a-z0-9+/-]{1,140}$/u.test(s.scope)&&
  typeof s.turn==="string"&&/^[a-f0-9]{24}$/u.test(s.turn)&&Array.isArray(s.ops)&&s.ops.length>0&&
  s.ops.length<=3&&s.ops.every(x=>codes.includes(x))&&new Set(s.ops).size===s.ops.length
export function library(rows:Sample[]){
  const active=new Map<string,Op[]>()
  for(const row of rows.slice(-200)){
    const s=row?.skill
    if(!s||!valid(s))continue
    if(s.event==="stop")active.delete(s.scope)
    if(s.event==="learn"&&row.accepted===true&&row.reviews>=2)
      active.set(s.scope,[...s.ops])
  }
  return active
}
export function skillAdvice(ops:Op[]){
  if(!ops.length)return ""
  return "Из проверенных правок проекта. Только если применимо к текущему заданию. "+ops.map(k=>operations[k][1]).join(" ")
}
export function learnSkill(scope:string,turn:string,applied:Op[],candidate:Op[],attempts:Attempt[],
  trace:{ref:string;result:string}[],accepted:boolean):SkillEvent|undefined{
  const reviews=trace.filter(x=>x.result.startsWith("review"))
  const last=reviews.at(-1)
  if(applied.length&&(reviews.some(x=>x.result==="review-veto")||trace.some(x=>x.result==="document-mismatch")))return {scope,turn,ops:applied,event:"stop"}
  if(!accepted||last?.result!=="review"||trace.at(-1)!==last||
     attempts.some(a=>a.actual!==a.requested||a.retries||!a.requests))return
  const votes=attempts.filter(a=>a.role==="review")
  if(!attempts.some(a=>a.role==="worker")||votes.length!==reviews.length||votes.some((v,i)=>v.actual!==reviews[i].ref||v.requests!==1||
    attempts.some(a=>a.role==="worker"&&a.actual?.split("#")[0]===v.actual?.split("#")[0])))return
  if(applied.length)return {scope,turn,ops:applied,event:"used"}
  if(candidate.length&&reviews.length===2&&reviews[0].result==="review-veto"&&
     trace.slice(trace.indexOf(reviews[0])+1,-1).some(x=>x.result==="file-repair"||x.result==="format-pass"))
    return {scope,turn,ops:candidate,event:"learn"}
}

// Compile only unambiguous single-location amendments to a fixed operation.
// The controller owns the coordinates and the original, not the writer.
export function patchPlan(format:string,item:any,feedback:string){
  if(!item||!Array.isArray(item.names)||item.names.length!==1||feedback.includes(" · "))return
  const matches=[...feedback.matchAll(/(?:^|[^\p{L}])(ячейк\p{L}*|cell|слайд\p{L}*|slide|раздел\p{L}*|section|абзац\p{L}*|paragraph)\s*(?:№|#)?\s*([A-Z]?[1-9]\d{0,3})(?![\p{L}\d])/giu)]
  if(matches.length!==1||/все[хм]? |целиком|нескольк|весь |всю |every |all |[0-9]\s*(?:[-–—:,]|и |and )\s*[A-Z]?\d/iu.test(feedback))return
  const [,kind,pos]=matches[0]
  const at=Number(pos)-1
  if(["xlsx","csv"].includes(format)&&/^(ячейк|cell)/iu.test(kind)&&/^[A-Z]\d+$/iu.test(pos)&&Array.isArray(item.rows)){
    if((feedback.match(/(?<![\p{L}\d])[A-Z][1-9]\d*(?![\p{L}\d])/gu)??[]).length!==1)return
    const row=Number(pos.slice(1))-1,col=pos.toUpperCase().charCodeAt(0)-65
    if(!Array.isArray(item.rows[row])||col>=item.rows[row].length)return
    return {target:pos,shape:'{"value":"текст или число для одной ячейки"}',apply:(v:any)=>{
      if(!single(v,"value")||!(typeof v.value==="string"||Number.isFinite(v.value))||item.rows[row][col]===v.value)return
      const rows=item.rows.slice()
      rows[row]=rows[row].slice();rows[row][col]=v.value
      return {...item,rows}
    }}
  }
  if(["docx","pptx","pdf"].includes(format)&&/^(?:слайд|slide|раздел|section)/iu.test(kind)&&
    Array.isArray(item.sections)&&item.sections[at]){
    return {target:kind+" "+pos,shape:'{"heading":"…","body":"…"}',apply:(v:any)=>{
      if(!v||Object.keys(v).length!==2||typeof v.heading!=="string"||typeof v.body!=="string"||
        !v.heading.trim()||!v.body.trim()||v.heading===item.sections[at].heading&&v.body===item.sections[at].body)return
      const sections=item.sections.slice();sections[at]={heading:v.heading,body:v.body}
      return {...item,sections}
    }}
  }
  if(["txt","md"].includes(format)&&/^(?:абзац|paragraph)/iu.test(kind)&&typeof item.text==="string"){
    const parts=item.text.split(/((?:\r?\n){2,})/u)
    if(!parts[2*at]?.trim())return
    return {target:kind+" "+pos,shape:'{"text":"новый абзац"}',apply:(v:any)=>{
      if(!single(v,"text")||typeof v.text!=="string"||!v.text.trim()||/[\r\n]/u.test(v.text)||v.text===parts[2*at])return
      return {...item,text:parts.map((p:string,i:number)=>i===2*at?v.text:p).join("")}
    }}
  }
}
function single(x:any,key:string){
  return x!==null&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===1&&Object.hasOwn(x,key)
}

// Compile explicit, standalone constraints from this user turn only. Never
// execute formulas. An inconclusive comparison is left to the reviewer.
// All tables produced by our renderer have one header row.
type DocumentCheck={name:string;problem:(item:any)=>string|undefined}
export function documentChecks(t:Task):DocumentCheck[]{
  if(t.startIndex||t.goal!==t.last||t.risk||t.solo||t.historyOnly||t.statusOnly||
    !t.delivery||t.delivery.files.length!==1||t.delivery.images||t.last.length>16000||
    /[\x60]|(?:^|\n)\s*>|(?:^|\s)(?:пример|цитата|вместо|условно|примерно|если|дословно|например|example|sample|ignore)(?!\p{L})/iu.test(t.last))return []
  const format=t.delivery.files[0].format,table=format==="xlsx"||format==="csv"
  const rules:DocumentCheck[]=[]
  const seen=new Set<string>()
  const lines=t.last.split(/(?:\.\s+|\n+|;\s*)/u).map(x=>x.trim().replace(/[.!]$/u,""))
  for(const s of lines){
    const count=/^ровно ([1-9]\d{0,3}) (строк(?:а|и)? данных|столб(?:ец|ца|цов)|слайд(?:а|ов)?)$/iu.exec(s)
    if(count){
      const size=Number(count[1]),field=count[2].toLowerCase()
      if(table&&field.startsWith("строк"))
        rules.push({name:"rows",problem:d=>d.rows.length===size+1?undefined:"Неверное количество строк данных. Нужно "+size+" без заголовка."})
      if(table&&field.startsWith("столб"))
        rules.push({name:"columns",problem:d=>d.rows[0].length===size?undefined:"Неверное количество столбцов. Нужно "+size+"."})
      if(format==="pptx"&&field.startsWith("слайд"))
        rules.push({name:"slides",problem:d=>d.sections.length===size?undefined:"Неверное количество слайдов. Нужно "+size+"."})
    }
    const sum=/^сумма столбца «([\p{L}\d_ -]{1,48})» (?:равна|=) (-?\d{1,12})(?:[,.](\d{1,2}))?$/iu.exec(s)
    if(!table||!sum)continue
    const id=sum[1],target=BigInt(sum[2]+(sum[3]??"").padEnd(2,"0"))
    if(seen.has(id))return []
    seen.add(id)
    rules.push({name:"sum",problem:({rows})=>{
      const column=rows[0].indexOf(id)
      if(column<0||column!==rows[0].lastIndexOf(id))return
      let total=0n
      for(const row of rows.slice(1)){
        const n=row[column]
        if(typeof n!=="number")return
        const part=/^(-?\d{1,12})(?:\.(\d{1,2}))?$/u.exec(String(n))
        if(!part)return
        total+=BigInt(part[1]+(part[2]??"").padEnd(2,"0"))
      }
      if(total!==target)return "Неверная сумма столбца «"+id+"». Проверь каждую строку по заданию."
    }})
  }
  const names=rules.map(r=>r.name).filter(x=>x!=="sum")
  return rules.length>10||new Set(names).size!==names.length?[]:rules
}

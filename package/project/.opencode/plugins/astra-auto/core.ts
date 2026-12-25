// Pure, deterministic routing and acceptance. No provider SDK, filesystem or secrets.
export const VERSION = "2.0.0-rc.2"
export const ROUTER = "astra-auto"
export type Ref = { providerID:string; id:string; variant?:string }
export const refKey = (r:Ref) => r.providerID+"/"+r.id+(r.variant && r.variant!=="default" ? "#"+r.variant : "")
export type Policy = { providers:string[]; prefer:string[]; preferByKind:Record<string,string[]>; localProviders:string[]; maxRequests:number; maxOutput:number; crossProviderReview:boolean }
export const defaultPolicy:Policy = {providers:[],prefer:[],preferByKind:{},localProviders:[],maxRequests:8,maxOutput:4096,crossProviderReview:false}
export function policy(value:unknown):Policy {
  if(!value || typeof value!=="object" || Array.isArray(value))throw Error("Invalid Astra Auto policy")
  const v=value as Record<string,unknown>
  const list=(a:unknown,k:string)=>{if(!Array.isArray(a)||a.some(x=>typeof x!=="string"||!x||x.includes("*"))||a.length>200)throw Error("Invalid policy "+k);return [...new Set(a)] as string[]}
  const strings=(k:string)=>list(v[k]??[],k)
  const integer=(k:string,d:number,min:number,max:number)=>{const x=v[k]??d;if(typeof x!=="number"||!Number.isInteger(x)||x<min||x>max)throw Error("Invalid policy "+k);return x}
  const byKind=v.preferByKind??{}
  if(typeof byKind!=="object"||byKind===null||Array.isArray(byKind))throw Error("Invalid preferByKind")
  const preferByKind:Record<string,string[]>={}
  for(const [k,a] of Object.entries(byKind)){
    if(!["code","text","math","extract","vision","research"].includes(k))throw Error("Invalid task class")
    preferByKind[k]=list(a,k)
  }
  if(v.crossProviderReview!==undefined && typeof v.crossProviderReview!=="boolean")throw Error("Invalid crossProviderReview")
  return {providers:strings("providers"),prefer:strings("prefer"),preferByKind,localProviders:strings("localProviders"),maxRequests:integer("maxRequests",8,1,24),maxOutput:integer("maxOutput",4096,256,16384),crossProviderReview:v.crossProviderReview===true}
}
export const isLoopback=(s:unknown)=>{try{const u=new URL(String(s));return (u.protocol==="http:"||u.protocol==="https:") && ["127.0.0.1","[::1]","localhost"].includes(u.hostname)&&!u.username&&!u.password}catch{return false}}
type RawModel = {id:string;providerID:string;modelID?:string;canonical?:string;family?:string;type?:string;enabled?:boolean;status?:string;settings?:Record<string,unknown>;capabilities?:{tools?:boolean;input?:readonly string[];output?:readonly string[]};variants?:readonly {id:string}[];limit?:{context:number;input?:number;output:number}}
export type Candidate = {ref:Ref;alias:string;local:boolean;tools:boolean;input:string[];context:number;maxInput:number;output:number}
export function inventory(models:readonly RawModel[], p:Policy):Candidate[]{
  const out:Candidate[]=[]
  for(const m of models){
    if(m.providerID===ROUTER||m.enabled!==true||m.status==="deprecated"||m.type&&m.type!=="chat"||!m.capabilities?.output?.includes("text"))continue
    const local=p.localProviders.includes(m.providerID)&&isLoopback(m.settings?.baseURL)
    if(!local&&!p.providers.includes(m.providerID))continue
    for(const variant of [undefined,...(m.variants??[]).map(x=>x.id).filter(x=>x!=="default")]){
      out.push({ref:{providerID:m.providerID,id:m.id,...(variant?{variant}:{})},alias:(m.canonical??m.providerID)+"/"+(m.modelID??m.id),local,tools:m.capabilities.tools===true,input:[...(m.capabilities.input??[])],context:m.limit?.context??0,maxInput:m.limit?.input??m.limit?.context??0,output:m.limit?.output??0})
    }
  }
  return out
}
export type UserTurn={text?:string;files?:readonly {uri:string;name?:string}[];id?:string}
export type Task={startIndex:number;goal:string;last:string;solo:boolean;local:boolean;noNetwork:boolean;noWrite:boolean;textOnly:boolean;fullLog:boolean;independent:boolean;strict:"json"|"number"|undefined;stopped:boolean;tools:boolean;risk:boolean;complex:boolean;kind:string;modalities:string[];bytes:number;expected?:string;createExact?:{name:string;content:string}}
const continueRe=/^(?:да|ок|хорошо|дальше|продолж(?:ай|ить|аем)?|доделай|сделай дальше|ещ[её]|проверь|закончи|continue|go on|keep going|finish|yes|ok)(?:\s+(?:по плану|это|пожалуйста|дальше))?[.!\s]*$/iu
const soloRe=/(?:самостоятельно|без делегирования|без субагентов|do not delegate|no subagents|\bsolo\b)/iu
const textOnlyRe=/(?:^\s*только текст\s*:|без файлов[,\s]+(?:без )?команд[,\s]+(?:и\s+)?(?:без )?(?:сети|интернета)|text only|no tools)/iu
const localRe=/(?:только локальн|без облак|не (?:передавай|отправляй).{0,30}(?:облако|провайдерам)|local.only|offline|no cloud)/iu
const noNetRe=/(?:без (?:интернет|сет[ьи])|не используй (?:интернет|сеть)|no (?:network|internet)|offline)/iu
const noWriteRe=/(?:не (?:меняй|изменяй|записывай|менять|изменять|трогать)|без (?:изменений|записи)|read.only|no (?:writes|changes)|do not (?:edit|write))/iu
const stopRe=/^\s*(?:стоп|остановись|останови|stop|cancel)(?:\b|[.!,:\s]|$)/iu
const independentRe=/(?:независим[а-я]+ (?:проверк|ревью)|independent review)/iu
const fileRe=/\b[\w-]+\.(?:md|txt|[cm]?[jt]sx?|py|jsonc?|html|css|csv|pdf)\b|репозитор|файл|проект|readme|workspace/iu
const actionRe=/исправ|создай|сохрани|запусти|обнов|реализ|удали|отправ|install|implement|fix |edit |write |run |deploy|publish/iu
const searchRe=/поищи|найди|источник|интернет|search|browse|verify|audit|аудит/iu
const sensitiveRe=/парол|секрет|токен|медиц|юрид|финанс|договор|персональн|безопас|удали|password|secret|security|medical|legal|financial|delete/iu
const followRe=/^(?:сделай (?:чуть )?(?:короче|кратче|вежливее|официальнее|проще)|сократи ещё|замени только|измени только|поменяй только|сохрани формат|не меняй|только объясни|без |самостоятельно|независимая проверка)/iu
function modality(f:{uri:string;name?:string}) {
  const s=(f.name??f.uri).toLowerCase().split(/[?#]/)[0]
  if(/^data:image\//.test(f.uri)||/\.(png|jpe?g|gif|webp|bmp|heic)$/.test(s))return "image"
  if(/^data:application\/pdf/.test(f.uri)||s.endsWith(".pdf"))return "pdf"
  if(/^data:audio\//.test(f.uri)||/\.(wav|mp3|m4a|ogg)$/.test(s))return "audio"
  if(/^data:video\//.test(f.uri)||/\.(mp4|mov|webm)$/.test(s))return "video"
  return "file"
}
export function exact(q:string):string|undefined{
  const sort=/^(?:отсортируй|sort):\s*(-?\d{1,15}(?:\s*,\s*-?\d{1,15}){1,99})\s*[.!]?$/iu.exec(q.trim())
  if(sort)return sort[1].split(",").map(Number).sort((a,b)=>a-b).join(", ")
  const m=/^(?:посчитай|вычисли|calculate)\s*:?\s*(-?\d{1,15})\s*([+*×/÷−-])\s*(-?\d{1,15})\s*(?:[.!]|только число|number only)?$/iu.exec(q.trim())
  if(!m)return
  const a=BigInt(m[1]),b=BigInt(m[3])
  if(m[2]==="+")return String(a+b)
  if(/[-−]/.test(m[2]))return String(a-b)
  if(/[*×]/.test(m[2]))return String(a*b)
  if(b!==0n&&a%b===0n)return String(a/b)
}
export function analyse(turns:readonly UserTurn[]):Task{
  let t:Task={startIndex:0,goal:"",last:"",solo:false,local:false,noNetwork:false,noWrite:false,textOnly:false,fullLog:false,independent:false,strict:undefined,stopped:false,tools:false,risk:false,complex:false,kind:"text",modalities:[],bytes:0}
  for(const [index,u] of turns.entries()){
    const q=(u.text??"").trim();const files=u.files??[]
    const continuation=(continueRe.test(q)||followRe.test(q)||stopRe.test(q)||/предыдущ|по этому|см\. выше|как выше|по плану|previous|as above/iu.test(q)||q.length<180&&/не (?:менять|трогать|удалять|изменять)|сохрани (?:ограничения|геометрию)/iu.test(q))&&!!t.goal
    if(!continuation)t={...t,startIndex:index,bytes:0,goal:q,solo:false,local:false,noNetwork:false,noWrite:false,textOnly:false,fullLog:false,independent:false,strict:undefined,stopped:false,tools:false,risk:false,complex:false,modalities:[],expected:undefined,createExact:undefined}
    t.last=q
    t.solo ||= soloRe.test(q);t.local ||= localRe.test(q);t.noNetwork ||= noNetRe.test(q)||t.local
    t.noWrite ||= noWriteRe.test(q)&&!/не (?:меняй|менять|изменяй|изменять|трогать) (?:геометри|цвет|форму|размер)/iu.test(q);t.textOnly ||= textOnlyRe.test(q)
    t.fullLog ||= /полны[йе]\s+(?:лог|вывод|отчёт)|full (?:log|output)|verbatim|без сокращений/iu.test(q)
    t.independent ||= independentRe.test(q)
    t.stopped ||= stopRe.test(q)
    if(t.stopped)t.noWrite=true
    if(/(?:только|strict|only)\s+JSON|JSON\s+only/iu.test(q))t.strict="json"
    if(/только число|number only/iu.test(q))t.strict="number"
    t.modalities=[...new Set([...t.modalities,...files.map(modality)])]
    t.tools ||= (fileRe.test(q)&&actionRe.test(q))||searchRe.test(q)||
      actionRe.test(q)&&/(?:код|баг|скрипт|рефактор|typescript|python|\bcode\b|\btest\b)/iu.test(q)||
      /^(?:запусти|установи|удали|отправь|опубликуй|install|deploy|publish|run |delete |send )/iu.test(q)||t.modalities.includes("file")
    t.risk ||= sensitiveRe.test(q)
    t.complex ||= q.length>500||/полный|сравни|анализ|аудит|несколько|comprehensive|compare|multi.step|analysis/iu.test(q)
    const combined=t.goal+" "+q
    t.kind=t.modalities.length?"vision":/код|баг|скрипт|рефактор|typescript|python|\bcode\b|readme/iu.test(combined)?"code":/расч[её]т|посчитай|вычисли|calculate|смет|бюджет/iu.test(combined)?"math":/закуп|тендер|извлеки|документ|extract/iu.test(combined)?"extract":searchRe.test(combined)?"research":"text"
    if(!continuation){
      t.expected=exact(q)
      const create=/^(?:создай файл|create file)\s+([A-Za-z0-9][A-Za-z0-9_-]{0,80}\.(?:txt|md|json|csv))\s+(?:с точным содержимым|with exact content):\r?\n([\s\S]{1,16384})$/iu.exec(u.text??"")
      if(create){t.createExact={name:create[1],content:create[2]};t.tools=true;t.kind="code"}
    }
    else if(!continueRe.test(q)){t.expected=undefined;t.createExact=undefined}
    t.bytes+=new TextEncoder().encode(q).length+files.reduce((n,f)=>n+Math.min(f.uri.length,10000000),0)
  }
  if(t.textOnly){t.tools=false;t.noNetwork=true;t.noWrite=true}
  return t
}
export type Observation={ref:string;kind:string;ok:boolean;version:string;task:string}
export function select(candidates:readonly Candidate[],task:Task,p:Policy,observations:readonly Observation[]=[],current?:Ref,excluded:readonly string[]=[]){
  const skip:Record<string,string>={}
  const unique=new Map<string,Observation>()
  for(const o of observations)if(o.version===VERSION&&o.kind===task.kind)unique.set(o.task+"|"+o.ref,o)
  const ranked=candidates.flatMap(c=>{
    const key=refKey(c.ref)
    let reason=""
    if(excluded.includes(key))reason="excluded"
    else if(task.local&&!c.local)reason="local-only"
    else if(task.tools&&!c.tools)reason="tools"
    else if(task.modalities.some(m=>m!=="file"&&!c.input.includes(m)))reason="modality"
    // Conservative UTF-8 bytes as upper bound for text plus instructions and response reserve.
    else if(c.context<task.bytes+8192+p.maxOutput||c.maxInput<task.bytes+8192||c.output<Math.min(p.maxOutput,1024))reason="window"
    if(reason){skip[key]=reason;return []}
    const rows=[...unique.values()].filter(o=>o.ref===key).slice(-100)
    const wins=rows.filter(o=>o.ok).length,n=rows.length
    const mean=(wins+2)/(n+4), lower=mean-Math.sqrt(mean*(1-mean)/(n+5))*(task.risk?1.64:1)
    const preference=[...(p.preferByKind[task.kind]??[]),...p.prefer].findIndex(x=>x===key||x===c.ref.providerID+"/"+c.ref.id||x===c.ref.providerID)
    const effort=["minimal","low","medium","high","xhigh","max"].indexOf(c.ref.variant??"")
    return [{candidate:c,key,n,quality:lower,preference:preference<0?999:preference,sticky:current&&key===refKey(current)?1:0,effort}]
  }).sort((a,b)=>{
    // Only let comparable evidence override a cold-start user priority; never claim it is a benchmark.
    if((a.n>=3||b.n>=3)&&Math.abs(a.quality-b.quality)>.08)return b.quality-a.quality
    return a.preference-b.preference||b.sticky-a.sticky||(task.risk||task.tools||task.independent||task.complex?b.effort-a.effort:a.effort-b.effort)||a.key.localeCompare(b.key)
  })
  return {ranked,skip,confidence:ranked[0]?.n>=10?"measured":"cold-start"}
}
export function validate(task:Task,answer:string):{ok:boolean;verified:boolean;reason:string}{
  if(!answer.trim()||/^(?:я )?не (?:смог|выполнил|удалось)|^(?:i (?:could not|failed)|error:)/iu.test(answer.trim()))return {ok:false,verified:false,reason:"empty or explicit failure"}
  if(task.expected!==undefined)return {ok:answer.trim()===task.expected,verified:answer.trim()===task.expected,reason:"exact arithmetic"}
  if(task.strict==="number"&&!/^-?\d+(?:[.,]\d+)?$/.test(answer.trim()))return {ok:false,verified:false,reason:"number only"}
  if(task.strict==="json")try{JSON.parse(answer)}catch{return {ok:false,verified:false,reason:"invalid JSON"}}
  return {ok:true,verified:false,reason:"format only"}
}
export function reviewVerdict(text:string):boolean{
  try{const x=JSON.parse(text);return x!==null&&Object.keys(x).sort().join(",")==="defects,verdict"&&x.verdict==="pass"&&Array.isArray(x.defects)&&x.defects.length===0}catch{return false}
}

export function allowedTool(task:Task,name:string):boolean{
  if(task.stopped||task.textOnly||!task.tools)return false
  if(task.createExact)return !task.noWrite&&/^(?:write|read)$/i.test(name)
  if(/^(?:read|glob|grep|list|question)$/i.test(name))return true
  if(task.noWrite)return false
  if(/^(?:edit|write|apply_patch|patch|todo(?:read|write)?)$/i.test(name))return true
  return !task.noNetwork&&!task.local&&/^shell$/i.test(name)
}

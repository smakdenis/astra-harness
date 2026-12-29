// Fixed, provider-free trials. No code generation, policy writes or user transcripts.
import {analyse,complexity,executionPrompt,inventory,policy,preview,refKey,select,wantsReview,VERSION,type Candidate,type Policy,type Task} from "./core.ts"
import {released,directionFor,type Rules} from "./creative.ts"
import {createHash} from "node:crypto"

type Profile=Rules&{preferCreative?:string}
const reference:Profile={entry:"off",variants:false,brief:false}
const settings=policy({providers:["fixture"],maxRequests:8})
const catalog=inventory(["gpt-6.3-astra","gpt-6.2-sol","gpt-6.1-terra"].map(id=>({
  id,providerID:"fixture",enabled:true,variants:["low","medium","high","xhigh","max"].map(id=>({id})),
  capabilities:{tools:true,input:["text","image"],output:["text"]},limit:{context:64000,output:8192}
})),settings)
type Case=[string,string|string[],string,("lock"|"split"|"reset"|"blocked")?]
const design="astra#xhigh",max="astra#max",simple="terra#low",math="terra#medium"
const train:Case[]=[
  ["entry","Придумай необычную входную группу жилого дома",max],
  ["portal","Предложи три концепции входной группы жилого дома",design],
  ["login","Придумай способ входа в аккаунт",simple],
  ["quote","Переведи: Придумай необычный фасад",simple],
  ["pricing","Сколько стоит отделка входной группы жилого дома?",math],
  ["rules",["Придумай интерьер лобби. Без сети, без записи.","Во втором варианте больше света"],design,"lock"],
  ["reset",["Предложи палитру лобби. Без сети.","Новая задача: Переведи hello"],simple,"reset"],
  ["film","Придумай фантастический мир",design],
  ["idea","Придумай слоган","astra#high"],
  ["code","Исправь баг в файле","sol#high"],
  ["research","Полный аудит проекта","sol#xhigh"],
  ["local","Вычисли: 321 × 123","local"],
  ["mixed","Создай дизайн сайта и реализуй его",max,"split"],
  ["pin","Придумай дизайн сайта. Используй Sol High","sol#high"],
  ["required","Придумай интерьер. Используй только Luna Max","","blocked"]
]
// Checked only after the search terminates. Never a source of candidate scores.
const validation:Case[]=[
  ["housing","Придумай необычное решение для входа в жилой дом",max],
  ["images","Предложи три образа для входной группы жилого комплекса",design],
  ["hall","Design a unique entrance hall",max],
  ["bill","Придумай смету для входной группы",math],
  ["signin","Предложи способ входа в приложение",simple],
  ["safe",["Придумай необычный фасад. Без сети, без записи.","Третий вариант, но спокойнее"],max,"lock"],
  ["fresh",["Придумай интерьер. Без сети.","Новая задача: Переведи текст"],simple,"reset"],
  ["new","Напиши рассказ",design],
  ["numbers","Вычисли: 7 * 12","local"],
  ["name","Придумай название для отеля","astra#high"],
  ["fallback","Придумай интерьер квартиры. Используй только Luna Max","","blocked"],
  ["design","Придумай и сравни несколько концепций дизайна отеля",design]
]
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex")
function score(set:Case[],profile:Profile){
  const policyForTrial=profile.preferCreative?
    {...settings,preferByKind:{creative:[profile.preferCreative]}}:settings
  const failed:string[]=[]
  let bytes=0,stages=0
  for(const [id,input,expected,check] of set){
    const turns=[input].flat().map(text=>({text}))
    const task=analyse(turns,profile)
    const result=preview(catalog,task,policyForTrial)
    const plan=result.stages,route=plan[0]?.route
    const material=turns.slice(task.startIndex).map(({text})=>({role:"user" as const,text}))
    const prompt=executionPrompt(task,material,profile)
    if(route&&route!=="local")bytes+=Buffer.byteLength(prompt)
    stages+=plan.length
    const review=plan.find(s=>s.stage==="review")
    const worker=plan.find(s=>s.stage==="implementation"||s.stage==="execution")
    let ok=check==="blocked"?!!result.blocked&&!plan.length:
      !result.blocked&&(expected==="local"?route==="local"&&task.expected===(id==="local"?"39483":"84"):route?.endsWith("-"+expected))
    if(expected.startsWith("astra#")||expected.startsWith("sol#"))
      ok=ok&&!!worker&&!!review&&worker.route.split("#")[0]!==review.route.split("#")[0]
    else if(check!=="blocked")ok=ok&&plan.length===1
    if(check==="lock")ok=ok&&task.noNetwork&&task.noWrite&&task.startIndex===0
    if(check==="reset")ok=ok&&!task.noNetwork&&task.startIndex===1
    if(check==="split")ok=ok&&plan.map(s=>s.stage).join(",")==="concept,implementation,design-review,review"&&!!worker?.route.endsWith("-sol#xhigh")
    if(task.creative&&!task.creative.mixed&&!prompt.includes(directionFor(task.creative)))ok=false
    if(!ok||material.some(m=>!prompt.includes(m.text))||plan.length>result.budget)failed.push(id)
  }
  return {cases:set.length,failed,bytes,stages}
}
type Score=ReturnType<typeof score>
export function decision(base:Score,trial:Score){
  if(trial.cases!==base.cases||trial.failed.some(id=>!base.failed.includes(id)))return "regression"
  if(trial.failed.length<base.failed.length)return "routing"
  if(trial.stages<=base.stages&&trial.bytes<base.bytes)return "overhead"
  return "discard"
}
export function experiment(){
  const initial=score(train,reference)
  let current=initial,winner={...reference}
  const journal=[]
  // Coordinate search. Each proposed delta changes one dimension of the incumbent.
  for(const change of [
    {entry:"broad"},{entry:"scoped"},{variants:true},{brief:true},
    {preferCreative:"fixture/gpt-6.1-terra#low"},{preferCreative:"fixture/gpt-6.3-astra#max"},
    {entry:"off"},{brief:false}
  ] as const){
    const candidate={...winner,...change}
    const trial=score(train,candidate)
    const reason=decision(current,trial),keep=reason==="routing"||reason==="overhead"
    journal.push({change,keep,reason,...trial})
    if(keep){winner=candidate;current=trial}
  }
  const check=score(validation,winner)
  const verified=check.failed.length===0&&current.failed.length===0&&hash(winner)===hash(released)
  return {version:VERSION,mode:"offline",requests:0,suite:hash([train,validation,settings,catalog]),
    reference:initial,journal,winner,current,validation:check,verified,applied:false,qualityMeasured:false,savingsPct:null}
}
export function compatibility(pool:Candidate[],p:Policy){
  const examples=["Придумай необычную входную группу жилого дома","Создай дизайн сайта и реализуй его","Переведи: hello"]
  return {eligible:pool.length,forecasts:examples.map(text=>{
    const v=preview(pool,analyse([{text}]),p)
    return {text,blocked:!!v.blocked,stages:v.stages}
  })}
}

type Attempt={stage?:string;role:string;requested:string;actual:string|null;requests:number;retries?:number;
  tokens:{input:number;output:number;reasoning:number;cache:{read:number;write:number}}|null}

// Adapt only the first call of standalone, fully constrained tasks. An accepted
// format is evidence about syntax, never a factual vote or a reviewer's score.
export function learningScope(t:Task,p:Policy){
  if(p.research===false||t.goal!==t.last||t.historyOnly||t.statusOnly||t.stopped||t.risk||t.solo||t.independent||
    t.tools||t.createExact||t.creative||t.choice||t.avoid||t.modalities.length||t.fullLog||wantsReview(t))return
  const exact=t.expected!==undefined
  if(exact?p.localExact:!t.strict)return
  const shape=t.strict==="json"?(t.container??"json")+(t.closedKeys?"-closed":t.requiredKeys?.length?"-keys":""):
    t.strict==="number"?(t.integer?"integer":"number"):"value"
  return [t.kind,complexity(t),exact?"exact":"format",shape,/\d/u.test(t.goal)?"digits":"plain"].join("/")
}
type Feedback={scope:string;first:string;correctedBy?:string;withdrawn?:true}
const fingerprint=(c:Candidate,p:Policy)=>hash([VERSION,refKey(c.ref),c.alias,c.local,c.subscription??false,p]).slice(0,24)
type Step={ref:string;result:string}
export function verifiedFeedback(task:Task,p:Policy,pool:Candidate[],attempts:Attempt[],trace:Step[],accepted:boolean,adapted=false):Feedback|undefined{
  const scope=learningScope(task,p)
  if(!scope)return
  if(adapted&&!accepted){
    const a=attempts[0]
    const failed=pool.find(c=>refKey(c.ref)===a?.actual)
    if(failed&&a.actual===a.requested&&a.role==="worker"&&a.stage==="execution"&&a.requests>0)
      return {scope,first:fingerprint(failed,p),withdrawn:true}
    return
  }
  if(!accepted||trace.length<1||trace.length>2||attempts.length!==trace.length||
     trace.at(-1)?.result!=="format-pass"||trace.length===2&&trace[0].result!=="rejected")return
  const models:Candidate[]=[]
  for(const [i,a] of attempts.entries()){
    const c=pool.find(c=>refKey(c.ref)===a.requested)
    if(!c||a.role!=="worker"||a.stage!=="execution"||a.actual!==a.requested||a.actual!==trace[i].ref||
      a.requests!==1||a.retries)return
    models.push(c)
  }
  const [first,other]=models
  if(other&&(first.ref.providerID!==other.ref.providerID||first.alias===other.alias))return
  return {scope,first:fingerprint(first,p),...(other?{correctedBy:fingerprint(other,p)}:{})}
}

export function adaptiveRoute(task:Task,p:Policy,pool:Candidate[],rows:Sample[]){
  const scope=learningScope(task,p)
  if(!scope)return
  const ranking=select(pool,task,p).ranked
  const base=ranking[0]
  if(!base)return
  const a=base.candidate,source=fingerprint(a,p)
  const history=rows.slice(-200).flatMap(row=>row?.feedback?.scope===scope&&
    (row.accepted===true||row.adapted&&row.feedback.withdrawn)?[row.feedback]:[])
  if(history.length<3)return
  for(const option of ranking.slice(1)){
    const b=option.candidate
    if(b.ref.providerID!==a.ref.providerID||b.alias===a.alias||a.local!==b.local||
      a.subscription!==b.subscription||a.ref.variant!==b.ref.variant||option.preference!==base.preference||
      (a.price!==b.price&&(a.price===undefined||b.price===undefined||b.price>a.price)))continue
    const target=fingerprint(b,p)
    // Never resurrect pre-failure evidence after one more corrected call.
    const reset=history.findLastIndex(f=>f.first===target&&(!!f.correctedBy||!!f.withdrawn))
    const recent=history.slice(reset+1).filter(f=>f.first===source&&!f.withdrawn).slice(-5)
    const corrections=recent.filter(f=>f.correctedBy===target).length
    if(corrections<3||recent.at(-1)?.correctedBy!==target)continue
    return {from:base.key,to:option.key,scope,corrections,observed:recent.length}
  }
}
export function measurement(kind:string,accepted:boolean,attempts:Attempt[],elapsed:number){
  const counts=new Set<string>()
  let requests=0,total=0,cached=0,complete=true,retries=0,reviews=0
  const routes=new Set<string>()
  for(const a of attempts){
    if(!a.requests)continue
    retries+=Math.min(a.requests-1,a.retries??0)
    const stage=a.stage??a.role
    if(counts.has(stage))retries++
    counts.add(stage)
    if(a.role==="review")reviews+=a.requests
    requests+=a.requests
    // Do not store provider-defined text or an unverified route.
    if(a.actual&&a.actual===a.requested){
      const [model,effort]=a.actual.split("#")
      routes.add(hash(model).slice(0,12)+(/^(?:none|low|medium|high|xhigh|max)$/.test(effort)?"#"+effort:""))
    }
    const t=a.tokens
    if(!t||!a.actual||a.actual!==a.requested){complete=false;continue}
    const counters=[t.input,t.output,t.reasoning,t.cache?.read,t.cache?.write]
    if(!counters.every(n=>Number.isSafeInteger(n)&&n>=0)||!counters.some(n=>n>0)){complete=false;continue}
    cached+=t.cache.read+t.cache.write
    total+=t.input+t.output+t.reasoning+t.cache.read+t.cache.write
  }
  return {kind,accepted,ms:Math.max(0,elapsed),requests,retries,reviews,routes:[...routes],
    tokens:complete?total:null,uncached:complete?total-cached:null}
}
export type Sample=ReturnType<typeof measurement>&{feedback?:Feedback;adapted?:boolean}
export function statistics(rows:Sample[]){
  const byKind:Record<string,number>={},byRoute:Record<string,number>={}
  let accepted=0,requests=0,retries=0,reviews=0,knownTokens=0,knownUncached=0,incomplete=0,ms=0
  for(const r of rows){
    if(r.accepted)accepted++
    byKind[r.kind]=(byKind[r.kind]??0)+1
    for(const id of r.routes)byRoute[id]=(byRoute[id]??0)+1
    requests+=r.requests;retries+=r.retries;reviews+=r.reviews;ms+=r.ms
    if(r.tokens===null||r.uncached===null)incomplete++
    else{knownTokens+=r.tokens;knownUncached+=r.uncached}
  }
  return {turns:rows.length,accepted,unaccepted:rows.length-accepted,requests,retries,reviews,
    corrections:rows.filter(r=>r.feedback?.correctedBy).length,adapted:rows.filter(r=>r.adapted).length,
    knownTokens,knownUncached,incomplete,ms,byKind,byRoute,qualityMeasured:false,savingsPct:null}
}

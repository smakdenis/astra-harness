// Fixed, provider-free trials. No code generation, policy writes or user transcripts.
import {analyse,canReview,specialistRole,complexity,workload,meritDomain,critics,stages,resources,needsCalculation,executionPrompt,inventory,policy,preview,refKey,select,wantsReview,VERSION,type Candidate,type Policy,type Task} from "./core.ts"
import {released,directionFor,type Rules} from "./creative.ts"
import {latentRoute} from "./artifacts.ts"
import {qualityPlan} from "./quality.ts"
import {createHash} from "node:crypto"

type Profile=Rules&{preferCreative?:string}
const reference:Profile={entry:"off",variants:false,brief:false}
const settings=policy({providers:["fixture"],maxRequests:8})
const catalog=inventory(["gpt-6.3-astra","gpt-6.2-sol","gpt-6.1-terra"].map(id=>({
  id,providerID:"fixture",enabled:true,variants:["low","medium","high","xhigh","max"].map(id=>({id})),
  capabilities:{tools:true,input:["text","image"],output:["text"]},limit:{context:64000,output:8192}
})),settings)
type Case=[string,string|string[],string,("lock"|"split"|"reset"|"blocked")?]
const design="astra#max",max="astra#max",simple="terra#low",math="terra#medium"
const train:Case[]=[
  ["entry","Придумай необычную входную группу жилого дома",max],
  ["portal","Предложи три концепции входной группы жилого дома",design],
  ["login","Придумай способ входа в аккаунт",simple],
  ["quote","Переведи: Придумай необычный фасад",simple],
  ["pricing","Сколько стоит отделка входной группы жилого дома?",math],
  ["rules",["Придумай интерьер лобби. Без сети, без записи.","Во втором варианте больше света"],design,"lock"],
  ["reset",["Предложи палитру лобби. Без сети.","Новая задача: Переведи hello"],simple,"reset"],
  ["film","Придумай фантастический мир",design],
  ["idea","Придумай слоган",max],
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
  ["name","Придумай название для отеля",max],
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

export type Attempt={partialTokens?:NonNullable<Attempt["tokens"]>;stage?:string;role:string;requested:string;actual:string|null;requests:number;retries?:number;
  tokens:{input:number;output:number;reasoning:number;cache:{read:number;write:number}}|null}

// Adapt only the first call of standalone, fully constrained tasks. An accepted
// format is evidence about syntax, never a factual vote or a reviewer's score.
export function learningScope(t:Task,p:Policy){
  if(p.research===false||p.adaptiveRouting===false||t.goal!==t.last||t.historyOnly||t.statusOnly||t.stopped||t.risk||t.solo||t.independent||
    t.tools||t.createExact||t.creative||t.choice||t.avoid||t.modalities.length||t.fullLog||wantsReview(t))return
  const exact=t.expected!==undefined
  if(exact?p.localExact:!t.strict)return
  const shape=t.strict==="json"?(t.container??"json")+(t.closedKeys?"-closed":t.requiredKeys?.length?"-keys":""):
    t.strict==="number"?(t.integer?"integer":"number"):"value"
  return [t.kind,complexity(t),exact?"exact":"format",shape,/\d/u.test(t.goal)?"digits":"plain"].join("/")
}
type Feedback={scope:string;first:string;correctedBy?:string;withdrawn?:true}
export const fingerprint=(c:Candidate,p:Policy)=>hash([VERSION,refKey(c.ref),c.alias,c.modelID,c.local,c.subscription??false,c.price,c.input,c.tools,c.context,c.maxInput,c.output,p]).slice(0,24)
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
  let requests=0,total=0,cached=0,complete=true,retries=0,reviews=0,reviewNet=0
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
    if(a.stage==="latent"&&a.actual===latentRoute&&a.requested===latentRoute)continue
    const t=a.tokens
    if(!t||!a.actual||a.actual!==a.requested){complete=false;continue}
    const counters=[t.input,t.output,t.reasoning,t.cache?.read,t.cache?.write]
    if(!counters.every(n=>Number.isSafeInteger(n)&&n>=0)||!counters.some(n=>n>0)){complete=false;continue}
    cached+=t.cache.read+t.cache.write
    if(a.role==="review")reviewNet+=t.input+t.output+t.reasoning
    total+=t.input+t.output+t.reasoning+t.cache.read+t.cache.write
  }
  complete=complete&&Number.isSafeInteger(total)
  return {kind,accepted,ms:Math.max(0,elapsed),requests,retries,reviews,routes:[...routes],
    reviewNet:complete?reviewNet:null,
    tokens:complete?total:null,uncached:complete?total-cached:null}
}
export type Sample=ReturnType<typeof measurement>&{skill?:import("./skills.ts").SkillEvent;quality?:QualityRecord;feedback?:Feedback;adapted?:boolean;reviewed?:ReviewSample;depth?:import("./review-depth.ts").DepthRecord;stockLocal?:true;boundedLocal?:"events"|"deck"}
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

// Independent first-pass evidence is deliberately distinct from format corrections.
// Do not use the assistant's self-assessment or an accepted final revision as a
// first-pass success. No text, hash of the prompt or live provider identifier.
type ReviewSample={scope:string;author:string;judge:string;session:string;turn?:string;outcome:"pass"|"rework"|"withdraw"}
export function reviewScope(t:Task,p:Policy){
  if(p.research===false||p.adaptiveRouting===false||!wantsReview(t)||t.goal!==t.last||t.historyOnly||
     t.statusOnly||t.stopped||t.risk||t.solo||t.tools||t.createExact||t.creative?.mixed||t.implementation||
     t.choice||t.avoid||t.modalities.length||t.fullLog||t.expected!==undefined||t.pairedBrief||t.splitBrief||
     t.kind==="spreadsheet"||resources(t,p).requests<2||t.bytes>16000)return
  return hash([VERSION,qualityPlan(t).domains,t.kind,workload(t),p.specialistRouting?specialistRole(t):null,complexity(t),meritDomain(t),t.creative?.domain,t.creative?.effort,
    t.strict,t.container,t.integer,t.closedKeys,t.requiredKeys?.length,needsCalculation(t),t.independent,t.local,t.noWrite,
    t.noNetwork,t.bytes<=600?0:t.bytes<=2000?1:t.bytes<=5000?2:3,p]).slice(0,24)
}
function comparableJudge(t:Task,p:Policy,worker:Candidate,judge:Candidate){
  return (worker.ref.providerID===judge.ref.providerID||p.specialistRouting&&p.specialistReview&&
    canReview(worker,judge,t,{...p,crossProviderReview:false}))&&canReview(worker,judge,t,p)
}
export function reviewSample(t:Task,p:Policy,pool:Candidate[],attempts:Attempt[],trace:Step[],accepted:boolean,
  explicitVeto:boolean,session:string,adapted=false,turn?:string):ReviewSample|undefined{
  const scope=reviewScope(t,p)
  if(!scope||!session)return
  const [a,b]=attempts
  const worker=pool.find(c=>refKey(c.ref)===a?.requested)
  if(!worker||a.role!=="worker"||a.stage!=="execution"||!a.requests)return
  const author=fingerprint(worker,p)
  const info={scope,author,session:hash([VERSION,session]).slice(0,24),
    ...(turn?{turn:hash([VERSION,session,turn]).slice(0,24)}:{})}
  const withdrawn:ReviewSample|undefined=adapted?{...info,judge:"",outcome:"withdraw"}:undefined
  if(!b||a.actual!==a.requested||b.actual!==b.requested||b.role!=="review"||b.stage!=="review"||
     a.requests!==1||b.requests!==1||a.retries||b.retries||trace[0]?.ref!==a.actual||
     trace[0].result!=="format-pass"||trace[1]?.ref!==b.actual)return withdrawn
  const judge=pool.find(c=>refKey(c.ref)===b.actual)
  if(!judge||!comparableJudge(t,p,worker,judge))return withdrawn
  const clean=accepted&&attempts.length===2&&trace.length===2&&trace[1].result==="review"
  if(!clean&&!(explicitVeto&&trace[1].result==="review-veto"))return withdrawn
  return {...info,judge:fingerprint(judge,p),outcome:clean?"pass":"rework"}
}
const natural=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0
const known=(r:Sample)=>natural(r.tokens)&&natural(r.uncached)&&r.tokens>=r.uncached&&
  (r.requests===0?r.tokens===0:r.uncached>0&&natural(r.requests))
const sum=(values:number[])=>values.reduce((n,x)=>n+x,0)
const percentile=(v:number[],n:number)=>v.length?[...v].sort((a,b)=>a-b)[Math.ceil(n*v.length)-1]:null
function recent(rows:Sample[],scope:string,author:string,judge:string){
  const sessions=new Set<string>(),history:Sample[]=[]
  for(const row of rows.slice(-200).reverse()){
    const s=row?.reviewed
    if(!s||s.scope!==scope||s.author!==author)continue
    // A missing receipt on a promoted route is enough to revoke, not to
    // count against its quality. Never revive evidence from before a veto.
    if(s.outcome==="withdraw"||s.judge!==judge)break
    if(!/^[a-f0-9]{24}$/.test(s.session)||!known(row)||!natural(row.reviews)||!row.reviews||
       row.requests<2||s.outcome==="pass"&&(!row.accepted||row.requests!==2||row.reviews!==1||row.retries!==0)||
       s.outcome!=="pass"&&s.outcome!=="rework")break
    if(sessions.has(s.session)){
      if(s.outcome!=="pass")break
      continue
    }
    sessions.add(s.session)
    history.push(row)
    if(history.length===5)break
  }
  return history
}
function moreEfficient(base:Sample[],other:Sample[]){
  return (["tokens","uncached"] as const).every(k=>{
    const a=base.map(r=>r[k]!),b=other.map(r=>r[k]!)
    const meets=(x:number,y:number)=>Number.isSafeInteger(x)&&Number.isSafeInteger(y)&&5n*BigInt(y)<=4n*BigInt(x)
    return meets(sum(a),sum(b))&&meets(percentile(a,.5)!,percentile(b,.5)!)
  })
}
// Do not buy a first-pass improvement at higher observed token cost
// per accepted turn. If nothing passed, require no increase in total.
function withinCost(base:Sample[],other:Sample[]){
  const passes=base.filter(r=>r.accepted).length||base.length
  return (["tokens","uncached"] as const).every(k=>{
    const a=sum(base.map(r=>r[k]!)),b=sum(other.map(r=>r[k]!))
    return natural(a)&&natural(b)&&BigInt(b)*BigInt(passes)<=BigInt(a)*BigInt(other.length)
  })
}
export function reviewedRoute(t:Task,p:Policy,pool:Candidate[],rows:Sample[]){
  const scope=reviewScope(t,p)
  if(!scope||rows.length<10)return
  const {first,plan,concept}=stages(pool,t,p)
  if(!first||concept)return
  const a=first.candidate
  const judgeFor=(worker:Candidate)=>critics(pool,t,p,[],worker,0,resources(t,p).requests-1).reviewer
  const judge=judgeFor(a)
  if(!judge||!comparableJudge(t,p,a,judge))return
  const reviewer=fingerprint(judge,p)
  const history=recent(rows,scope,fingerprint(a,p),reviewer)
  if(history.length!==5)return
  const passed=history.filter(r=>r.reviewed?.outcome==="pass").length
  const quality=passed<=3&&history[0].reviewed?.outcome==="rework"
  if(!quality&&passed!==5)return
  for(const option of plan.ranked){
    const b=option.candidate
    // Two comparable cohorts may justify changing effort within the same
    // model. Do not explore on a user's job or relax a creative Max boundary.
    const level=!t.creative&&!t.diagnostic&&!t.independent&&!t.local&&!quality&&
      a.ref.id===b.ref.id&&a.alias===b.alias&&a.modelID===b.modelID&&
      a.ref.variant==="high"&&b.ref.variant==="medium"
    if(b.ref.providerID!==a.ref.providerID||b.alias===judge.alias||b.local!==a.local||
      b.subscription!==a.subscription||option.preference!==first.preference||
      (!level&&(b.alias===a.alias||b.ref.variant!==a.ref.variant||option.fit>first.fit+0.5))||
      b.output<a.output||b.maxInput<a.maxInput||b.context<a.context||
      (a.price!==b.price&&(a.price===undefined||b.price===undefined||b.price>a.price)))continue
    const evidence=recent(rows,scope,fingerprint(b,p),reviewer)
    if(evidence.length!==5||!evidence.every(r=>r.reviewed?.outcome==="pass")||
      evidence.some(r=>history.some(x=>x.reviewed?.session===r.reviewed?.session)))continue
    if(!(quality?withinCost(history,evidence):moreEfficient(history,evidence)))continue
    if(!quality&&p.specialistRouting){
      // Avoid trading a modest token gain for a large latency regression.
      const median=(set:Sample[])=>percentile(set.map(r=>r.ms),.5)!
      if([...history,...evidence].some(r=>!natural(r.ms))||
        median(evidence)>Math.max(median(history)*1.25,median(history)+1500))continue
    }
    const critic=judgeFor(b)
    if(!critic||refKey(critic.ref)!==refKey(judge.ref))continue
    return {from:first.key,to:option.key,reason:level?"reviewed-effort":quality?"review-rework":"review-token-tie",
      originalFirstPass:passed,alternativeFirstPass:5,observationsPerRoute:5,independentReview:true}
  }
}
// Repeat vetoes on distinct jobs justify one step up in reasoning on the
// *same* model. This also works on cold projects with no alternate-model
// observations. A failed trial, complaint or policy change withdraws it.
export function vetoRoute(t:Task,p:Policy,pool:Candidate[],rows:Sample[]){
  const scope=reviewScope(t,p)
  if(!scope||t.creative||t.diagnostic||rows.length<3)return
  const {first,plan}=stages(pool,t,p)
  if(!first)return
  const a=first.candidate
  const steps=["low","medium","high","xhigh","max"]
  const start=steps.indexOf(a.ref.variant??"")
  const next=p.specialistRouting&&start>=0?
    steps.slice(start+1).find(level=>plan.ranked.some(x=>x.key===refKey({...a.ref,variant:level}))):
    a.ref.variant==="medium"?"high":a.ref.variant==="high"?"xhigh":undefined
  if(!next)return
  const option=plan.ranked.find(({candidate:b,preference})=>b.ref.id===a.ref.id&&b.alias===a.alias&&
    b.ref.providerID===a.ref.providerID&&b.ref.variant===next&&b.modelID===a.modelID&&preference===first.preference&&
    b.price===a.price&&b.local===a.local&&b.subscription===a.subscription&&b.maxInput>=a.maxInput&&b.output>=a.output)
  if(!option)return
  const judgeFor=(w:Candidate)=>critics(pool,t,p,[],w,0,resources(t,p).requests-1).reviewer
  const judge=judgeFor(a),b=option.candidate,other=judgeFor(b)
  if(!judge||!other||!comparableJudge(t,p,a,judge)||refKey(other.ref)!==refKey(judge.ref))return
  const j=fingerprint(judge,p),source=fingerprint(a,p),target=fingerprint(b,p)
  const history=recent(rows,scope,source,j).slice(0,3)
  if(history.length<3||history[0].reviewed?.outcome!=="rework"||
    history.filter(s=>s.reviewed?.outcome==="rework").length<2)return
  // Up to three upgraded turns, then a fresh baseline. Any adverse result
  // prevents another promotion on the same evidence.
  const window=rows.slice(-200)
  const trial=window.slice(window.lastIndexOf(history[0])+1)
    .filter(r=>r?.reviewed?.scope===scope&&r.reviewed.author===target)
  if(trial.length>=3||trial.some(r=>!known(r)||!r.accepted||r.reviewed?.judge!==j||
     r.reviewed.outcome!=="pass"||r.requests!==2||r.reviews!==1||r.retries!==0))return
  return {from:first.key,to:option.key,reason:"repeated-veto",observations:3,independentReview:true}
}

// Include rejected work and review overhead in the numerator. Hide ratios
// for incomplete meters, unsafe totals and groups with no accepted outcome.
export function efficiency(rows:Sample[]){
  const history=rows.slice(-200)
  function group(items:Sample[]){
    const accepted=items.filter(r=>r.accepted===true).length
    const incomplete=items.filter(r=>!known(r)).length
    const perAccepted=(key:"tokens"|"uncached")=>{
      if(!accepted||incomplete)return null
      const total=sum(items.map(r=>r[key]!))
      return Number.isSafeInteger(total)?Math.round(total/accepted*100)/100:null
    }
    const duration=items.map(r=>r.ms).filter(natural)
    const total=(key:"requests"|"reviews"|"retries")=>{
      const values=items.map(r=>r[key])
      return values.every(natural)&&natural(sum(values))?sum(values):null
    }
    const net=sum(items.map(r=>r.uncached??0))
    const reviewNet=!incomplete&&items.every(r=>natural(r.reviewNet)&&r.reviewNet<=r.uncached!)?
      sum(items.map(r=>r.reviewNet!)):null
    const reviewPercent=natural(net)&&net>0&&natural(reviewNet)?Math.round(1000*reviewNet/net)/10:null
    return {reviewPercent,reviewNet:natural(reviewNet)?reviewNet:null,turns:items.length,accepted,notAccepted:items.length-accepted,requests:total("requests"),
      reviews:total("reviews"),retries:total("retries"),incomplete,
      reviewedFirstPass:items.filter(r=>r.reviewed?.outcome==="pass").length,
      proLocal:items.filter(r=>r.depth?.event==="pro").length,
      optionalLocal:items.filter(r=>r.depth?.event==="local").length,
      boundedLocal:items.filter(r=>(r.boundedLocal==="events"||r.boundedLocal==="deck")&&r.accepted&&r.reviews===0).length,
      stockLocal:items.filter(r=>r.stockLocal===true&&r.accepted&&r.kind==="spreadsheet"&&r.reviews===0).length,
      depthResets:items.filter(r=>r.depth?.event==="reset"||r.depth?.revoked).length,
      reviewRework:items.filter(r=>r.reviewed?.outcome==="rework").length,
      adapted:items.filter(r=>r.adapted).length,allPerAccepted:perAccepted("tokens"),
      uncachedPerAccepted:perAccepted("uncached"),p50ms:percentile(duration,.5),p95ms:percentile(duration,.95)}
  }
  const byKind=Object.fromEntries(["text","math","creative","research","code","extract","vision","spreadsheet","recovery"]
    .flatMap(kind=>{const cases=history.filter(r=>r.kind===kind);return cases.length?[[kind,group(cases)]]:[]}))
  return {total:group(history),byKind,qualityMeasured:false,quotaMeasured:false,savingsPct:null}
}

// Task receipts are private to the current session. They are never added to
// the anonymous research samples, the model prompt or the host's billed usage.
type Share={model:string;max:boolean;worker:boolean;review:boolean;tokens:number;cache:number}
export type TokenBill={complete:boolean;rows:Share[]}
const validCount=(n:number)=>Number.isSafeInteger(n)&&n>=0
const validModel=(s:string)=>typeof s==="string"&&s.length<=240&&/^[^\s/#]+\/(?:[^#\s]+|ChatGPT Images)$/u.test(s)
export function tokenBill(attempts:readonly Attempt[],prior?:TokenBill):TokenBill{
  const rows=new Map<string,Share>()
  let complete=!prior||prior.complete===true
  function add(row:Share){
    if(!row||!validModel(row.model)||!validCount(row.tokens)||!validCount(row.cache)||
       ![row.max,row.worker,row.review].every(v=>typeof v==="boolean")){complete=false;return}
    const prev=rows.get(row.model)
    if(!prev){rows.set(row.model,{...row});return}
    prev.tokens+=row.tokens;prev.cache+=row.cache
    prev.max||=row.max;prev.worker||=row.worker;prev.review||=row.review
  }
  if(prior){
    if(!Array.isArray(prior.rows))complete=false
    else for(const row of prior.rows)add(row)
  }
  // An attempt already covers every charged step, including continuations.
  for(const a of attempts){
    if(!a.requests)continue
    if(a.stage==="latent"&&a.actual===latentRoute&&a.requested===latentRoute)continue
    if(!a.tokens)complete=false
    const t=a.tokens??a.partialTokens
    if(!a.actual||a.actual!==a.requested||!t||
       ![t.input,t.output,t.reasoning,t.cache?.read,t.cache?.write].every(validCount)){
      complete=false;continue
    }
    const tokens=t.input+t.output+t.reasoning,cache=t.cache.read+t.cache.write
    if(!tokens&&!cache){complete=false;continue}
    const [model,variant]=a.actual.split("#")
    add({model,max:variant==="max",worker:a.role==="worker",review:a.role==="review",tokens,cache})
  }
  const list=[...rows.values()]
  if(!validCount(list.reduce((n,r)=>n+r.tokens+r.cache,0)))return {complete:false,rows:[]}
  return {complete,rows:list}
}

// Legacy receipts contain totals, not a split. The split is recoverable only
// when all calls in the receipt were confirmed on the same model.
export function receiptBill(row:any):TokenBill{
  if(row?.tokenBill)return tokenBill([],row.tokenBill)
  const missing={complete:false,rows:[]}
  const hit=typeof row?.usage==="string"&&/^ · (.+) · токены: вход (\d+), выход (\d+), рассуждение (\d+), кэш чтение\/запись (\d+)\/(\d+)$/u.exec(row.usage)
  if(!hit)return missing
  const refs=hit[1].split(", ").map(piece=>/^(.+) ×[1-9]\d*$/u.exec(piece)?.[1]??"")
  const model=refs[0].split("#")[0]
  if(!validModel(model)||refs.some(ref=>ref.split("#")[0]!==model||ref.includes("(запрошена)")))return missing
  const [input,output,reasoning,read,write]=hit.slice(2).map(Number)
  const route=refs.find(ref=>ref.endsWith("#max"))??refs[0]
  return tokenBill([{requests:1,role:row.retryOf&&row.checkpoint?.stage==="review"?"review":"worker",
    actual:route,requested:route,tokens:{input,output,reasoning,cache:{read,write}}}])
}
const digits=(n:number)=>String(n).replace(/\B(?=(\d{3})+(?!\d))/g,"\u202f")
export function tokenLine(bill:TokenBill,details=false){
  const {rows,complete}=bill
  const total=rows.reduce((n,r)=>n+r.tokens,0),cache=rows.reduce((n,r)=>n+r.cache,0)
  if(!complete&&(!details||!rows.length))return "расход неполный"+(total?" · учтено "+digits(total)+" ток. без кэша":"")
  if(!rows.length)return "0 ток."
  // Largest remainders keep rounded tenths at exactly 100.0%.
  const units=rows.map(r=>total?Math.floor(r.tokens/total*1000):0)
  const order=rows.map((r,i)=>({i,rest:total?r.tokens/total*1000-units[i]:0})).sort((a,b)=>b.rest-a.rest)
  if(total)for(const {i} of order.slice(0,1000-units.reduce((a,b)=>a+b,0)))units[i]++
  const short=(s:string)=>s.slice(s.indexOf("/")+1)
  const names=rows.map(r=>short(r.model))
  const parts=rows.map((r,i)=>{
    const label=names.indexOf(names[i])===names.lastIndexOf(names[i])?names[i]:r.model
    const pct=String(units[i]/10).replace(".",",")+"%"
    return (r.review&&!r.worker?"проверка ":"")+label+(r.max?" Max":"")+" "+digits(r.tokens)+
      (rows.length===1?" ток.":"")+(total?" ("+pct+")":"")
  })
  return [!complete&&"расход неполный · доли известных токенов",rows.length>1&&digits(total)+" ток. без кэша",...parts,cache&&"кэш +"+digits(cache),
    details&&cache&&"вместе с кэшем "+digits(total+cache)].filter(Boolean).join(" · ")
}

// This signal can only suspend shortcuts. It cannot grant permissions,
// choose a different provider or turn a format pass into a quality vote.
type QualityRecord={key:string;session:string;turn:string;event:"clean"|"veto"|"correction"|"local"}
export function qualityKey(t:Task,p:Policy,worker:Candidate){
  if(p.research===false||p.adaptiveRouting===false||!wantsReview(t)||t.stopped||t.risk||t.privatePhotos||
    t.historyOnly||t.statusOnly||t.solo||t.choice||t.avoid||t.createExact||t.expected!==undefined)return
  return hash([VERSION,qualityPlan(t).domains,t.kind,complexity(t),meritDomain(t),t.creative?.domain,
    t.tools,t.independent,t.strict,t.modalities,t.delivery?.files.map(x=>x.format),fingerprint(worker,p)]).slice(0,24)
}
export function qualityRecord(key:string,session:string,turn:string,attempts:Attempt[],steps:Step[],accepted:boolean,veto:boolean,local=false):QualityRecord|undefined{
  if(!session||!turn||!attempts.length||attempts.some(a=>a.actual!==a.requested||a.retries||!a.requests))return
  const identity={key,session:hash([VERSION,session]).slice(0,24),turn:hash([VERSION,session,turn]).slice(0,24)}
  // Retain a correction target, never count a local check as a clean vote.
  if(local&&accepted&&!attempts.some(a=>a.role==="review"))return {...identity,event:"local"}
  const review=attempts.find(a=>a.role==="review"&&a.stage==="review")
  const author=attempts.find(a=>a.role==="worker"&&a.stage==="execution")
  if(!review||!author||review.actual!.split("#")[0]===author.actual!.split("#")[0])return
  const first=steps.find(x=>x.result.startsWith("review"))
  if(!first||first.ref!==review.actual)return
  const event=veto&&first.result==="review-veto"?"veto":accepted&&first.result==="review"&&steps.at(-1)===first?"clean":undefined
  if(event)return {...identity,event}
}
export function qualityStrict(key:string,rows:Sample[]){
  const seen=new Set<string>()
  let vetoes=0
  for(const row of rows.slice(-200).reverse()){
    const q=row?.quality
    if(!q||q.key!==key||!["veto","correction","clean"].includes(q.event)||!(/^[a-f0-9]{24}$/u.test(q.session))||seen.has(q.session))continue
    seen.add(q.session)
    if(q.event==="correction"&&seen.size<=2)return true
    if(q.event==="veto"||q.event==="correction")vetoes++
    if(seen.size===3)break
  }
  return vetoes>=2
}

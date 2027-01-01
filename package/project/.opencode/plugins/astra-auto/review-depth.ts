// The gate can remove only an *optional* second call on a standalone,
// low-consequence request. A model's own answer never trains the gate.
import {createHash} from "node:crypto"
import {VERSION,critics,meritDomain,refKey,requirements,resources,type Candidate,type Policy,type Task} from "./core.ts"
import {fingerprint,reviewScope,type Sample,type Attempt} from "./research.ts"

type Family="name"|"definition"|"algorithm"|"design"
type Mode="standard"|"local"|"audit"|"strict"
export type DepthRecord={key:string;session:string;turn:string;event:"pass"|"local"|"pro"|"reset";reviewTokens:number;revoked?:true}
export type DepthPlan={key:string;family:Family;mode:Mode;author:string;judge:string;standard:string;passes:number}
const id=(fields:unknown[])=>createHash("sha256").update(JSON.stringify([VERSION,...fields])).digest("hex").slice(0,24)
const validID=(s:string)=>typeof s==="string"&&/^[0-9a-f]{24}$/.test(s)
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0
const target=/^(?:придумай|предложи|подбери) (?:одно )?название (?:для )?(?:кофейни|кафе|пекарни|кондитерской|отеля|гостиницы|книжного магазина|галереи|фотостудии|мастерской|студии (?:керамики|дизайна|фотографии)|цветочного магазина)(?: (?:у (?:моря|реки|озера|парка)|в (?:горах|лесу|городе)|на (?:берегу|набережной)))?[.!]?$/iu
const topic=/^(?:что делает|что такое|(?:объясни|поясни)(?: одним предложением| кратко)?,? (?:что делает|что такое)) (?:array(?:\.prototype)?\.(?:map|filter|reduce|some|every|find|includes|slice)|map|filter|reduce|декоратор|генератор|замыкание|итератор|кортеж|список|массив|словарь|класс|интерфейс|промис|promise|стрелочная функция|рекурсия)(?: в (?:python|javascript|typescript|js))?[?.]?$/iu
function familyOf(t:Task):Family|undefined{
  if(t.strict||t.diagnostic||t.delivery||t.complex&&!t.independent||t.bytes>4096||
     requirements([{role:"user",text:t.last}]).length)return
  const domain=meritDomain(t)
  if(t.independent)return domain==="algorithm"||domain==="design"?domain:undefined
  if(t.creative?.domain==="ideas"&&target.test(t.last))return "name"
  if(t.kind==="code"&&!t.creative&&topic.test(t.last))return "definition"
}
export function localShape(f:Family,answer:string,question:string){
  const s=answer.trim()
  const normalize=(v:string)=>v.toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\d]+/gu," ").trim()
  if(!s||/[\r\n\p{Cf}]/u.test(s)||normalize(question).includes(normalize(s))||
     /(?:ошибк|невозможн|не (?:могу|стану|буду|смог|знаю|уверен|получилось|вижу|найден|удалось|в курсе)|отказываюсь|затрудняюсь|уточни|нет доступа|пожалуйста|пришли|помочь|вопрос|задани|ответ|необходимо|нужно|error|sorry|cannot|failed)/iu.test(s))return false
  if(f==="name")return !/(?:названи|вариант|предлагаю|придумай|предложи|подбери|придумал|конечно|попробуй)/iu.test(s)&&
    /^(?:«[\p{L}][\p{L} ’'&-]{1,60}»|[\p{L}][\p{L} ’'&-]{1,60})$/u.test(s)&&s.split(/\s+/u).length<=6
  if(f!=="definition"||s.length<30||s.length>380||!/[а-я]{3}/iu.test(s)||/[?{};<>]|:\/\/|\x60{3}/u.test(s))return false
  const term=question.toLowerCase().split(/что (?:делает|такое) /u)[1]?.split(/ в |[?.]$/u)[0].split(".").at(-1)
  if(!term||!normalize(s).split(" ").includes(term.split(" ")[0]))return false
  // A static method on Array is not the prototype method. Ambiguous JS
  // notation, including copied shorthand from a question, needs a reviewer.
  if(/\bArray\.(?:map|filter|reduce|some|every|find|includes|slice)\s*\(/u.test(s))return false
  return !/одним предложением/iu.test(question)||!/[.!?]\s+\p{L}/u.test(s)
}

// Count distinct sessions since the last failure, for this version, project
// (host storage prefix), policy, budget, author, judge and task family only.
export function depthPlan(t:Task,p:Policy,pool:Candidate[],worker:Candidate,rows:Sample[]):DepthPlan|undefined{
  const scope=reviewScope(t,p)
  if(!scope)return
  const family=familyOf(t)
  if(!family)return
  const choose=(high=false)=>critics(pool,t,p,[],worker,0,resources(t,p).requests-1,high).reviewer
  const judge=choose()
  if(!judge||worker.ref.providerID!==judge.ref.providerID||worker.alias===judge.alias)return
  const optional=family==="name"||family==="definition"
  const strict=optional?judge:choose(true)
  if(!strict||strict.ref.id!==judge.ref.id||strict.ref.providerID!==judge.ref.providerID)return
  const key=id([scope,family,fingerprint(worker,p),fingerprint(judge,p),fingerprint(strict,p)])
  const sessions=new Set<string>()
  let bypass=0,reviewed=false,reset=false,reviewCost=0,total=0
  for(const row of rows.slice(-200).reverse()){
    const d=row?.depth
    if(!d||d.key!==key)continue
    if(d.revoked||!validID(d.session)||!validID(d.turn)||!count(row.uncached)||!row.uncached||
       !count(row.tokens)||row.tokens<row.uncached||!row.accepted||row.retries!==0){reset=true;break}
    if(d.event===(optional?"local":"pro")&&row.requests===1&&row.reviews===0&&d.reviewTokens===0){
      if(!reviewed)bypass++
      continue
    }
    if(d.event!=="pass"||row.requests!==2||row.reviews!==1||!count(d.reviewTokens)||
       !d.reviewTokens||d.reviewTokens>=row.uncached){reset=true;break}
    reviewed=true
    if(sessions.has(d.session))continue
    sessions.add(d.session)
    reviewCost+=d.reviewTokens;total+=row.uncached
    if(sessions.size===3)break
  }
  let mode:Mode="standard"
  if(reset)mode="strict"
  else if(!optional&&bypass>=2)mode="audit"
  else if(optional&&sessions.size===3&&Number.isSafeInteger(total)&&reviewCost>=total/4)
    mode=bypass>=2?"audit":"local"
  return {key,family,mode,author:refKey(worker.ref),standard:refKey(judge.ref),
    judge:refKey(mode==="strict"?strict.ref:judge.ref),passes:sessions.size}
}
export const describeDepth=(x:DepthPlan)=>({family:x.family,mode:x.mode,passes:x.passes})
function cost(a:Attempt){
  const t=a?.tokens
  if(!t||a.actual!==a.requested||a.requests!==1||a.retries||
     ![t.input,t.output,t.reasoning,t.cache?.read,t.cache?.write].every(count))return 0
  const n=t.input+t.output+t.reasoning
  return count(n)?n:0
}
export function canUseLocal(x:DepthPlan,t:Task,answer:string,attempts:Attempt[]){
  return x.mode==="local"&&!t.independent&&!t.tools&&!t.risk&&!t.modalities.length&&familyOf(t)===x.family&&
    attempts.length===1&&attempts[0].role==="worker"&&attempts[0].stage==="execution"&&
    attempts[0].actual===x.author&&cost(attempts[0])>0&&localShape(x.family,answer,t.last)
}
export function depthRecord(plan:DepthPlan,session:string,turn:string,attempts:Attempt[],trace:{ref:string;result:string}[],
                            accepted:boolean,local:boolean,pro=false):DepthRecord{
  const [a,b]=attempts
  const row:DepthRecord={key:plan.key,session:id([session]),turn:id([session,turn]),event:"reset",reviewTokens:0}
  if(!session||!turn||!accepted||!cost(a)||a.role!=="worker"||a.stage!=="execution"||a.actual!==plan.author||
     trace[0]?.ref!==a.actual||trace[0].result!=="format-pass")return row
  if(pro&&local&&attempts.length===1&&trace.length===1&&plan.mode==="standard"&&
     (plan.family==="design"||plan.family==="algorithm"))return {...row,event:"pro"}
  if(local&&attempts.length===1&&trace.length===1&&plan.mode==="local")return {...row,event:"local"}
  if(local||attempts.length!==2||trace.length!==2||b.role!=="review"||b.stage!=="review"||
     !cost(b)||b.actual!==plan.judge||trace[1]?.ref!==b.actual||trace[1].result!=="review")return row
  return {...row,event:"pass",reviewTokens:cost(b)}
}
// A user correction can only revoke evidence. Never persist its text.
export function correctionKey(session:string,turn:string,text:string){
  const q=text.trim().toLowerCase().replace(/ё/g,"е")
  if(!session||!turn||q.length>360)return
  if(!/^(?:(?:нет|это|ты|мне|ответ|все|опять|снова|но|тут|здесь|пожалуйста)[, ]+)*(?:неверн\p{L}*|неправильн\p{L}*|ошиб(?:ка|ся|лась|аешься)|не (?:то|так|работает|подходит|нравится)|переделай|исправь|чини|wrong|incorrect|fix (?:it|this)|try again)(?!\p{L})/iu.test(q))return
  return id([session,turn])
}
// Date the revocation at the correction, not at the original answer. A
// later run of approvals must not hide a complaint from an older chat.
export function revokeRecords(rows:Sample[],turn:string){
  const original=rows.findLast(r=>r?.depth?.turn===turn||r?.reviewed?.turn===turn||r?.quality?.turn===turn||r?.skill?.turn===turn)
  if(!original)return
  const latest=original.depth&&rows.findLast(r=>r?.depth?.key===original.depth!.key)
  const quality=original.quality&&rows.findLast(r=>r?.quality?.key===original.quality!.key)
  const skill=original.skill&&rows.findLast(r=>r?.skill?.scope===original.skill!.scope)
  const route=original.reviewed
  const peer=route?.scope&&rows.findLast(r=>r?.reviewed?.scope===route.scope&&r.reviewed.author===route.author)
  return rows.map(r=>r!==original&&r!==latest&&r!==peer&&r!==quality&&r!==skill?r:{...r,
    ...(r===skill?{skill:{...r.skill!,event:"stop" as const}}:{}),
    ...(r===quality?{quality:{...r.quality!,event:"correction" as const}}:{}),
    depth:r===latest?{...r.depth!,revoked:true as const}:r.depth,
    ...((r===original||r===peer)&&r.reviewed?{reviewed:{...r.reviewed,outcome:"withdraw" as const}}:{})})
}

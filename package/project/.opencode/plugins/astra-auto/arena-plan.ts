// Explicit, self-contained comparison. No network, model calls or history here.
import {analyse,canReview,chatRecall,refKey,resumeRequest,reviewTask,select,selectAuthor,upstream,
  type Candidate,type Policy,type Task} from "./core.ts"
import {arenaBrief,arenaJudge} from "./arena.ts"

export type ArenaInput={text:string;preview:boolean;pro:boolean}
export function arenaCommand(raw:string):ArenaInput|undefined{
  const cmd=/^(?:astral?(?: harness)?|астрал?)\s*:\s*(?:арена|arena)(?=$|[\s:])[\s:]*([\s\S]*)$/iu.exec(raw.trim())
  if(!cmd)return
  let text=cmd[1],preview=false,pro=false
  // Recognise preview on either side of Pro. Never spend the larger budget
  // for ordinary Russian prose beginning with "про".
  for(let i=0;i<2;i++){
    const flag=/^(план|plan|preview|pro)(?=$|[\s:])[\s:]*/iu.exec(text)
    if(!flag)break
    if(/^pro$/iu.test(flag[1]))pro=true
    else preview=true
    text=text.slice(flag[0].length)
  }
  return {text:text.trim(),preview,pro}
}
// A proposal or revision is bounded before it can enter any subsequent prompt.
// Budget the fully escaped text so preview and actual judge admission agree.
export const arenaBytes=6144
const bytes=(s:string)=>Buffer.byteLength(s)
export const arenaErrors:Record<string,string>={
  ARENA_TASK:"Нужен самостоятельный текстовый бриф до 8 КиБ без вложений, инструментов, внешних действий и строгого формата. Для обычной задачи убери команду Arena.",
  ARENA_BUDGET:"Лимит запросов или параллельных задач недостаточен. Для Arena нужны два одновременных исполнителя и до 3 запросов, для Pro до 7.",
  ARENA_ROUTES:"Нужны исполнитель и независимый судья на одном разрешённом подключении. Проверь «Astral: модели».",
  ARENA_RESULT:"Один из этапов не дал полноценного ответа. Победитель не выбран.",
  ARENA_JUDGE:"Оценка не прошла проверку формата или цитат. Победитель не выбран.",
  ARENA_TIE:"Нет однозначного победителя по заданным критериям. Уточни бриф.",
}
export type ArenaPlan={task:Task;review:Task;candidates:[Candidate,Candidate];judge:Candidate;maxRequests:3|7}
type Block={code:string}
export function planArena(input:ArenaInput,p:Policy,pool:readonly Candidate[],attached=false):ArenaPlan|Block{
  const {text,pro}=input,maxRequests=pro?7:3
  if(attached||text.length<12||bytes(text)>8192||/^(?:[-/]|(?:astra|astral|астра|астрал)\s*:)/iu.test(text)||
    /(?:^|\s)(?:запиши|загрузи|сохрани|опубликуй|отправь|удали|открой|запусти|измени|обнови|реализуй|создай файл|напиши в файл|write to|upload|save|delete|deploy|publish|send|run|execute|install|edit)(?=$|\s)/iu.test(text)||
    resumeRequest(text)||chatRecall(text))return {code:"ARENA_TASK"}
  const source=analyse([{text}])
  if(source.tools||source.risk||source.solo||source.stopped||source.createExact||source.choice?.required||
    source.modalities.length||source.strict||source.expected!==undefined||source.historyOnly||source.statusOnly||
    !["creative","text","code"].includes(source.kind))return {code:"ARENA_TASK"}
  if(p.maxRequests<maxRequests||(p.maxParallel??3)<2)return {code:"ARENA_BUDGET"}
  const task:Task={...source,tools:false,noShell:true,noWrite:true,noNetwork:true,textOnly:true,independent:false,
    bytes:Math.max(bytes(arenaBrief(text,0)),bytes(arenaBrief(text,1)))+(pro?2*arenaBytes+1024:0)}
  const review:Task={...reviewTask(task,0,!!source.creative),bytes:bytes(arenaJudge(text,"",""))+2*arenaBytes+256}
  const leads=selectAuthor(pool,task,p).ranked
  const workers=select(pool,task,p).ranked
  const judges=select(pool,review,p).ranked
  const compatible=(a:Candidate,b:Candidate)=>a.ref.providerID===b.ref.providerID&&a.local===b.local&&
    a.subscription===b.subscription&&a.ref.id!==b.ref.id&&upstream(a.alias)!==upstream(b.alias)
  // Prefer the best available author. With only two independent models, two
  // separate contexts on the author can compete, but the judge must be distinct.
  for(const {candidate:first} of leads){
    const peers=judges.filter(({candidate:c})=>compatible(first,c)&&canReview(first,c,task,p))
    if(!peers.length)continue
    // Reserve the highest ranked independent judge before assigning the
    // other author. The tie breaker must not be the last model left over.
    for(const {candidate:judge} of peers){
      const second=workers.find(({candidate:c})=>compatible(first,c)&&compatible(c,judge)&&canReview(c,judge,task,p))?.candidate
      if(second)return {task,review,candidates:[first,second],judge,maxRequests}
    }
    return {task,review,candidates:[first,first],judge:peers[0].candidate,maxRequests}
  }
  return {code:"ARENA_ROUTES"}
}
export function arenaPreview(input:ArenaInput,result:ArenaPlan|Block){
  const summary={mode:"arena",pro:input.pro,requests:0,maxRequests:input.pro?7:3,tools:false,history:false}
  if("code" in result)return {...summary,blocked:true,code:result.code,hint:arenaErrors[result.code]}
  const candidates=result.candidates.map(c=>refKey(c.ref))
  return {...summary,blocked:false,candidates,sameAuthor:candidates[0]===candidates[1],judge:refKey(result.judge.ref)}
}

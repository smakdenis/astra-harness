import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import {
  providers, names, object, parseVercel, parseMimo, parseOpenAI, parseOpenAIHeaders,
  retryUntil, providerOfRole, isBudgetedDeveloper, emptyUsage, emptyTaskUsage, addUsage, higherMimoBudget,
  workerBudget, overBudget, denyDelegation, alternatives, report, leaderGuidance, forecast,
  type ProviderID, type Snapshot, type TaskUsage,
} from "./policy"

const api=Rpc.define({
  id:"team-quota",
  methods:{
    availability:{
      input:{type:"object",properties:{provider:{type:"string"}},required:["provider"],additionalProperties:false},
      output:{type:"object",properties:{status:{type:"string"},tight:{type:"boolean"}},required:["status"],additionalProperties:false},
    },
    status:{
      input:{type:"object",properties:{},additionalProperties:false},
      output:{type:"object",properties:{report:{type:"string"},providers:{type:"string"}},required:["report","providers"],additionalProperties:false},
    },
  },
  events:{},
})

const TTL=90000
const UNKNOWN_TTL=180000
const MAX_READ=14000
const MAX_READ_TOTAL=42000

function unknown(id:ProviderID,reason:string,status:Snapshot["status"]="unknown"):Snapshot {
  return {id,status,source:"нет актуального измерения",reason,checkedAt:Date.now()}
}
function isTracked(id:string):id is ProviderID {
  return (providers as readonly string[]).includes(id)
}

// Fixed first-party URLs, read-only requests, no redirects and no response bodies in logs.
async function getJSON(url:string,headers:Record<string,string>) {
  const response=await fetch(url,{
    method:"GET",headers:{...headers,accept:"application/json"},redirect:"error",
    signal:AbortSignal.timeout(6000),
  })
  if(!response.ok) {
    await response.body?.cancel().catch(()=>{})
    return {code:response.status,body:undefined}
  }
  const reader=response.body?.getReader()
  if(!reader) return {code:response.status,body:undefined}
  let size=0, text=""
  const decoder=new TextDecoder()
  try {
    for(;;) {
      const part=await reader.read()
      if(part.done) break
      size+=part.value.byteLength
      if(size>65536) {
        await reader.cancel().catch(()=>{})
        return {code:response.status,body:undefined}
      }
      text+=decoder.decode(part.value,{stream:true})
    }
    text+=decoder.decode()
    return {code:response.status,body:JSON.parse(text) as unknown}
  } finally {try {reader.releaseLock()}catch{}}
}

type Cache={key:string;snapshot:Snapshot;due:number}
type Turn={id:string;text:string;starts:Record<ProviderID,number>;usage:TaskUsage}
export default Plugin.define({
  id:"team-quota",
  async setup(ctx) {
    const cache=new Map<ProviderID,Cache>()
    const inflight=new Map<ProviderID,{key:string,promise:Promise<Snapshot>}>()
    const activeKeys=new Map<ProviderID,string>()
    const cooldowns=new Map<ProviderID,number>()
    let openAIHeaders:{key:string,snapshot:Snapshot}|undefined
    const sessionKeys=new Map<string,{id:ProviderID,key:string}>()
    const turns=new Map<string,Turn>()
    const reads=new Map<string,number>()
    function boundedSet<K,V>(map:Map<K,V>,key:K,value:V,max=256) {
      map.delete(key)
      map.set(key,value)
      if(map.size>max) map.delete(map.keys().next().value!)
    }
    function resetConnection(id:ProviderID,key:string) {
      if(activeKeys.get(id)===key) return
      activeKeys.set(id,key)
      cache.delete(id)
      cooldowns.delete(id)
      if(id==="openai")openAIHeaders=undefined
    }

    async function readQuota(id:ProviderID,connection: Awaited<ReturnType<typeof ctx.integration.connection.active>>):Promise<Snapshot> {
      try {
        if(id==="openai") {
          // Token-sharing authorizes api.openai.com calls, not the private Codex usage endpoint.
          const p:any=await ctx.provider.get({providerID:id})
          const base=p?.data?.settings?.baseURL ?? p?.settings?.baseURL
          let legacy=false
          try {const u=new URL(base);legacy=u.protocol==="https:"&&u.hostname==="chatgpt.com"&&u.pathname.startsWith("/backend-api/")}catch{}
          if(!legacy) return unknown(id,"Sign in with ChatGPT/API: процент подписки не раскрыт")
          const credential=connection?await ctx.integration.connection.resolve(connection):undefined
          if(credential?.type!=="oauth" || !["chatgpt-browser","chatgpt-headless"].includes(credential.methodID) || typeof credential.access!=="string")
            return unknown(id,"нет совместимого активного legacy-подключения")
          const headers:Record<string,string>={authorization:"Bearer "+credential.access}
          const account=credential.metadata?.accountID
          if(typeof account==="string"&&account.length<200&&/^[a-zA-Z0-9_-]+$/u.test(account))headers["ChatGPT-Account-ID"]=account
          const r=await getJSON("https://chatgpt.com/backend-api/wham/usage",headers)
          return r.code===200?parseOpenAI(r.body)??unknown(id,"нет распознанных окон"):unknown(id,"HTTP "+r.code+" от usage")
        }
        const credential=connection?await ctx.integration.connection.resolve(connection):undefined
        if(credential?.type!=="key" || typeof credential.key!=="string" || !credential.key)
          return unknown(id,"активный API-ключ недоступен")
        if(id==="xiaomi-token-plan-sgp" && !credential.key.startsWith("tp-"))
          return unknown(id,"требуется ключ Xiaomi Token Plan")
        const url=id==="vercel"?"https://ai-gateway.vercel.sh/v1/credits":"https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan"
        const r=await getJSON(url,{authorization:"Bearer "+credential.key})
        if(id==="vercel"&&[401,403].includes(r.code))return unknown(id,"Vercel отклонил API-ключ: HTTP "+r.code,"disconnected")
        if(r.code!==200)return unknown(id,"HTTP "+r.code+" от usage")
        const parsed=id==="vercel"?parseVercel(r.body):parseMimo(r.body)
        return parsed??unknown(id,"не распознан формат остатка")
      } catch {
        return unknown(id,"проверка API временно недоступна")
      }
    }

    function decorate(id:ProviderID,snapshot:Snapshot,key:string):Snapshot {
      const now=Date.now()
      const obs=openAIHeaders
      if(id==="openai"&&obs?.key===key&&obs.snapshot.checkedAt+UNKNOWN_TTL>now&&
          !obs.snapshot.windows?.some(w=>w.resetAt!=null&&w.resetAt<=now)&&
          (snapshot.status!=="reported"||obs.snapshot.checkedAt>snapshot.checkedAt))snapshot=obs.snapshot
      const cooldownUntil=cooldowns.get(id)
      return cooldownUntil&&cooldownUntil>now?{...snapshot,cooldownUntil}:snapshot
    }
    async function get(id:ProviderID):Promise<Snapshot> {
      let connection: Awaited<ReturnType<typeof ctx.integration.connection.active>>
      try {connection=await ctx.integration.connection.active(id)}catch{return unknown(id,"не удалось проверить подключение")}
      if(!connection) {
        resetConnection(id,"")
        return unknown(id,"нет активного подключения","disconnected")
      }
      const key=connection.type==="credential"?"credential/"+connection.id:"env/"+connection.name
      resetConnection(id,key)
      const now=Date.now()
      const previous=cache.get(id)
      const expired=previous?.snapshot.status==="reported"&&(previous.snapshot.resetAt!=null&&previous.snapshot.resetAt<=now ||
        previous.snapshot.windows?.some(w=>w.resetAt!=null&&w.resetAt<=now))
      if(previous?.key===key&&previous.due>now&&!expired)return decorate(id,previous.snapshot,key)
      const pending=inflight.get(id)
      if(pending?.key===key)return decorate(id,await pending.promise,key)
      const promise=readQuota(id,connection).then(async snapshot=>{
        if(activeKeys.get(id)!==key)return unknown(id,"подключение изменилось")
        if(snapshot.status==="reported" && snapshot.resetAt && snapshot.remaining!=null){
          snapshot=forecast(snapshot)
          try{
            const slot="pace/v1/"+id
            const base:any=await ctx.storage.get(slot)
            const fingerprint=(await import("node:crypto")).createHash("sha256").update(key).digest("hex")
            if(!base || base.account!==fingerprint || base.reset!==snapshot.resetAt || base.left<snapshot.remaining! || base.total!==snapshot.total){
              await ctx.storage.set(slot,{account:fingerprint,reset:snapshot.resetAt!,at:snapshot.checkedAt,left:snapshot.remaining!,...(snapshot.total!=null?{total:snapshot.total}:{})})
            }else snapshot=forecast(snapshot,base)
          }catch{}
        }
        const last=cache.get(id)
        // Keep a previous measured value visibly stale if a later GET failed.
        if(snapshot.status==="unknown" && last?.key===key && last.snapshot.percent!=null) {
          snapshot={...last.snapshot,status:"stale",reason:snapshot.reason}
        }
        cache.set(id,{key,snapshot,due:Date.now()+(snapshot.status==="reported"?TTL:UNKNOWN_TTL)})
        return snapshot
      })
      inflight.set(id,{key,promise})
      try{return decorate(id,await promise,key)}
      finally{if(inflight.get(id)?.promise===promise)inflight.delete(id)}
    }
    const all=()=>Promise.all(providers.map(get))

    // Only IDs, roles and recorded token counts are used for budgeting.
    // Prompt text is inspected transiently to honor an explicit request to use a model.
    async function getTurn(sessionID:any):Promise<Turn> {
      const messages=await ctx.session.context({sessionID}).catch(()=>[])
      const start=messages.findLastIndex(m=>m.type==="user")
      const user=messages[start]
      const id=user?.id??"current"
      const text=user?.type==="user"&&typeof user.text==="string"?user.text:""
      const children=new Map<string,string>()
      const usage=emptyTaskUsage()
      for(const m of messages.slice(start+1)) {
        if(m.type!=="assistant")continue
        const provider=m.model?.providerID
        if(provider && isTracked(provider))usage[provider]=addUsage(usage[provider],m.tokens)
        for(const p of m.content??[]) {
          if(p.type!=="tool" || p.name!=="subagent" || p.state?.status!=="completed")continue
          const role=p.state.input?.agent
          const child=p.state.metadata?.sessionID
          if(typeof role==="string"&&providerOfRole(role)&&typeof child==="string")children.set(child,role)
        }
      }
      // Session metadata contains accumulated child usage. Read in small batches.
      const childIDs=[...children.keys()]
      const observedStarts:Record<ProviderID,number>={openai:0,"xiaomi-token-plan-sgp":0,vercel:0}
      for(let offset=0;offset<childIDs.length;offset+=8) {
        const sessions=await Promise.all(childIDs.slice(offset,offset+8).map(child=>ctx.session.get({sessionID:child as any}).catch(()=>undefined)))
        for(const c of sessions) {
          if(!c||c.parentID!==sessionID || !c.model?.providerID || !isTracked(c.model.providerID))continue
          const provider=c.model.providerID
          usage[provider]=addUsage(usage[provider],c.tokens)
          observedStarts[provider]++
        }
      }
      const current=turns.get(sessionID)
      const turn=current?.id===id?current:{id,text,starts:{openai:0,"xiaomi-token-plan-sgp":0,vercel:0},usage:emptyTaskUsage()}
      turn.text=text
      for(const provider of providers)turn.starts[provider]=Math.max(turn.starts[provider],observedStarts[provider])
      for(const provider of providers)turn.usage[provider]={
        uncached:Math.max(turn.usage[provider].uncached,usage[provider].uncached),
        total:Math.max(turn.usage[provider].total,usage[provider].total),
      }
      boundedSet(turns,sessionID,turn)
      return turn
    }
    function rememberSession(sessionID:string,id:ProviderID) {
      const key=activeKeys.get(id)
      if(key)boundedSet(sessionKeys,sessionID,{id,key})
    }
    function matching(sessionID:string,id:ProviderID) {
      const selected=sessionKeys.get(sessionID)
      return selected?.id===id&&selected.key===activeKeys.get(id)?selected.key:undefined
    }

    // Per-message records are idempotent on repeated idle notifications.
    const meterPrefix="usage/v1/"+encodeURIComponent(ctx.location.directory)+"/"
    await ctx.session.hook("experimental.idle",async ({sessionID})=>{
      try{
        const history=await ctx.session.context({sessionID})
        const start=history.findLastIndex(m=>m.type==="user")
        if(start<0)return
        for(const m of history.slice(start+1)){
          if(m.type!=="assistant" || !m.agent?.startsWith("team-") || m.model?.providerID!=="openai" || !m.tokens || !m.time?.completed || !m.id)continue
          const t=m.tokens
          const row={model:m.model.id,at:m.time.completed,input:t.input,output:t.output,reasoning:t.reasoning,cache:t.cache.read+t.cache.write}
          await ctx.storage.set(meterPrefix+(9999999999999-row.at)+"/"+m.id,row)
        }
      }catch{console.warn("team-quota: usage recording failed")}
    })
    async function usageReport(){
      try{
        const now=Date.now()
        const models=new Map<string,number[]>()
        let after:string|undefined
        do{
          const page=await ctx.storage.scan({prefix:meterPrefix,after,limit:100})
          for(const e of page.entries){
            const r:any=e.value
            if(now-r.at>86400000){await ctx.storage.remove(e.key);continue}
            const a=models.get(r.model)??[0,0,0,0,0,0]
            const u=r.input+r.output+r.reasoning
            a[0]+=r.input;a[1]+=r.output;a[2]+=r.reasoning;a[3]+=u;a[4]+=r.cache
            if(now-r.at<=18000000)a[5]+=u
            models.set(r.model,a)
          }
          after=page.next
        }while(after)
        if(!models.size)return "\n\nOpenAI в этом проекте: за 24 часа пока нет записей с начала учёта."
        const totals=[0,0,0,0,0,0]
        const lines=[...models].map(([model,a])=>{
          a.forEach((v,i)=>totals[i]+=v)
          return "| "+model+" | "+a.join(" | ")+" |"
        })
        return "\n\nOpenAI / ChatGPT · токены команды в этом проекте за последние 24 ч с начала учёта. Это локальные счётчики завершённых вызовов, не процент подписки.\n\n| Модель | Вход | Выход | Рассуждение | Без кэша | Кэш | За 5 ч без кэша |\n|---|---:|---:|---:|---:|---:|---:|\n"+lines.join("\n")+"\n| Всего | "+totals.join(" | ")+" |"
      }catch{return "\n\nЛокальные счётчики OpenAI недоступны."}
    }
    function availability(provider:ProviderID,snapshot:Snapshot){
      if(snapshot.status==="disconnected")return "disconnected"
      if(snapshot.cooldownUntil&&snapshot.cooldownUntil>Date.now())return "cooldown"
      if(snapshot.status==="reported"&&snapshot.percent!=null&&snapshot.percent<=12)return "reserve"
      if(provider==="vercel"&&(snapshot.passActive!==true||snapshot.status!=="reported"||!(snapshot.remaining!>0)))return "unconfirmed"
      if(provider==="xiaomi-token-plan-sgp"&&snapshot.status!=="reported")return "unconfirmed"
      return "ready"
    }
    await ctx.rpc.register(api,{
      async availability(input){
        const provider=object(input)?.provider
        if(provider!=="vercel"&&provider!=="xiaomi-token-plan-sgp"&&provider!=="openai")return {status:"unknown"}
        const snapshot=await get(provider)
        const status=availability(provider,snapshot)
        if(status!=="ready")return {status}
        if(provider==="openai"&&snapshot.status!=="reported")return {status:"unknown"}
        return {status,...(snapshot.percent!=null&&snapshot.percent<=25?{tight:true}:{})}
      },
      async status() {
        const rows=await all()
        return {report:report(rows)+await usageReport(),providers:JSON.stringify(rows)}
      },
    })

    await ctx.session.hook("model.request",async event=>{
      if(!["astra-worker","astra-benchmark"].includes(event.agent)||!isTracked(event.model.providerID))return
      const provider=event.model.providerID
      const snapshot=await get(provider)
      rememberSession(event.sessionID,provider)
      if(availability(provider,snapshot)!=="ready")
        throw Error("TEAM_QUOTA: Astra Auto reserve, subscription or availability not confirmed.")
    })
    await ctx.session.hook("context",async event=>{
      if(!event.agent.startsWith("team-"))return
      if(event.agent==="team-lead") {
        const [rows,turn]=await Promise.all([all(),getTurn(event.sessionID)])
        if(isTracked(event.model.providerID))rememberSession(event.sessionID,event.model.providerID)
        if(/^\s*(?:лимиты команды|лимит команды|team quota)[.!?]?\s*$/iu.test(turn.text)) {
          for(const name of Object.keys(event.tools))delete event.tools[name]
          event.system.push({type:"text",text:"Верни дословно все таблицы из локальной проверки ниже. Не додумывай остатки, не вызывай инструменты.\n"+report(rows)+await usageReport()})
          return
        }
        if(!event.system.some(p=>p.type==="text" && p.text.startsWith("Lite: решай самостоятельно")))
          event.system.push({type:"text",text:leaderGuidance(rows,turn.usage,turn.starts)})
        return
      }
      const provider=event.model.providerID
      if(!isTracked(provider))return
      const snapshot=await get(provider)
      rememberSession(event.sessionID,provider)
      if(!isBudgetedDeveloper(event.agent)||providerOfRole(event.agent)!==provider)return
      const session=await ctx.session.get({sessionID:event.sessionID}).catch(()=>undefined)
      const previous=session?.parentID?turns.get(session.parentID):undefined
      const budget=workerBudget(snapshot,provider==="xiaomi-token-plan-sgp"&&!!previous&&higherMimoBudget(previous.text))
      const observed=addUsage(emptyUsage(),session?.tokens)
      const history=await ctx.session.context({sessionID:event.sessionID}).catch(()=>[])
      const journal=history.reduce((sum,m)=>m.type==="assistant"?addUsage(sum,m.tokens):sum,emptyUsage())
      const usage={uncached:Math.max(observed.uncached,journal.uncached),total:Math.max(observed.total,journal.total)}
      if(overBudget(usage,budget)) {
        for(const name of Object.keys(event.tools))delete event.tools[name]
        event.system.push({type:"text",text:"TEAM_QUOTA: локальный бюджет этого поручения достигнут. Заверши ход компактно. Сообщи изменённые файлы, сделанные проверки, фактическое состояние и оставшиеся действия. Руководитель продолжит работу. Не обещай невыполненных проверок."})
      } else {
        event.system.push({type:"text",text:"Локальный ориентир поручения "+names[provider as ProviderID]+": "+budget.uncached+" токенов без кэша или "+budget.total+" с кэшем. Читай только нужные фрагменты, избегай повторов и полного вывода сеток/логов. При недостатке исходных данных или приближении к бюджету оставь проверяемый результат и точное продолжение руководителю."})
        if((reads.get(event.sessionID)??0)>=MAX_READ_TOTAL-240) {
          delete event.tools.read
          delete event.tools.glob
          event.system.push({type:"text",text:"TEAM_QUOTA: исчерпан объём чтения исполнителя. Используй уже полученные данные для безопасных правок и разрешённых проверок. Если фактов мало, сообщи руководителю, что нужно дочитать. Не обходи ограничение через shell и не выдумывай исходники."})
        }
      }
    })

    await ctx.tool.hook("execute.before",async event=>{
      if(event.tool==="subagent"&&event.agent==="team-lead") {
        const role=object(event.input)?.agent
        if(typeof role!=="string")return
        const id=providerOfRole(role)
        if(!id)return
        const [snapshot,turn]=await Promise.all([get(id),getTurn(event.sessionID)])
        if(turn.usage.openai.uncached>=20000 && role!=="team-review" && role!=="team-critical" &&
          !/^\s*(?:команда|team|full)\s*:|поручи(?:те)?\s|делегируй|привлеки|запусти команду|независимая проверка|независимое ревью|параллельно|субагент|use subagents/iu.test(turn.text))
          throw new ToolError({message:"TEAM_QUOTA: бюджет OpenAI на ход достигнут. Не запускай новых исполнителей. Заверши проверки; независимое ревью доступно."})
        const reason=denyDelegation(role,snapshot,turn.text,turn.starts[id],turn.usage[id])
        if(reason)throw new ToolError({message:"TEAM_QUOTA: "+role+" не запущен, "+reason+". "+alternatives(role)+" Не повторяй тот же вызов."})
        turn.starts[id]++
        return
      }
      if(event.tool==="read"&&isBudgetedDeveloper(event.agent)&&sessionKeys.get(event.sessionID)?.id===providerOfRole(event.agent)) {
        const input=object(event.input)
        if(input&&(input.limit==null || input.limit>280))input.limit=280
      }
    })
    await ctx.tool.hook("execute.after",event=>{
      if(event.tool!=="read"||event.status!=="completed"||!isBudgetedDeveloper(event.agent)||sessionKeys.get(event.sessionID)?.id!==providerOfRole(event.agent))return
      const result=event.result
      if(!Array.isArray(result.content)||result.content.length!==1)return
      const part=result.content[0]
      if(part.type!=="text"||typeof part.text!=="string")return
      const used=reads.get(event.sessionID)??0
      const limit=Math.min(MAX_READ,MAX_READ_TOTAL-used)
      let text=part.text
      if(text.length>limit) {
        const head=text.slice(0,Math.max(0,limit-240))
        const end=head.lastIndexOf("\n")
        const lines=end>0?head.slice(0,end):""
        text=lines+"\n[TEAM_QUOTA: выдача чтения неполная. Показано "+lines.length+" из "+part.text.length+" символов. Используй точечный фрагмент или передай оставшуюся часть Astra.]"
      }
      boundedSet(reads,event.sessionID,used+text.length)
      if(text!==part.text)event.result={...result,output:undefined,content:[{type:"text",text}],metadata:{...result.metadata,truncated:true}}
    })

    await ctx.session.hook("http.response",event=>{
      const id=event.model.providerID
      if(!isTracked(id))return
      const key=matching(event.sessionID,id)
      if(!key)return
      const response=event.response
      if(id==="openai") {
        const quota=parseOpenAIHeaders(response.headers)
        if(quota)openAIHeaders={key,snapshot:quota}
      }
      if(response.status===429 || response.status===402 || id==="vercel" && [401,403].includes(response.status)) {
        const snapshot=cache.get(id)?.snapshot
        let until=retryUntil(response.headers.get("retry-after"))
        if(id==="vercel") {
          cache.delete(id)
          if(!response.headers.get("retry-after")) {
            const reset=response.status===403?snapshot?.resetAt:response.status===429?snapshot?.windows?.[0]?.resetAt:undefined
            // Recheck authentication/provider errors shortly; keep a known quota
            // window in cooldown until its reset if the API confirmed exhaustion.
            if(reset && reset>Date.now() && snapshot?.percent===0)until=reset
          }
        }
        cooldowns.set(id,until)
      }
    })
    await ctx.session.hook("experimental.ws.receive",event=>{
      if(event.model.providerID!=="openai"||event.frame.length>16384||!event.frame.includes("codex.rate_limits"))return
      const key=matching(event.sessionID,"openai")
      if(!key)return
      try {
        const body=JSON.parse(event.frame)
        if(body.type!=="codex.rate_limits")return
        const data=parseOpenAI(body)
        if(data)openAIHeaders={key,snapshot:data}
      }catch{}
    },{providerID:"openai"})
    await ctx.session.hook("retry",event=>{
      const id=event.model.providerID
      if(!isTracked(id)||!matching(event.sessionID,id))return
      const error:any=event.error
      const status=error?.statusCode??error?.data?.statusCode??error?.status
      if(status!==429&&status!==402&&!(id==="vercel"&&[401,403].includes(status)))return
      const until=cooldowns.get(id)??Date.now()+60000
      if(until<=Date.now())cooldowns.set(id,Date.now()+60000)
      else cooldowns.set(id,until)
      if(event.agent!=="team-lead"&&event.agent.startsWith("team-"))event.decision={retry:false}
    })
  }
})

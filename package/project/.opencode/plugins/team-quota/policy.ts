export const providers = ["openai", "xiaomi-token-plan-sgp", "vercel"] as const
export type ProviderID = typeof providers[number]
export const names: Record<ProviderID,string> = {
  openai: "OpenAI",
  "xiaomi-token-plan-sgp": "MiMo Flash + Pro",
  vercel: "Vercel Token Pass",
}
export type Window = {percent: number; resetAt?: number; minutes?: number}
export type Snapshot = {
  id: ProviderID
  status: "reported" | "unknown" | "disconnected" | "stale"
  source: string
  checkedAt: number
  reason?: string
  percent?: number
  total?: number
  remaining?: number
  used?: number
  reserved?: number
  unit?: "tokens" | "credits" | "usd"
  passActive?: boolean
  monthlyPercent?: number
  dailyBudget?: number
  dailyRate?: number
  projectedLeft?: number
  resetAt?: number
  windows?: Window[]
  cooldownUntil?: number
}
export type Usage = {uncached:number; total:number}
export const emptyUsage = (): Usage => ({uncached:0,total:0})
export type TaskUsage = Record<ProviderID,Usage>
export const emptyTaskUsage = ():TaskUsage => ({openai:emptyUsage(),"xiaomi-token-plan-sgp":emptyUsage(),vercel:emptyUsage()})
export const LOW = 30
export const RESERVE = 12

export function object(value: unknown): Record<string,any> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string,any> : undefined
}
function nonnegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}
function utc(value: unknown): number | undefined {
  if(typeof value !== "string" || value.length > 40) return undefined
  const text = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u.test(value) ? value.replace(" ","T")+"Z" : value
  if(!/^\d{4}-\d\d-\d\dT/u.test(text)) return undefined
  const time = Date.parse(text)
  return Number.isFinite(time) ? time : undefined
}
function epoch(value: unknown): number | undefined {
  const n=nonnegative(value)
  if(n==null || n===0) return undefined
  return n>1e12?n:n*1000
}
function amount(id: ProviderID, limit:unknown, remaining:unknown, used:unknown, unit:"tokens"|"credits", now:number):Snapshot|undefined {
  const total=nonnegative(limit), left=nonnegative(remaining), spent=nonnegative(used)
  if(total==null || total<=0 || left==null || left>total) return undefined
  return {id,status:"reported",source:"API провайдера",checkedAt:now,percent:100*left/total,total,remaining:left,used:spent,unit}
}

function decimal(value:unknown):number|undefined {
  if(typeof value==="string" && /^\d+(?:\.\d+)?$/u.test(value.trim()))return nonnegative(Number(value))
  return nonnegative(value)
}
export function parseVercel(value:unknown,now=Date.now()):Snapshot|undefined {
  const body=object(value)
  if(!body) return undefined
  const result:Snapshot={id:"vercel",status:"reported",source:"Vercel /v1/credits",checkedAt:now,unit:"usd"}
  if(body.token_pass===null)return {...result,passActive:false,percent:0,remaining:0,reason:"нет активного Token Pass"}
  const pass=object(body.token_pass)
  if(!pass)return undefined
  result.passActive=true
  result.remaining=decimal(pass.remaining)
  result.resetAt=utc(pass.resets_at)
  const window=object(pass.window)
  const limit=decimal(window?.limit), used=decimal(window?.used)
  const reset=utc(window?.resets_at)
  if(limit!=null && limit>0) {
    // The documented five-hour limit is 20% of the monthly grant.
    const total=limit*5
    if(result.remaining!=null && result.remaining<=total+0.00001) {
      result.total=total
      result.monthlyPercent=Math.min(100,result.remaining/total*100)
    }
    if(used!=null && (reset==null || reset>now)) {
      result.windows=[{minutes:300,percent:Math.max(0,100*(limit-used)/limit),resetAt:reset}]
    }
  }
  const available=[result.monthlyPercent,...(result.windows??[]).map(w=>w.percent)].filter((n):n is number=>n!=null)
  if(result.remaining===0)result.percent=0
  else if(available.length)result.percent=Math.min(...available)
  if(result.remaining==null && result.percent!==0) {
    result.status="unknown"
    result.reason="API не сообщил остаток месяца"
  }
  return result
}
export function parseMimo(value:unknown,now=Date.now()):Snapshot|undefined {
  const body=object(value), quota=object(body?.quota)
  if(!quota) return undefined
  const result=amount("xiaomi-token-plan-sgp",quota.total_credits,quota.remaining_credits,quota.used_credits,"credits",now)
  if(result) result.resetAt=utc(object(body?.period)?.end_at)
  return result
}
function planWindow(value:unknown,now:number):Window|undefined {
  const w=object(value)
  if(!w) return undefined
  const consumed=nonnegative(w.used_percent)
  if(consumed==null || consumed>100) return undefined
  const seconds=nonnegative(w.limit_window_seconds)
  const duration=seconds==null?nonnegative(w.window_minutes):seconds/60
  const resetAt=epoch(w.reset_at ?? w.resets_at) ?? (nonnegative(w.reset_after_seconds)!=null && w.reset_after_seconds>0 ? now+w.reset_after_seconds*1000 : undefined)
  if(resetAt!=null && resetAt<=now) return undefined
  return {percent:100-consumed,resetAt,minutes:duration}
}
function fromWindows(windows:Window[],now:number,source:string,exhausted=false):Snapshot|undefined {
  if(!windows.length && !exhausted) return undefined
  return {id:"openai",status:"reported",source,checkedAt:now,percent:exhausted?0:Math.min(...windows.map(w=>w.percent)),windows}
}
export function parseOpenAI(value:unknown,now=Date.now()):Snapshot|undefined {
  const body=object(value)
  const rate=object(body?.rate_limit ?? body?.rate_limits)
  if(!rate) return undefined
  const windows=[rate.primary_window ?? rate.primary ?? rate.five_hour,rate.secondary_window ?? rate.secondary ?? rate.weekly]
    .map(w=>planWindow(w,now)).filter((w):w is Window=>!!w)
  return fromWindows(windows,now,"ChatGPT legacy usage",rate.limit_reached===true || rate.allowed===false)
}
function headerNumber(headers:Headers,key:string) {
  const value=headers.get(key)
  if(value==null || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return undefined
  return Number(value)
}
export function parseOpenAIHeaders(headers:Headers,now=Date.now()):Snapshot|undefined {
  const windows=["primary","secondary"].map(key=>planWindow({
    used_percent:headerNumber(headers,"x-codex-"+key+"-used-percent"),
    window_minutes:headerNumber(headers,"x-codex-"+key+"-window-minutes"),
    reset_at:headerNumber(headers,"x-codex-"+key+"-reset-at"),
  },now)).filter((w):w is Window=>!!w)
  return fromWindows(windows,now,"заголовки OpenAI")
}
export function retryUntil(value:string|null,now=Date.now()):number {
  const seconds=value && /^\d+(?:\.\d+)?$/u.test(value.trim())?Number(value):undefined
  const requested=seconds!=null?now+seconds*1000:value?Date.parse(value):NaN
  return Number.isFinite(requested)?Math.max(now+15000,Math.min(now+86400000,requested)):now+60000
}

export function providerOfRole(role:string):ProviderID|undefined {
  if(["team-dev","team-dev-pro","team-extract","team-pro"].includes(role)) return "xiaomi-token-plan-sgp"
  if(["team-bulk","team-vercel-flash","team-vercel-dev","team-vercel-pro"].includes(role)) return "vercel"
  if(["team-scout","team-analysis","team-summary","team-review","team-sol","team-sol-deep","team-critical","team-vision","team-lead"].includes(role)) return "openai"
  return undefined
}
export const isMimoDeveloper = (role:string) => role==="team-dev" || role==="team-dev-pro"
export const isBudgetedDeveloper = (role:string) => isMimoDeveloper(role) || role==="team-vercel-dev"
export function addUsage(a:Usage,t: any):Usage {
  const uncached=(nonnegative(t?.input)??0)+(nonnegative(t?.output)??0)+(nonnegative(t?.reasoning)??0)
  return {uncached:a.uncached+uncached,total:a.total+uncached+(nonnegative(t?.cache?.read)??0)+(nonnegative(t?.cache?.write)??0)}
}
export function freshPercent(s:Snapshot|undefined):number|undefined {
  return s?.status==="reported"?s.percent:undefined
}
export function isLow(s:Snapshot|undefined):boolean {
  const percent=freshPercent(s)
  return percent!=null && percent<=LOW
}
export function explicitlyRequested(text:string,role:string):boolean {
  const lower=text.toLowerCase()
  if(!/(?:используй|вызови|подключи|назначь|поручи|разрешаю|выбери|запусти|use|delegate|run)/iu.test(lower)) return false
  const sentences=lower.split(/[.!?\n;]/u)
  const positive=sentences.filter(s=>!/(?:не\s+(?:используй|вызови|подключи|назначь|поручи|выбери|запусти)|запрещаю|без\s+(?:mimo|мимо|deepseek|vercel|версел))/iu.test(s))
  const roleMatch=new RegExp("(?:используй|вызови|подключи|назначь|поручи|выбери|запусти|use|delegate|run)\\s+(?:именно\\s+|роль\\s+|модель\\s+|исполнителя\\s+|the\\s+)*"+role+"(?![a-z-])","iu")
  if(positive.some(s=>roleMatch.test(s))) return true
  const id=providerOfRole(role)
  if(id==="xiaomi-token-plan-sgp") return positive.some(s=>
    /(?:используй|вызови|подключи|назначь|выбери|запусти)\s+(?:именно\s+)?(?:mimo|мимо)\s*(?:flash|фл[еэ]ш)/iu.test(s) && ["team-dev","team-extract"].includes(role) ||
    /(?:используй|вызови|подключи|назначь|выбери|запусти)\s+(?:именно\s+)?(?:mimo|мимо)\s*(?:pro|про)/iu.test(s) && ["team-dev-pro","team-pro"].includes(role) ||
    /разрешаю\s+(?:повышенный\s+расход\s+)?(?:mimo|мимо|xiaomi)/iu.test(s))
  if(id==="vercel") return positive.some(s=>
    /(?:используй|вызови|подключи|назначь|выбери|запусти|разрешаю)\s+(?:именно\s+)?(?:vercel|версел)/iu.test(s) ||
    role==="team-bulk" && /(?:используй|вызови|подключи|назначь|выбери|запусти|разрешаю)\s+(?:именно\s+)?(?:deepseek|дипсик)/iu.test(s))
  return false
}
export function higherMimoBudget(text:string):boolean {
  return /разрешаю\s+повышенный\s+расход\s+(?:mimo|мимо|xiaomi)/iu.test(text)
}
export function alternatives(role:string):string {
  if(isMimoDeveloper(role)) return "При доступном Token Pass возьми team-vercel-dev. Иначе Astra выполнит правку сама, для контроля team-review."
  if(role==="team-vercel-dev") return "При доступном MiMo возьми team-dev или team-dev-pro, иначе Astra выполнит правку."
  if(role==="team-extract") return "При доступном Vercel возьми team-vercel-flash, иначе team-analysis по тексту."
  if(role==="team-vercel-flash") return "Используй доступный team-extract или team-analysis."
  if(role==="team-pro") return "При доступном Vercel возьми team-vercel-pro, иначе team-sol или team-sol-deep по тексту."
  if(role==="team-vercel-pro") return "Используй доступный team-pro, team-sol или team-sol-deep по сложности."
  if(role==="team-bulk") return "Используй точечный поиск team-scout или разрешённый локальный фильтр."
  if(role==="team-scout" || role==="team-analysis") return "При наличии MiMo передай уже извлечённый текст team-extract или team-pro. Локальный поиск выполни сама."
  if(role==="team-summary") return "Сделай компактную сводку сама или используй доступный team-extract."
  return "Проверь доступные роли и перенеси только совместимую часть. Для критической проверки сохрани необходимый уровень качества."
}
export function workerBudget(s:Snapshot|undefined,expanded=false) {
  const percent=freshPercent(s)
  const careful=percent==null || percent<=LOW
  const scale=expanded?2:1
  return {uncached:(careful?16000:30000)*scale,total:(careful?80000:150000)*scale}
}
export function overBudget(usage:Usage,budget:Usage) {
  return usage.uncached>=budget.uncached || usage.total>=budget.total
}

export function denyDelegation(role:string,s:Snapshot|undefined,text:string,starts:number,usage:Usage,now=Date.now()):string|undefined {
  const id=providerOfRole(role)
  if(!id) return undefined
  const percent=freshPercent(s)
  const direct=explicitlyRequested(text,role)
  const expanded=higherMimoBudget(text)
  if(id!=="vercel" && s?.status==="disconnected")return "нет активного подключения"
  if(id==="vercel" && (s?.status==="disconnected" || s?.passActive===false))return "нет активного подключения или Token Pass"
  if(s?.cooldownUntil && s.cooldownUntil>now) return "провайдер временно ограничил вызовы"
  if(percent!=null && percent<=0 || id==="vercel" && s?.remaining===0) return "доступный лимит исчерпан"
  if((id==="xiaomi-token-plan-sgp" || id==="vercel") && percent!=null && percent<=RESERVE && !direct) return "осталось не более "+RESERVE+"% общего лимита, сохранён резерв"
  if(id==="vercel") {
    const careful=percent==null || percent<=LOW
    const confirmedAmount=s?.status==="reported" && s.passActive===true && (s.remaining??0)>0
    // Before the first five-hour window the API may report only the monthly
    // dollar amount. A bounded GLM task may start the window.
    if(careful && (role==="team-vercel-pro" || role==="team-vercel-dev" && (percent!=null || !confirmedAmount)) && !direct)
      return "остаток Token Pass низкий или не подтверждён"
    const budget=careful?{uncached:20000,total:100000}:{uncached:50000,total:250000}
    if(starts>=(careful?2:4) || overBudget(usage,budget))return "достигнут локальный бюджет Vercel на текущую задачу"
    return undefined
  }
  if(id!=="xiaomi-token-plan-sgp") return undefined
  if(percent!=null && percent<=LOW && role==="team-dev-pro" && !direct) return "низкий общий остаток MiMo, длительную сложную правку должен взять руководитель"
  const careful=percent==null || percent<=LOW
  const maximum=expanded?4:careful?2:3
  const taskBudget=expanded?{uncached:100000,total:500000}:careful?{uncached:30000,total:150000}:{uncached:50000,total:250000}
  if(starts>=maximum || overBudget(usage,taskBudget)) return "достигнут локальный бюджет MiMo на текущую задачу"
  return undefined
}

const nfmt=(n:number)=>n.toLocaleString("ru-RU",{maximumFractionDigits:0})
export function forecast(s:Snapshot,base?:{at:number,left:number}) {
  if(s.status!=="reported" || !s.resetAt || s.resetAt<=s.checkedAt || s.remaining==null)return s
  const days=(s.resetAt-s.checkedAt)/86400000
  const dailyBudget=s.remaining/days
  if(!base || s.checkedAt-base.at<86400000 || base.left<s.remaining)return {...s,dailyBudget}
  const dailyRate=(base.left-s.remaining)*86400000/(s.checkedAt-base.at)
  return {...s,dailyBudget,dailyRate,projectedLeft:Math.max(0,s.remaining-days*dailyRate)}
}
export function report(rows:Snapshot[],now=Date.now()):string {
  const lines=rows.map(s=>{
    const value=s.percent==null?"—":s.percent.toFixed(1)+"%"
    const usd=(v:number)=>"$"+v.toFixed(3).replace(/0+$/u,"").replace(/\.$/u,"")
    const amounts=s.unit==="usd" && s.remaining!=null?" (месяц "+usd(s.remaining)+(s.total!=null?" / "+usd(s.total):"")+
      (s.monthlyPercent!=null?", "+s.monthlyPercent.toFixed(1)+"%":"")+")":
      s.remaining!=null&&s.total!=null?" ("+nfmt(s.remaining)+" / "+nfmt(s.total)+(s.unit==="credits"?" кредитов":" токенов")+")":""
    const format=(v:number)=>s.unit==="usd"?usd(v):nfmt(v)
    const reserved=(s.reserved!=null?" Резерв по API "+nfmt(s.reserved)+".":"")+
      (s.dailyBudget!=null?" До сброса в среднем "+format(s.dailyBudget)+"/сутки. "+
        (s.dailyRate!=null?"Темп "+format(s.dailyRate)+"/сутки, прогноз остатка "+format(s.projectedLeft!)+".":"Недостаточно истории для прогноза."):"")
    const reset=s.resetAt? " Сброс "+new Date(s.resetAt).toISOString().slice(0,16).replace("T"," ")+" UTC.":""
    const windows=s.windows?.map(w=>(w.minutes?Math.round(w.minutes/60*10)/10+" ч ":"окно ")+w.percent.toFixed(1)+"%"+(w.resetAt?" до "+new Date(w.resetAt).toISOString().slice(0,16).replace("T"," ")+" UTC":"")).join(", ")
    const state=s.cooldownUntil&&s.cooldownUntil>now?"Ограничение до "+new Date(s.cooldownUntil).toISOString().slice(11,16)+" UTC.":s.passActive===false?"Нет Token Pass":s.status==="reported"?(s.percent===0?"Исчерпан":s.percent!=null&&s.percent<=RESERVE?"Резерв":isLow(s)?"Низкий остаток":"Доступно"):s.status==="stale"?"Устаревший снимок":s.reason??"Нет данных"
    return "| "+names[s.id]+" | "+value+amounts+" | "+state+" | "+s.source+reserved+reset+(windows?" "+windows:"")+" |"
  })
  return "### Лимиты команды\n\n| Пул моделей | Остаток | Состояние | Источник |\n|---|---:|---|---|\n"+lines.join("\n")+
    "\n\nПроверено "+new Date(now).toISOString().slice(0,16).replace("T"," ")+" UTC. Vercel сообщает остаток общего Token Pass в долларах его внутреннего лимита, процент учитывает самое ограничивающее окно. Обычные платные кредиты Vercel не учитываются. Процент OpenAI неизвестен без данных провайдера. Локальные бюджеты токенов применяются отдельно."
}
type Starts = Partial<Record<ProviderID,number>>
export function poolRoute(rows:Snapshot[],used:TaskUsage,starts:Starts={},now=Date.now()) {
  const open=rows.find(s=>s.id==="openai")
  const pass=rows.find(s=>s.id==="vercel")
  const mimo=rows.find(s=>s.id==="xiaomi-token-plan-sgp")
  const ready=(role:string,s:Snapshot|undefined)=>!!s &&
    !denyDelegation(role,s,"",starts[s.id]??0,used[s.id],now)
  const openReady=ready("team-analysis",open)
  const openLeft=freshPercent(open)
  const passLeft=freshPercent(pass)
  const passReady=pass?.passActive===true && passLeft!=null && passLeft>LOW && ready("team-vercel-pro",pass)
  const backup=ready("team-pro",mimo)
  const openTight=!openReady || isLow(open) || used.openai.uncached>=80000 || used.openai.total>=400000
  const passBusy=used.vercel.uncached>=30000 || used.vercel.total>=150000 ||
    (pass?.dailyRate!=null && pass.dailyBudget!=null && pass.dailyRate>pass.dailyBudget*1.1)
  const reset=pass?.windows?.[0]?.resetAt
  const nearReset=reset!=null && reset>now && reset-now<3600000
  // ChatGPT may report no percentage. In that case use measured pass headroom.
  const favorPass=passReady && (openTight || (!passBusy && (nearReset ||
    (openLeft==null ? passLeft>=50 : passLeft+15>=openLeft))))
  const audit=favorPass?"team-vercel-pro":openReady&&!openTight?"team-analysis":
    backup?"team-pro":openReady?"team-analysis":undefined
  return {audit,passReady,openReady,openTight,backup,favorPass}
}
export function leaderGuidance(rows:Snapshot[],used:TaskUsage,starts:Starts={}):string {
  const route=poolRoute(rows,used,starts)
  const compact=rows.map(s=>{
    const unavailable=s.status==="disconnected" || s.passActive===false || (s.cooldownUntil??0)>Date.now()
    const pct=freshPercent(s)
    const state=unavailable?"недоступен":pct==null?"остаток неизвестен":pct.toFixed(1)+"%"
    const usage=used[s.id]
    return names[s.id]+" "+state+" ("+usage.uncached+"/"+usage.total+")"
  })
  const hints=["Лимиты и расход без/с кэшем: "+compact.join(", ")+".",
    "Основные пулы OpenAI и Vercel. Приоритет явным назначениям, проверенному качеству и ограничениям данных. Делегируй готовые части ответа, без дублей. Сверяй результаты."]
  if(route.openReady) hints.push("Sol — сложные расчёты, Astra — приёмка и 3D."+(route.openTight?" Береги OpenAI.":""))
  else hints.push("Не запускай подчинённых OpenAI. Перепроверь расчёт доступным способом.")
  if(route.favorPass) hints.push("Предпочти Vercel: GLM Flash — поля, DeepSeek — длинный текст, GLM 5.3 — код, Kimi — аудит.")
  else if(route.passReady) hints.push("Предпочти OpenAI. При достаточном бюджете Vercel поручай код team-vercel-dev, большие документы team-bulk, поля team-vercel-flash.")
  else hints.push("Автоматические поручения перенеси из Vercel в доступный пул.")
  hints.push(route.backup?"MiMo — резерв при сбое, нехватке лимита или преимуществе по качеству.":"MiMo сейчас не планируй.")
  if(route.audit) hints.push("При закупке назначь на аудит условий "+route.audit+". Kimi передавай только нужные факты текстом.")
  hints.push("После TEAM_QUOTA смени пул. При ожидании только «Жду».")
  return hints.join("\n")
}

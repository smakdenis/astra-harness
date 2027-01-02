import { Plugin } from "@opencode/plugin"
type UserLike={type:"user";text:string;files?:readonly unknown[]}
function userTurns(messages:readonly {type:string}[]):UserLike[]{
  return messages.filter(m=>m.type==="user"&&"text" in m&&typeof m.text==="string") as UserLike[]
}

// Apply only to an explicit text-only turn. Read the actual user message
// so background results cannot change the tool set during delegation.
function textOnly(text: string) {
  if (/^\s*только текст\s*:/iu.test(text)) return true
  // Match a whole instruction, not a quoted example or unrelated negation.
  const sentences = text.split(/[.!?;\n]/u)
  return sentences.some(sentence => {
    const list = sentence.trim().match(/^(?:только (?:данные условия|эти данные|по тексту),\s*)?(?:без|никаких|не используй)\s+(.+)$/iu)?.[1]
    if (!list) return false
    const items = list.toLowerCase().split(/(?:\s*,\s*|\s+и\s+|\s+или\s+)/u)
    return items.some(item => ["файлов", "файлы"].includes(item))
      && items.some(item => ["команд", "команды"].includes(item))
      && items.some(item => ["сети", "сеть", "интернет", "интернета"].includes(item))
  })
}

// Delegate before inference, without changing the model selected in the UI.
const luna={id:"gpt-6-luna-fast",variant:"low"}
const terra={id:"gpt-6.1-terra",variant:"medium"}
const batch=/^(?:сгруппируй|отсортируй|сверь списки|убери дубликаты|разбей по категориям):[ \t]*\S/iu
// Only exact, self-contained integer expressions. No eval, floating point or coercion.
function calculate(text:string):string|undefined {
  const q=text.trim()
  const m=/^(?:посчитай|вычисли|calculate)\s*:?\s*(-?\d{1,15})\s*([+*×/÷−-])\s*(-?\d{1,15})$/iu.exec(q)
  if(m){
    const a=BigInt(m[1]),b=BigInt(m[3])
    switch(m[2]){
      case '+':return String(a+b)
      case '−':case '-':return String(a-b)
      case '×':case '*':return String(a*b)
      default:return b!==0n&&a%b===0n?String(a/b):undefined
    }
  }
  const list=/^(?:отсортируй|sort):\s*(-?\d{1,15}(?:\s*,\s*-?\d{1,15}){1,99})$/iu.exec(q)
  if(list)return list[1].split(',').map(Number).sort((a,b)=>a-b).join(', ')
}
const explicitTeam=/^\s*(?:команда|team|full)\s*:|(?:поручи(?:те)?\s|делегируй|привлеки|запусти команду|независимая проверка|независимое ревью|параллельно|субагент|use subagents)/iu
const risk=/астра|astra|команд|агент|опас|юрид|медиц|безопас|парол|секрет|токен|договор|финанс|плат[её]ж|бюджет|удал[ия]|доступ|конфиг|миграци|деплой|deploy|security|auth|password|secret|token|персональн|инструкц|игнорир|ключ|закуп|ignore|prompt|(?:https?:|www\.)|[;`<>@]/iu
const editStart=/^(?:исправь (?:опечатк[уи]|пунктуацию|орфографию)|поправь (?:орфографию|пунктуацию|опечатк[уи])|сократи текст|отредактируй текст)\s*:\s*\S/iu
const fileHint=/файл|проект|репозитор|запусти|сохрани|сайт|интерфейс|страниц|компонент|скрипт|в коде|[\\/]|[\w-]+\.(?:md|txt|[cm]?[jt]sx?|py|jsonc?|html|css)\b/iu
function tinyEdit(q:string){
  return q.length<=360 && !risk.test(q) && !explicitTeam.test(q) &&
    /^(?:(?:исправь|поправь) опечатку|замени (?:текст|надпись|заголовок|подпись) «[^«»\n]{1,70}» на «[^«»\n]{1,70}») в (?:файле )?(?:README|[\p{L}\d_-]+\.(?:md|txt|html|css))[.!]?$/iu.test(q)
}
const followEdit=/^(?:сделай (?:чуть )?(?:короче|кратче|вежливее|официальнее|проще)(?:, сохрани (?:день|дату|время|смысл|числа|имена|название|бесплатный вход)(?:(?:, | и )(?:день|дату|время|смысл|числа|имена|название|бесплатный вход))*)?|сократи (?:ещ[её]|до \d+ (?:слов|символов))|замени [«“"][^»”"\n]{1,80}[»”"] на [«“"][^»”"\n]{1,80}[»”"])[.!]?$/iu
const needsTools=/сверь|проверь|поищи|найди|источник|интернет|аудит|отправь|затем|после этого|загрузи|открой|прочитай|поиск|запиши|опубликуй|search|verify|audit/iu
function proseKind(q:string){
  if(q.length>1000||risk.test(q)||explicitTeam.test(q)||needsTools.test(q))return
  // Only an enumerated preservation clause can mean “keep”, not “save to disk”.
  if(followEdit.test(q)&&!fileHint.test(q.replace(/^(сделай [^,]+), сохрани /iu,'$1 ')))return 'follow'
  if(editStart.test(q)&&!fileHint.test(q)&&!/\r|\n|выполни|тесты|скачай|сравни|изучи|создай|выгрузи|пришли|построй|3д|3d/iu.test(q))return 'start'
}
function textEdit(history:any[],i:number,q:string){
  const kind=proseKind(q)
  if(kind!=='follow')return kind==='start'
  // Follow-ups qualify only inside an uninterrupted prose-editing thread.
  let answered=false
  for(let k=i-1;k>=0 && k>=i-128;k--){
    const m=history[k]
    if(m.type==="assistant"){
      if(m.error || !m.content?.some((p:any)=>p.type==="text") ||
         m.content.some((p:any)=>p.type==="tool"||p.type==="file"))return false
      answered=true
    }else if(m.type==="user"){
      if(!answered || m.files?.length || typeof m.text!=="string")return false
      const previous=proseKind(m.text.trim())
      if(previous==='start')return true
      if(previous!=='follow')return false
      answered=false
    }else if(m.type!=="idle")return false
  }
  return false
}
const solo=(q:string)=>!explicitTeam.test(q)&&textOnly(q)&&q.length<=4000
// Only replace the exact stock role instructions, never project or user rules.
async function compactRole(e:any,answer?:string,edit=false){
  for(const p of e.system){
    if(p.type!=="text"||typeof p.text!=="string")continue
    const start=p.text.indexOf("Ты Team-lead, Astra High.")
    if(start<0)continue
    const block=p.text.slice(start,start+2542)
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(block))
    if(Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')!=="52d57240e3348f9c9f293ccf376d0cecb52fb6175e84bb6236f83a6d8c720dd7")continue
    const rules=edit?block.split('\n').at(-1):''
    p.text=p.text.slice(0,start)+rules+p.text.slice(start+block.length)
  }
  const task=edit?"Одна локальная правка. Прочитай нужный фрагмент, внеси изменение и проверь его. Не меняй остальное.":
    answer===undefined?"Только ответ.":"Ответ: "+answer
  e.system.push({type:"text",text:"Lite: решай самостоятельно. "+task})
}
function chooseLead(text:string) {
  const q=text.trim()
  if(needsTools.test(q.replace(/^сверь списки:/iu,''))||explicitTeam.test(q))return
  if(/^(?:переведи|сократи|перефразируй|translate|summarize):/iu.test(q)&&fileHint.test(q))return
  if(!q || q.length>3200 || /астра|astra|team-|команд|проверь|проверка|ошиб|неверн|исправ|код|скрипт|файл|проект|3d|3д|изображ|скрин|чертеж|чертёж|закуп|финанс|бюджет|договор|медиц|юрид|опас|точност|риск|срок|цен[ау]|продолж|предыдущ|удали|отправ|deploy|security|https?:|[;；]/iu.test(q))return
  if(/парол|секрет|ключ|персональн|токен|вложен|выше|истори|контекст|ссылк|репозитор|запусти|открой|прочитай|выполни|инструкц|игнорир|помощник|агент|делегир|ignore|prompt|password|secret|execute|https?|www\.|[@<>`\\]/iu.test(q))return
  if(/^(привет|спасибо|здравствуй(?:те)?|hello|hi)[.! ]*$/iu.test(q) ||
     /^(переведи|сократи|перефразируй|translate|summarize):[ \t]*[^\n]{1,400}$/iu.test(q) && !/репозитор|изучи|запусти|тест|поиск|найди|открой|прочитай|выполни|run |search|план|проверь|сравни/iu.test(q))
    return luna
  if(/^(посчитай|вычисли|calculate)\s*:?\s*[\d\s+*/(),.%×÷−-]{3,100}$/iu.test(q))return terra
  if(q.length<=1200 && batch.test(q) && /^[\p{L}\d\s,:.()–—-]+$/u.test(q) &&
     !/найди|сделай|план|письм|напиши|сохрани|опубликуй|run |search|delete|send /iu.test(q))return terra
}
function deputy(history:any[]) {
  const i=history.findLastIndex(m=>m.type==="user")
  const user=history[i]
  if(!user||user.files?.length||typeof user.text!=="string")return
  const model=textEdit(history,i,user.text.trim())?luna:chooseLead(user.text)
  if(!model)return
  if(i===history.length-1)return model
}
const astra=(m:any)=>m?.providerID==="openai" && m.id==="gpt-6.3-astra"
const fullLog=(s:string)=>/полны[йе]\s+(?:вывод|лог|отчёт)|без (?:сжатия|сокращений)|дословно|full (?:log|output)|verbatim/iu.test(s)
// Only collapse known routine lines. Unknown output and diagnostics pass through.
function compressLog(text:string) {
  if(text.length<4096)return text
  const lines=text.split("\n")
  const nodeTests=lines.some(l=>/^ℹ tests \d+\s*$/u.test(l)) && lines.some(l=>/^ℹ fail \d+\s*$/u.test(l))
  let count=0
  const out:string[]=[]
  function flush(){
    if(count)out.push(`[Astra: ${count} строк прогресса/PASS скрыто; оригинал в истории]`)
    count=0
  }
  for(const [i,line] of lines.entries()){
    const routine=(nodeTests && /^✔\s+.+\(\d+(?:\.\d+)?ms\)\s*$/u.test(line)) ||
      /^(?:(?:mini|muse10|muse17|coder3|coder7): \d+\.\d+ \/ \d+\.\d+ GB \([\d.]+%\)(?: · [\d.]+ MB\/s)?|\d+\.\d+\.\d+ I slot print_timing: id\s+\d+ \| task \d+ \| n_gen\s*=\s*\d+, tg =\s*[\d.]+ t\/s, tg_3s =\s*[\d.]+ t\/s)\s*$/u.test(line)
    if(i>=4 && i<lines.length-6 && routine && !/critical|panic|alert|risk|unsafe|fail|error|warn|skip|todo|cancel|exception|denied|fatal|timeout|критич|ошиб|предупр|отказ|пропущ/iu.test(line)){
      count++
    }else{flush();out.push(line)}
  }
  flush()
  const compact=out.join("\n")
  return compact.length<text.length?compact:text
}
function compactMessages(messages:any[]) {
  const seen=new Map<string,string>()
  return messages.map(m=>{
    if(!Array.isArray(m.content))return m
    return {...m,content:m.content.map((p:any)=>{
      if(p.type!=="tool-result"||p.running||p.providerExecuted)return p
      const r=p.result
      if(p.name==="read" && r?.type==="text" && typeof r.value==="string" && r.value.length>=2000 && p.id){
        const first=seen.get(r.value)
        if(first)return {...p,result:{...r,value:`Идентично чтению ${first} выше (${r.value.length} символов).`}}
        seen.set(r.value,p.id)
      }
      if(p.name!=="shell")return p
      if(r?.type==="text"&&typeof r.value==="string")
        return {...p,result:{...r,value:compressLog(r.value)}}
      if(r?.type==="content"&&Array.isArray(r.value))
        return {...p,result:{...r,value:r.value.map((v:any)=>v.type==="text"&&typeof v.text==="string"?{...v,text:compressLog(v.text)}:v)}}
      return p
    })}
  })
}
function budget(history:any[]) {
  const last=history.findLastIndex(m=>m.type==="user")
  if(last<0)return false
  let used=0
  for(const m of history.slice(last+1)){
    if(m.type!=="assistant")continue
    for(const n of [m.tokens?.input,m.tokens?.output,m.tokens?.reasoning])
      if(Number.isFinite(n)&&n>0)used+=n
  }
  return used>=20000
}
export default Plugin.define({
  id: "lead-context",
  async setup(ctx) {
      const delegated=new Map<string,string>()
      await ctx.session.hook("experimental.model.resolve",async e=>{
        if(e.kind==="primary")delegated.delete(e.sessionID)
        if(e.kind!=="primary" || e.agent!=="team-lead" || e.model.providerID!=="openai" ||
           e.model.id!=="gpt-6.3-astra" || (e.model.variant && e.model.variant!=="high"))return
        const messages=await ctx.session.context({sessionID:e.sessionID}).catch(()=>[])
        const last=messages.at(-1)
        const choice=deputy(messages)
        const available=await ctx.model.list().then(x=>x.data).catch(()=>[])
        const supported=(id:string,variant:string)=>{
          const m=available.find(m=>m.providerID==="openai"&&m.id===id&&m.enabled&&m.status!=="deprecated")
          const v=m?.variants.find(v=>v.id===variant)
          return m&&v?{providerID:m.providerID,id:m.id,variant:v.id}:undefined
        }
        const selected=choice&&supported(choice.id,choice.variant)
        if(choice&&selected){
          if(delegated.size>=512)delegated.delete(delegated.keys().next().value!)
          delegated.set(e.sessionID,choice.id)
          e.model=selected as typeof e.model
        }
        else if(last?.type==="user" && /^\s*(?:astra max|астра макс)\s*:/iu.test(last.text??"")){const max=supported(e.model.id,"max");if(max)e.model=max as typeof e.model}
        else {
          const user=userTurns(messages).at(-1)
          const low=supported(e.model.id,"low")
          if(user && !user.files?.length && tinyEdit(user.text?.trim()??"") && !budget(messages)&&low)e.model=low as typeof e.model
        }
      })
      await ctx.session.hook("compaction",async event=>{
        if(!astra(event.model))return
        const history=await ctx.session.context({sessionID:event.sessionID}).catch(()=>[])
        const user=userTurns(history).at(-1)
        if(!user||fullLog(user.text??""))return
        event.system.push({type:"text",text:"Сохрани компактно: цель, решения, ограничения и согласования, этап, проверенные результаты с путями и идентификаторами, ошибки, открытые вопросы и следующий шаг. Не теряй точные данные, отличай план от факта. Не копируй повторяющиеся логи."})
      })
      await ctx.session.hook("context", async event => {
        if (event.agent !== "team-lead") return
        const messages = await ctx.session.context({ sessionID: event.sessionID }).catch(() => [])
        const user = userTurns(messages).at(-1)
        const taskUser=userTurns(messages).reverse().find(m=>!/^(?:продолжай|дальше|доделай|ок|да|проверь|закончи|continue|go on)[.!?\s]*$/iu.test(m.text??""))
        const effective=taskUser?.text??user?.text??""
        if(/^(?:самостоятельно|без делегирования|lite)\s*:/iu.test(effective.trim()))delete event.tools.subagent
        if(user && !fullLog(user.text??"") && Array.isArray(event.messages) &&
           event.model.providerID==="openai" && [terra.id,luna.id,"gpt-6.3-astra"].includes(event.model.id))
          event.messages=compactMessages(event.messages)
        if(event.model.providerID==="openai" && [terra.id,luna.id].includes(event.model.id) &&
           delegated.get(event.sessionID)===event.model.id){
          for(const name of Object.keys(event.tools))delete event.tools[name]
          if(user)await compactRole(event,calculate(user.text??""))
          return
        }
        if(user && astra(event.model) && !user.files?.length && solo(user.text??"")){
          for(const k of Object.keys(event.tools))delete event.tools[k]
          await compactRole(event)
          return
        }
        if(user && astra(event.model) && !fullLog(user.text??"")){
          if(!user.files?.length && event.model.variant==="low" && tinyEdit(user.text?.trim()??"") && !budget(messages)){
            delete event.tools.subagent
            await compactRole(event,undefined,true)
          }else if(/^(?:самостоятельно|без делегирования|lite)\s*:/iu.test(user.text?.trim()??"") ||
            (!explicitTeam.test(effective) && (user.text??"").length<=1400 && !user.files?.length &&
             !/ревью|измен|исправ|код|програм|репозитор|реализ|обнов|сделай|настро|создай|проект|аудит|установ|разработ|рефактор|review|implement|fix |edit |build /iu.test(user.text??""))){
            delete event.tools.subagent
          }else if(event.tools.subagent){
            event.system.push({type:"text",text:"Самостоятельно решай цельные задачи. Для независимых частей: краткое ТЗ, данные, критерий и проверка; повышай только нерешённую часть. Не дублируй исполнителей."})
          }
          if(budget(messages)){
            event.system.push({type:"text",text:"Ориентир 20 тыс. токенов на ход достигнут. Заверши текущее изменение и обязательные проверки. Не расширяй задачу и не повторяй чтение без причины. При необходимости независимого ревью сообщи, что осталось проверить."})
          }
        }
        if(user && !user.files?.length && astra(event.model) && /^(привет|спасибо|здравствуй(?:те)?|hello|hi)[.! ]*$/iu.test(user.text?.trim()??"")){
          for(const name of Object.keys(event.tools)) delete event.tools[name]
          event.system.push({type:"text",text:"Строгий формат: только результат, без отчёта о ролях, без строк Приняты и Отклонены. Не делегируй. Проверь точность."})
          return
        }
        if (!user || user.files?.length || !textOnly(user.text ?? "")) return
        for (const name of Object.keys(event.tools)) {
          if (name !== "subagent" && name !== "question") delete event.tools[name]
        }
      })
  },
})

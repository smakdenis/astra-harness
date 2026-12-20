import { Plugin } from "@opencode/plugin"

// Apply only to an explicit text-only turn. Read the actual user message
// so background results cannot change the tool set during delegation.
function textOnly(text: string) {
  if (/^\s*только текст\s*:/iu.test(text)) return true
  // Match a whole instruction, not a quoted example or unrelated negation.
  const sentences = text.split(/[.!?;\n]/u)
  return sentences.some(sentence => {
    const list = sentence.trim().match(/^(?:без|никаких|не используй)\s+(.+)$/iu)?.[1]
    if (!list) return false
    const items = list.toLowerCase().split(/(?:\s*,\s*|\s+и\s+|\s+или\s+)/u)
    return items.some(item => ["файлов", "файлы"].includes(item))
      && items.some(item => ["команд", "команды"].includes(item))
      && items.some(item => ["сети", "сеть", "интернет", "интернета"].includes(item))
  })
}

// Only downgrade self-contained, low-risk turns. Keep the picker unchanged.
function chooseLead(text:string) {
  const q=text.trim()
  if(!q || q.length>3200 || /астра|astra|team-|команд|проверь|проверка|ошиб|неверн|исправ|код|скрипт|файл|проект|3d|3д|изображ|скрин|чертеж|чертёж|закуп|финанс|бюджет|договор|медиц|юрид|опас|точност|риск|срок|цен[ау]|продолж|предыдущ|удали|отправ|deploy|security|https?:|[;；]/iu.test(q))return
  if(/^(привет|спасибо|здравствуй(?:те)?|hello|hi)[.! ]*$/iu.test(q) ||
     /^(переведи|сократи|перефразируй|исправь опечатки|translate|summarize)[^:\n]{0,60}:\s*\S/iu.test(q))
    return {id:"gpt-6.1-terra",variant:"medium"}
  if(/^(посчитай|вычисли|calculate)\s*:?\s*[\d\s+*/(),.%×÷−-]{3,100}$/iu.test(q) ||
     /^(сравни варианты|составь план|сгруппируй|отсортируй)[^:\n]{0,60}:\s*\S/iu.test(q))
    return {id:"gpt-6.1-sol",variant:"high"}
}
export default Plugin.define({
  id: "lead-context",
  async setup(ctx) {
      await ctx.session.hook("experimental.model.resolve",async e=>{
        if(e.kind!=="primary" || e.agent!=="team-lead" || e.model.providerID!=="openai" ||
           e.model.id!=="gpt-6.3-astra" || (e.model.variant && e.model.variant!=="high"))return
        const messages=await ctx.session.context({sessionID:e.sessionID}).catch(()=>[])
        const last=messages.at(-1)
        if(last?.type!=="user" || last.files?.length)return
        const choice=chooseLead(last.text??"")
        if(choice)e.model={...e.model,...choice}
      })
      await ctx.session.hook("context", async event => {
        if (event.agent !== "team-lead") return
        const messages = await ctx.session.context({ sessionID: event.sessionID }).catch(() => [])
        const user = messages.findLast(message => message.type === "user")
        if(user && !user.files?.length && chooseLead(user.text??"")?.id===event.model.id){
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

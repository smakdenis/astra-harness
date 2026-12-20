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

export default Plugin.define({
  id: "lead-context",
  async setup(ctx) {
      await ctx.session.hook("context", async event => {
        if (event.agent !== "team-lead") return
        const messages = await ctx.session.context({ sessionID: event.sessionID }).catch(() => [])
        const user = messages.findLast(message => message.type === "user")
        if (!user || user.files?.length || !textOnly(user.text ?? "")) return
        for (const name of Object.keys(event.tools)) {
          if (name !== "subagent" && name !== "question") delete event.tools[name]
        }
      })
  },
})

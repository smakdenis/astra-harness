// This is an output constraint, never a successful review or a reason to
// suppress failure messages. It applies to explicit requests for a fence,
// not "code only" (which can mean raw source without Markdown).
type Request={last:string;goal:string;strict?:unknown;expected?:unknown}
const ru=/^(?:пожалуйста,? |теперь |в ответе |в ответ |мне )*(?:(?:верни|выведи|покажи|пришли|дай|отправь|напиши|предоставь|нужен) )?(?:(?:только|ровно|исключительно) (?:один |1 )?(?:markdown[- ]?)?блок (?:кода|с кодом)|только код (?:в одном блоке|одним блоком)|один блок кода (?:без пояснений|без лишнего текста))(?![\p{L}\d])/iu
const en=/^(?:please,? )?(?:(?:return|output|provide|give(?: me)?|send|respond with|reply with|show) )?(?:(?:(?:only|exactly) (?:a single |one |a |1 )?|a single )(?:fenced )?(?:markdown )?code block|(?:one |1 )?(?:fenced )?(?:markdown )?code block only)\b/iu
const languageFence=/^(?:верни|выведи|покажи|пришли) (?:целиком |только |ровно )?один (?:js|javascript|ts|typescript|python|html|css|sql)[ -]блок(?![\p{L}\d])/iu
const prose=/(?:^|[\s,])(?:поясни|объясни|опиши|добавь (?:текст|объяснение|пояснение|описание)|explain|add (?:an? )?(?:explanation|paragraph)|describe)(?!\p{L})/iu
function asksForProse(text:string){
  return prose.test(text.replace(/(?:\b(?:do not|don['’]t|never)|(?<!\p{L})не) (?:explain|describe|add|поясняй|объясняй|описывай|добавляй)(?!\p{L})/giu," "))
}
function directive(raw:string){
  if(/^\s*(?:(?:пожалуйста|please),? )?(?:переведи|переведите|translate)(?!\p{L})[^\n]*[:\n]/iu.test(raw))return false
  const prompt=raw.replace(/^ {0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$|^[ \t]*>.*$/gmu," ")
    .replace(/«[^»]*»|“[^”]*”|"[^"\n]*"|`[^`\n]*`/gu," ")
  // Only accept a direct instruction, not a quoted example or a negation.
  const clauses=prompt.split(/(?:[.!?;,\n]|(?:ответ|формат|format|output)\s*[:—-]|\s(?:и|and)\s)/iu)
  let required=false
  for(const clause of clauses){
    const text=clause.trim().replace(/\s+/gu," ")
    const request=ru.exec(text)??en.exec(text)??languageFence.exec(text)
    if(request)required=true
    if(required&&asksForProse(text.slice(request?.[0].length??0)))required=false
  }
  return required
}
export function codeOnly(task:Request){
  if(task.strict||task.expected!==undefined)return false
  if(directive(task.last))return true
  if(task.last===task.goal||asksForProse(task.last)||!directive(task.goal))return false
  return /^(?:продолжай|продолжи|доделай|дальше|закончи|continue|go on|keep going|finish)[.!\s]*$/iu.test(task.last.trim())||
    /(?:^|[.!?\n,]\s*)(?:в том же формате|формат прежний|сохрани (?:тот же |прежний )?формат|(?:keep (?:the )?)?same format)(?:$|[.!?,])/iu.test(task.last.trim())
}

// Markdown fences can be longer than three characters, e.g. for source
// containing a literal triple backtick. Stop at the first valid closing
// fence and reject all non-whitespace outside it, including a second block.
export function singleCodeBlock(answer:string){
  const lines=answer.split(/\r?\n/u)
  const first=lines.findIndex(line=>line.trim())
  if(first<0)return false
  const open=/^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(lines[first])
  if(!open||open[1][0]==="`"&&open[2].includes("`"))return false
  let body=false
  for(let i=first+1;i<lines.length;i++){
    const close=/^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(lines[i])
    if(close&&close[1][0]===open[1][0]&&close[1].length>=open[1].length)
      return body&&lines.slice(i+1).every(line=>!line.trim())
    if(lines[i].trim())body=true
  }
  return false
}

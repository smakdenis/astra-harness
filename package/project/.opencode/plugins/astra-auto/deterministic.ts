// Closed, tool-free calculations. Returning undefined hands the whole request
// back to the normal planner. No prefix matching, guesses about missing prices,
// currency conversion, implicit rounding or evaluation of user-supplied code.
type Rounding = "up" | "down" | "nearest" | undefined
type Row = Record<string, unknown>
const limit = 100
const id = /^[\p{L}_][\p{L}\p{N}_-]{0,62}$/u
const row = (value:unknown):value is Row => value !== null && typeof value === "object" && !Array.isArray(value)
const natural = (value:unknown):value is number => typeof value === "number" && Number.isSafeInteger(value) && value>=0
const reserved = new Set(["__proto__","constructor","prototype"])

// Complete the division exactly. Up to six decimal places cover percentages
// and decimal rates. Prices and strict integer requests require a whole result
// unless the user has specified how to round. Ties go up for positive inputs.
function quotient(n: bigint, d: bigint, rounding: Rounding, integer=false): string|undefined {
  if(d<=0n)return
  const rem=n%d
  const whole=n/d
  if(!rem)return String(whole)
  if(rounding==="up")return String(whole+(rem>0n?1n:0n))
  if(rounding==="down")return String(whole-(rem<0n?1n:0n))
  if(rounding==="nearest"){
    if(n<0n)return
    return String(whole+(2n*rem>=d?1n:0n))
  }
  if(integer)return
  const fraction=(rem<0n?-rem:rem)*1000000n
  if(fraction%d)return
  return (n<0n&&whole===0n?"-":"")+whole+"."+String(fraction/d).padStart(6,"0").replace(/0+$/u,"")
}

function amount(s:string):bigint|undefined{
  const v=s.trim()
  if(!/^(?:\d{1,15}|\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,4})$/u.test(v))return
  return BigInt(v.replace(/\s/gu,""))
}

function rate(s:string):bigint|undefined{
  if(!/^\d{1,4}(?:[.,]\d{1,2})?$/u.test(s))return
  const [whole,fraction=""]=s.split(/[.,]/)
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"))
}

function percentages(text:string, rounding:Rounding, integer:boolean):string|undefined {
  const part=/^(?:сколько\s+процентов(?:\s+составля(?:ет|ют))?|what percentage is)\s+(\d[\d \u00a0\u202f]{0,18})\s+(?:из|от|of)\s+(.+)$/iu.exec(text)
  if(part){
    const value=amount(part[1]),base=amount(part[2])
    if(value!==undefined&&base)return quotient(100n*value,base,rounding,integer)
    return
  }
  const action=/^(увеличь|уменьши|increase|decrease)\s+(\d[\d \u00a0\u202f]{0,18})\s+(?:на|by)\s+([\d.,]+)\s*%$/iu.exec(text)
  if(action){
    const value=amount(action[2]),pct=rate(action[3])
    if(value===undefined||pct===undefined)return
    const down=/^(?:уменьши|decrease)$/iu.test(action[1])
    if(down&&pct>10000n)return
    return quotient(value*(10000n+(down?-pct:pct)),10000n,rounding,integer)
  }
  const vat=/^(добавь НДС|выдели НДС|add VAT|extract VAT)\s+([\d.,]+)\s*%\s+(к|из|to|from)\s+(.+)$/iu.exec(text)
  if(vat){
    const value=amount(vat[4]),pct=rate(vat[2])
    if(value===undefined||pct===undefined||pct>10000n)return
    const add=/^(?:добавь|add)/iu.test(vat[1])
    if(add!==/^(?:к|to)$/iu.test(vat[3]))return
    return add?quotient(value*(10000n+pct),10000n,rounding,true):quotient(value*pct,10000n+pct,rounding,true)
  }
  const share=/^(?:(?:сколько(?: будет)?|найди|вычисли|рассчитай|посчитай|calculate|what is)(?:\s*:)?\s*)?([\d.,]+)\s*%\s+(?:от|of)\s+(.+)$/iu.exec(text)
  if(share){
    const value=amount(share[2]),pct=rate(share[1])
    if(value!==undefined&&pct!==undefined)return quotient(value*pct,10000n,rounding,integer)
  }
}

// JSON.parse alone silently rounds some numbers and keeps the last duplicate
// key. Check original number lexemes and decoded names, including escapes.
function dataOf(s:string):unknown{
  try{
    const parsed:unknown=JSON.parse(s)
    const keys:Set<string>[]=[]
    for(const m of s.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]|[^"{}\[\]\s,:]+/gu)){
      const token=m[0]
      if(token==="{"||token==="["){
        if(keys.length>=4)return
        keys.push(new Set())
      }else if(token==="}"||token==="]")keys.pop()
      else if(token[0]==='"'){
        if(!token.endsWith(":"))continue
        const name=JSON.parse(token.slice(0,-1)),current=keys.at(-1)
        if(!current||reserved.has(name)||current.has(name))return
        current.add(name)
      }else if(!/^(?:true|false|null|0|-?[1-9]\d{0,14})$/u.test(token))return
    }
    return parsed
  }catch{return}
}

// A quote has integer units and nonnegative integer unit prices. Percentage
// discount applies to the combined merchandise only. Add delivery once,
// subtract the single advance only in a balance request, round once at the end.
function estimate(data:unknown,due:boolean,rounding:Rounding,weighted:boolean):string|undefined{
  if(weighted&&!Array.isArray(data))return
  const spec:unknown=Array.isArray(data)?{items:data}:data
  if(!row(spec)||!Object.keys(spec).every(k=>["items","discountPct","delivery","advance"].includes(k)))return
  if(!Object.hasOwn(spec,"items")||(!due&&Object.hasOwn(spec,"advance")))return
  const {items,discountPct=0,delivery=0,advance=0}=spec
  if(!Array.isArray(items)||!items.length||items.length>limit)return
  if(!natural(discountPct)||discountPct>100||!natural(delivery)||!natural(advance))return
  let subtotal=0n,quantity=0n
  for(const item of items){
    if(!row(item)||!Object.keys(item).every(k=>k==="qty"||k==="price"||k==="name"))return
    if(!Object.hasOwn(item,"qty")||!Object.hasOwn(item,"price")||!natural(item.qty)||!item.qty||!natural(item.price))return
    if(Object.hasOwn(item,"name")&&typeof item.name!=="string")return
    subtotal+=BigInt(item.qty)*BigInt(item.price)
    quantity+=BigInt(item.qty)
  }
  if(weighted)return quotient(subtotal,quantity,rounding,true)
  const result=subtotal*(100n-BigInt(discountPct))+100n*(BigInt(delivery)-BigInt(advance))
  if(result<0n)return // overpayment needs a separate credit/refund decision
  return quotient(result,100n,rounding,true)
}

const quoteHead=/^(итого сметы|сумма сметы|смета|к оплате|estimate total|balance due)$/iu
const weightedHead=/^(?:средневзвешенная цена|weighted average price)$/iu
const roundingHead=/^(?:округли|round)\s+(вверх|вниз|до целого|up|down|nearest)\s*:\s*/iu

type Fields = {kind:"aggregate";op:string;key:string} |
  {kind:"types";constraints:Map<string,string>} |
  {kind:"presence"|"single"|"projection";names:string[]}

// Share the entire command grammar with the router. A prefix like "extract
// fields id then run …" is never recognized as a data-only command.
function fieldCommand(head:string):Fields|undefined {
  const agg=/^(сумма|минимум|максимум|среднее|sum|min|max|average)\s+(?:поля|field)\s+(.+)$/iu.exec(head)
  if(agg){
    if(id.test(agg[2])&&!reserved.has(agg[2]))return {kind:"aggregate",op:agg[1],key:agg[2]}
    return
  }
  const typed=/^(?:проверь типы полей|check field types)\s+(.+)$/iu.exec(head)
  if(typed){
    const constraints=new Map<string,string>()
    for(const entry of typed[1].split(",")){
      const [key,type,...extra]=entry.trim().split("=").map(part=>part.trim())
      if(!id.test(key)||reserved.has(key)||extra.length||constraints.has(key)||constraints.size>=24||
        !["string","integer","boolean","null"].includes(type))return
      constraints.set(key,type)
    }
    return {kind:"types",constraints}
  }
  const m=/^(извлеки поле|извлеки поля|проверь поля|проверь наличие полей|extract field|extract fields|check fields)\s+(.+)$/iu.exec(head)
  if(!m)return
  const names=m[2].split(",").map(n=>n.trim())
  if(names.length>24||new Set(names).size!==names.length||names.some(n=>!id.test(n)||reserved.has(n)))return
  const single=/^(?:извлеки поле|extract field)$/iu.test(m[1])
  if(single&&names.length!==1)return
  return {kind:single?"single":/^(?:проверь|check)/iu.test(m[1])?"presence":"projection",names}
}

// Match only the end of the entire request, never text inside a JSON value.
// The caller must still validate the complete remaining body, including JSON.
function formatOf(text:string){
  const suffix=/(?:только (?:одно )?(?:целое )?число|(?:integer|number) only|только JSON|only JSON|JSON only)[.!]?$/iu.exec(text)
  if(!suffix)return {text,numeric:false,integer:false,json:false}
  if(!suffix.index||!/[\s.?]/u.test(text[suffix.index-1]))return
  const json=/JSON/iu.test(suffix[0])
  return {
    text:text.slice(0,suffix.index).trim().replace(/[.?]$/u,"").trim(),
    numeric:!json,integer:/целое|integer/iu.test(suffix[0]),json
  }
}

// Only unwrap a complete JSON document. Never strip punctuation from
// arithmetic (a trailing ! may mean factorial), comments or added tasks.
function structuredBody(raw:string):string|undefined{
  let body=raw.trim()
  if(/[.!?]$/u.test(body))body=body.slice(0,-1).trimEnd()
  if(body.startsWith("\x60\x60\x60")){
    const block=/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n[ \t]*\x60{3}$/iu.exec(body)
    if(!block)return
    body=block[1].trim()
  }
  if(/^[\[{]/u.test(body))return body
}

// This predicate grants no capability. A valid JSON body may contain words
// that look like action requests, even if its schema needs a model to help.
// Any instructions after the JSON must remain visible to the normal planner.
export function dataRequest(q:string):boolean{
  // The local computation limit must not turn data into tool instructions.
  const format=formatOf(q.trim().replace(roundingHead,""))
  if(!format)return false
  const {text}=format
  const colon=text.indexOf(":")
  if(colon<1)return false
  const head=text.slice(0,colon).trim(),body=structuredBody(text.slice(colon+1))
  if(!body)return false
  const list=/^(?:убери дубликаты|удали повторы|deduplicate|unique)$/iu.test(head)
  if(list?body[0]!=="[":!quoteHead.test(head)&&!weightedHead.test(head)&&!fieldCommand(head))return false
  try{JSON.parse(body);return true}catch{return false}
}

// Keep JSON round-trippable while preventing raw HTML, Markdown images/links,
// directional overrides and terminal control characters in displayed values.
export function displayJSON(value:unknown):string{
  return JSON.stringify(value).replace(/[<>&`\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]|\](?=[(\[])|:(?=\/\/)/gu,
    c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"))
}

function fields(head:string,data:unknown,rounding:Rounding,integer:boolean,numericOnly:boolean):string|undefined{
  const cmd=fieldCommand(head)
  if(!cmd)return
  const array=Array.isArray(data)
  const rows:unknown[]=array?data:[data]
  if(rows.length===0||rows.length>limit||!rows.every(row))return
  if(rows.some(r=>Object.values(r).some(v=>v!==null&&typeof v==="object")))return
  if(cmd.kind==="aggregate"){
    const {key,op}=cmd
    if(!array)return
    const values:bigint[]=[]
    for(const r of rows){
      const n=r[key]
      if(!Object.hasOwn(r,key)||typeof n!=="number"||!Number.isSafeInteger(n))return
      values.push(BigInt(n))
    }
    if(/^(?:минимум|min)$/iu.test(op))return String(values.reduce((a,b)=>a<b?a:b))
    if(/^(?:максимум|max)$/iu.test(op))return String(values.reduce((a,b)=>a>b?a:b))
    const sum=values.reduce((a,b)=>a+b,0n)
    return /^(?:среднее|average)$/iu.test(op)?quotient(sum,BigInt(values.length),rounding,integer):String(sum)
  }
  if(rounding||numericOnly)return
  if(cmd.kind==="types"){
    for(const r of rows)for(const [key,type] of cmd.constraints){
      if(!Object.hasOwn(r,key))return "false"
      const value=r[key]
      const actual=value===null?"null":typeof value==="number"?"integer":typeof value
      if(actual!==type)return "false"
    }
    return "true"
  }
  const {names}=cmd
  const present=rows.every(r=>names.every(k=>Object.hasOwn(r,k)))
  if(cmd.kind==="presence")return String(present)
  if(!present)return
  const out=rows.map(r=>cmd.kind==="single"?r[names[0]]:Object.fromEntries(names.map(k=>[k,r[k]])))
  return displayJSON(array?out:out[0])
}

// Two fixed-point operands only. Keep whole-number expressions in the original
// evaluator. No thousands comma, inferred unit, currency conversion or floats.
function hundredths(raw:string){
  const [whole,fraction=""]=raw.split(/[.,]/u)
  const n=amount(whole)
  if(n!==undefined&&/^\d{0,2}$/u.test(fraction))return n*100n+BigInt(fraction.padEnd(2,"0"))
}
function fixedPoint(text:string,rounding:Rounding,integer:boolean,numeric:boolean){
  const area=/^стоимость\s*:\s*(\d[\d \u00a0\u202f]{0,18}(?:[.,]\d{1,2})?)\s*м[²2]\s*[×*]\s*(\d[\d \u00a0\u202f]{0,18}(?:[.,]\d{1,2})?)\s*₽\s*\/\s*м[²2]$/iu.exec(text)
  if(area){
    const size=hundredths(area[1]),rate=hundredths(area[2])
    if(!size||rate===undefined||!rounding&&size*rate%100n!==0n)return
    const n=quotient(size*rate,10000n,rounding,integer)
    return n===undefined||numeric?n:n+" ₽"
  }
  const m=/^(?:вычисли|посчитай|рассчитай|calculate|compute)\s*:\s*(\d{1,15}(?:[.,]\d{1,2})?)\s*([+\-−*×/÷])\s*(\d{1,15}(?:[.,]\d{1,2})?)$/iu.exec(text)
  if(!m||!/[.,]/u.test(m[1]+m[3])||m[1].includes(",")&&m[3].includes(".")||m[1].includes(".")&&m[3].includes(","))return
  const a=hundredths(m[1]),b=hundredths(m[3])
  if(a===undefined||b===undefined)return
  if(m[2]==="+")return quotient(a+b,100n,rounding,integer)
  if(m[2]==="-"||m[2]==="−")return quotient(a-b,100n,rounding,integer)
  return m[2]==="*"||m[2]==="×"?quotient(a*b,10000n,rounding,integer):quotient(a,b,rounding,integer)
}

export function deterministic(q:string):string|undefined{
  if(q.length>4096)return
  let text=q.trim()
  let rounding:Rounding
  const modifier=roundingHead.exec(text)
  if(modifier){
    rounding=/^(?:вверх|up)$/iu.test(modifier[1])?"up":/^(?:вниз|down)$/iu.test(modifier[1])?"down":"nearest"
    text=text.slice(modifier[0].length)
  }
  const format=formatOf(text)
  if(!format)return
  text=format.text
  const {integer,numeric,json}=format
  const colon=text.indexOf(":")
  if(colon>0){
    const head=text.slice(0,colon).trim(),body=text.slice(colon+1).trim()
    const quote=quoteHead.test(head)
    const weighted=weightedHead.test(head)
    if(json){
      const cmd=fieldCommand(head)
      if(!cmd||cmd.kind==="aggregate")return
    }
    const payload=structuredBody(body)
    if(payload){
      const data=dataOf(payload)
      if(data===undefined)return
      return quote||weighted?estimate(data,/^(?:к оплате|balance due)$/iu.test(head),rounding,weighted):fields(head,data,rounding,integer,numeric)
    }
    if(quote){
      if(/^(?:к оплате|balance due)$/iu.test(head))return
      const parts=body.split("+")
      if(parts.length>limit)return
      let total=0n
      for(const line of parts){
        const p=line.trim().split(/[×*xх]|\sпо\s/iu)
        if(p.length!==2)return
        const qty=amount(p[0]),price=amount(p[1])
        if(!qty||price===undefined)return
        total+=qty*price
      }
      return String(total)
    }
  }
  if(json)return
  text=text.replace(/[.?]$/u,"").trim()
  if(rounding){
    const division=/^(\d{1,15})\s*[÷/]\s*(\d{1,15})$/u.exec(text)
    if(division)return quotient(BigInt(division[1]),BigInt(division[2]),rounding)
  }
  return fixedPoint(text,rounding,integer,numeric)??percentages(text,rounding,integer)
}

// A bounded linear arrangement problem. The worker describes the instance,
// never executable code. Optimality applies only to that instance, so an
// independent reviewer must still check its meaning against every user turn.
export function linearMinimum(input:unknown){
  if(!row(input)||Object.keys(input).length!==3)return
  const {items,rules,weights}=input
  if(typeof items!=="string"||!/^[A-Z]{2,9}$/.test(items)||
     new Set(items).size!==items.length||!Array.isArray(rules)||rules.length>32||
     !Array.isArray(weights)||!weights.length||weights.length>36)return
  const ids=[...items].sort(),n=ids.length
  const position=new Int8Array(n),order=new Int8Array(n)
  const checks:(()=>boolean)[]=[]
  for(const rule of rules){
    if(!Array.isArray(rule))return
    const [op,left,right,limit]=rule
    if(typeof left!=="string"||!ids.includes(left))return
    const a=ids.indexOf(left)
    if(op==="in"){
      if(rule.length!==3||!Array.isArray(right)||right.length<1||right.length>n||
         !right.every(x=>natural(x)&&x>=1&&x<=n))return
      checks.push(()=>right.includes(position[a]))
      continue
    }
    if(typeof right!=="string"||!ids.includes(right)||right===left)return
    const b=ids.indexOf(right)
    if(op==="before"&&rule.length===3)checks.push(()=>position[a]<position[b])
    else if(rule.length===4&&natural(limit)&&limit<=2*n){
      if(op==="minGap")checks.push(()=>Math.abs(position[a]-position[b])>=limit)
      else if(op==="maxGap")checks.push(()=>Math.abs(position[a]-position[b])<=limit)
      else if(op==="sumNot")checks.push(()=>position[a]+position[b]!==limit)
      else return
    }else return
  }
  const terms:[number,number,number][]=[]
  for(const term of weights){
    if(!Array.isArray(term)||term.length!==3)return
    const [a,b,w]=term
    if(!ids.includes(a)||!ids.includes(b)||a===b||!natural(w)||w<1||w>1000000)return
    terms.push([ids.indexOf(a),ids.indexOf(b),w])
  }
  let feasible=0,minimum=Infinity,first=""
  function visit(depth:number){
    if(depth===n){
      for(const check of checks)if(!check())return
      feasible++
      let total=0
      for(const [a,b,w] of terms)total+=w*Math.abs(position[a]-position[b])
      // Visiting alphabetically makes the first minimizer the tie winner.
      if(total<minimum){
        minimum=total
        first=Array.from(order,k=>ids[k]).join("")
      }
      return
    }
    for(let i=0;i<n;i++)if(!position[i]){
      position[i]=depth+1
      order[depth]=i
      visit(depth+1)
      position[i]=0
    }
  }
  visit(0)
  if(feasible)return {answer:JSON.stringify({order:first,cost:minimum}),feasible,instance:{items,rules,weights}}
}

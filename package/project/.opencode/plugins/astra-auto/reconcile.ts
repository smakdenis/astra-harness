// Local, read-only reconciliation of versioned ledgers. This is a closed
// grammar: every rule, row and requested field must be understood. Unknown
// policies (including a different sign or scope) require the normal reviewer.
type Entry={id:string;version:number;account:string;kind:string;amount:bigint}
const ident=/^[\p{L}\d_][\p{L}\d_-]{0,47}$/u
const aggregates=["billed","paid","debt","credit","net","count"]
const numbers=["","одного","двух","трёх","четырёх","пяти","шести","семи","восьми","девяти","десяти"]
// Allow reordered fields, but never silently override their meanings.
function allFields(input:string,described:boolean){
  const found:string[]=[]
  for(const field of input.split(/, */u)){
    if(!described&&aggregates.includes(field))found.push(field)
    else if(!described)return false
    else if(/^billed и paid [—-] (?:общие )?суммы начисленного и оплаченного$/u.test(field))found.push("billed","paid")
    else if(/^billed [—-] сумма начисленного$/u.test(field))found.push("billed")
    else if(/^paid [—-] сумма оплаченного$/u.test(field))found.push("paid")
    else if(/^debt [—-] сумма положительных остатков$/u.test(field))found.push("debt")
    else if(/^credit [—-] модуль суммы отрицательных(?: остатков)?$/u.test(field))found.push("credit")
    else if(/^net [—-] общее сальдо$/u.test(field))found.push("net")
    else if(/^count [—-] число учт[её]нных операций(?: после всех исключений)?$/u.test(field))found.push("count")
    else return false
  }
  return found.length===aggregates.length&&new Set(found).size===found.length
}
function schema(parts:string[]){
  const seen=new Set<string>()
  let count:number|undefined,accounts:string[]|undefined
  let debit="",adjust="",payment="",refund="",cancel=""
  for(const s of parts){
    let key="",m
    if((m=/^(?:сверь|проверь|сведи|обработай) (?:вымышленный |тестовый )?реестр(?: (?:([1-9]\d{0,2}|одного|двух|трёх|четырёх|пяти|шести|семи|восьми|девяти|десяти) )?сч[её]т(?:ов|а)?)?(?: в рублях)?$/iu.exec(s))){
      key="ledger"
      if(m[1])count=Number(m[1])||numbers.indexOf(m[1].toLowerCase())
    }else if(/^(?:реши сам по тексту, |только текст, )?без инструментов(?: и файлов)?$/iu.test(s))key="text"
    else if(/^(?:в строке указаны |(?:поля|столбцы|формат)[: ]+)?id(?: операции)?,? версия,? сч[её]т,? (?:вид|тип)(?:,| и)? сумма$/iu.test(s))key="columns"
    else if(/^(?:для каждого id(?: во вс[её]м реестре)? (?:оставь|бери|учти) (?:только )?(?:максимальную|наибольшую) версию(?:, даже если изменился сч[её]т)?|максимальная версия по id)$/iu.test(s))key="latest"
    else if(/^(?:(?:её |ее )?точные (?:дубли|дубликаты) (?:учти |считай )?один раз|удали точные дубли)$/iu.test(s))key="unique"
    else if((m=/^(?:(?:вид|тип) )?([A-Za-z]+) (?:отменяет операцию(?: целиком)?|= отмена)$/iu.exec(s))){key="cancel";cancel=m[1]}
    else if(/^разные id(?: с одинаковыми суммами)? независимы$/iu.test(s))key="independent"
    else if((m=/^начислено = ([a-z]+) (?:плюс|\+) (?:знаковые поправки )?([a-z]+)$/iu.exec(s))){key="debit";debit=m[1];adjust=m[2]}
    else if((m=/^оплачено = (?:платежи )?([a-z]+) (?:минус|[-−]) (?:возвраты )?([a-z]+)$/iu.exec(s))){key="paid";payment=m[1];refund=m[2]}
    else if(/^остаток = начислено (?:минус|[-−]) оплачено$/iu.test(s))key="net"
    else if(/^(?:переплаты между счетами не переноси|без переноса переплат)$/iu.test(s))key="separate"
    else if(/^(?:верни |выведи )?(?:только )?json(?:-объект)?(?: с целыми числами)?$/iu.test(s))key="json"
    else if((m=/^(?:ключи|счета):? (.+?) [—-] остатки(?: со знаком)?(?:, (.+))?$/iu.exec(s))){
      key="accounts"
      accounts=m[1].split(/\s*,\s*/u)
      if(m[2]){
        if(!allFields(m[2],true)||seen.has("fields"))return
        seen.add("fields")
      }
    }else if(s.startsWith("итоги: ")&&allFields(s.slice(7),false))key="fields"
    else if(/^сверь net двумя способами$/iu.test(s))key="crosscheck"
    else return
    if(seen.has(key))return
    seen.add(key)
  }
  if(!["ledger","columns","latest","unique","cancel","debit","paid","net","separate","json","accounts","fields"].every(k=>seen.has(k)))return
  const types=[debit,adjust,payment,refund,cancel]
  if(new Set(types).size!==5||!accounts||accounts.length>500||count!==undefined&&accounts.length!==count||
    new Set(accounts).size!==accounts.length||accounts.some(k=>!ident.test(k)||aggregates.includes(k)||Object.hasOwn(Object.prototype,k)||k==="prototype"))return
  return {types,accounts,debit,adjust,payment,refund,cancel}
}
export function reconcile(text:string):string|undefined{
  if(text.length>64000||!/реестр/iu.test(text)||!/json/iu.test(text))return
  const clauses:string[]=[],rows:Entry[]=[]
  for(const raw of text.trim().split(/\r?\n/u)){
    const line=raw.trim().replace(/[ \t]+/g," ")
    if(!line)continue
    const [id,v,account,kind,x,...extra]=line.split(" ")
    if(x!==undefined&&!extra.length&&ident.test(id)&&/^\d{1,12}$/.test(v)&&ident.test(account)&&/^[A-Za-z]+$/.test(kind)&&/^[+-]?\d{1,15}$/.test(x)){
      rows.push({id,version:Number(v),account,kind,amount:BigInt(x)})
    }else clauses.push(...line.split(/[.;]\s*/u).filter(Boolean))
  }
  if(!rows.length||clauses.length>20)return
  const spec=schema(clauses)
  if(!spec)return
  const {types,accounts,debit,adjust,payment,refund,cancel}=spec
  const allowed=new Set(accounts),latest=new Map<string,Entry>(),versions=new Map<string,Entry>()
  for(const row of rows){
    if(!allowed.has(row.account)||!types.includes(row.kind)||row.kind===cancel&&row.amount!==0n||
       row.amount<0n&&row.kind!==adjust)return
    const key=row.id+":"+row.version,prev=versions.get(key)
    if(prev&&(prev.account!==row.account||prev.kind!==row.kind||prev.amount!==row.amount))return
    versions.set(key,row)
    const last=latest.get(row.id)
    if(!last||last.version<row.version)latest.set(row.id,row)
  }
  const balances=new Map(accounts.map(k=>[k,0n]))
  let count=0
  for(const {account,kind,amount} of latest.values()){
    if(kind===cancel)continue
    balances.set(account,balances.get(account)!+(kind===payment?-amount:amount))
    count++
  }
  // Independent reduction by descending revision and operation type.
  const counted=new Set<string>(),totals=new Map(types.map(k=>[k,0n]))
  let active=0
  for(const row of rows.sort((a,b)=>b.version-a.version)){
    if(counted.has(row.id))continue
    counted.add(row.id)
    if(row.kind===cancel)continue
    totals.set(row.kind,totals.get(row.kind)!+row.amount)
    active++
  }
  const billed=totals.get(debit)!+totals.get(adjust)!,paid=totals.get(payment)!-totals.get(refund)!
  let debt=0n,credit=0n
  for(const n of balances.values())if(n>0n)debt+=n;else credit-=n
  if(count!==active||billed-paid!==debt-credit)return
  const result={...Object.fromEntries(balances),billed,paid,debt,credit,net:billed-paid,count}
  if(!Object.values(result).every(n=>Number.isSafeInteger(Number(n))))return
  return JSON.stringify(result,(_,v)=>typeof v==="bigint"?Number(v):v)
}

// One lossless decoder for both arithmetic implementations. Never take
// rules from a row or silently discard unknown columns, dates or prose.
export function stockInput(q:string){
  if(q.length>64000||!/(?:синтетическ|тестов|учебн|synthetic|test data)/iu.test(q)||
     /(?:^|[^\p{L}])(?:не\s+(?:синтетическ|тестов|учебн)|(?:реальн|боев|рабоч|фактическ)\p{L}*\s+(?:данн|отч[её]т|запис|реестр)|not\s+(?:synthetic|test)|real data|production data)/iu.test(q)||
     /реценз|ревью|проверяющ|независим|(?:втор|друг|отдельн|ещ[её] одн)\p{L}*\s+модел|агент|внешн\p{L}* провер|отдельн\p{L}* провер|без локальн|review|independent|second (?:opinion|model)|another model|judge/iu.test(q)||
     !["inc","dec","units","net","totals","rejected","VOID","QTY","SKU","OVER","PRICE"].every(k=>new RegExp("\\b"+k+"\\b","u").test(q)))return
  const lines=q.trim().split(/\r?\n/u)
  const columns=["id","r","date","type","sku","qty","price"]
  const alias=new Map([["дата","date"],["ед","qty"],["руб","price"],["rev","r"],["revision","r"],["количество","qty"],["цена","price"]])
  const h=lines.findIndex(s=>/^(?:id|дата|date|sku)[;,\t]/iu.test(s))
  if(h<1)return
  const sep=lines[h].match(/[;,\t]/u)![0]
  const header=lines[h].toLowerCase().split(sep).map(k=>alias.get(k)??k)
  if(header.length!==columns.length||!columns.every(k=>header.includes(k)))return
  let end=h+1
  while(end<lines.length&&lines[end].trim())end++
  if(end===h+1||end-h>1001)return
  const rules=[...lines.slice(0,h),...lines.slice(end)].join("\n")
  if(/^[^\n]*[;,\t]\d+[;,\t]\d{4}-/mu.test(rules)||![
    /(?:максимальн|наибольш|max).{0,14}(?:ревизи|верси|rev)/iu,
    /(?:равен|совпад|tie).{0,30}(?:последн|last)/iu,
    /(?:затем|после|then).{0,50}VOID/iu,
    /(?:по дате|by date).{0,50}ID/iu,
    /(?:REF|RETURN).{0,24}(?:уменьш|минус|subtract)/iu,
    /SALE.{0,24}(?:увелич|плюс|add)/iu,
    /\bQTY\b.{0,18}\bPRICE\b.{0,18}\bSKU\b/iu,
    /(?:возврат|return).{0,80}(?:превыш|отрицател|exceed|negative)/iu,
    /(?:цен\p{L}* операци|transaction price)/iu
  ].every(r=>r.test(rules)))return
  const months="январ феврал март апрел ма июн июл август сентябр октябр ноябр декабр".split(" ")
  const periods=[...rules.matchAll(/(?:за|месяц|month|for)\s+(?:(\p{L}+)\s+(\d{4})|(\d{4})-(\d{2}))(?!\d)/giu)]
  if(periods.length!==1)return
  const [,word,year,iso,mm]=periods[0]
  const month=mm?Number(mm):months.findIndex(p=>word.toLowerCase().startsWith(p))+1
  if(month<1||month>12)return
  const prefix=(year??iso)+"-"+String(month).padStart(2,"0")+"-"
  const opening=[...rules.matchAll(/(?:остатки|начальные запасы|opening balances)[^=\n.]{0,40}?\s+([A-Za-z0-9_-]+ *= *\d+(?: *, *[A-Za-z0-9_-]+ *= *\d+)*)(?=\s*(?:[.\n]|$))/giu)]
  if(opening.length!==1)return
  const sku=new Map<string,{inc:number;dec:number;units:number;net:number}>()
  for(const entry of opening[0][1].split(/ *, */u)){
    const [key,x]=entry.split(/ *= */u)
    if(!ident.test(key)||sku.has(key)||Object.hasOwn(Object.prototype,key)||!Number.isSafeInteger(+x)||sku.size>=100)return
    sku.set(key,{inc:0,dec:0,units:+x,net:0})
  }
  const entries:Record<string,string>[]=[]
  for(const line of lines.slice(h+1,end)){
    const fields=line.split(sep)
    if(fields.length!==header.length)return
    const e=Object.fromEntries(header.map((k,i)=>[k,fields[i]]))
    if(!ident.test(e.id)||!ident.test(e.sku)||!["REF","RETURN","VOID","SALE"].includes(e.type)||
       !/^\d{4}-\d\d-\d\d$/u.test(e.date)||!Number.isFinite(Date.parse(e.date))||
       new Date(e.date).toISOString().slice(0,10)!==e.date||!/^\d{1,9}$/u.test(e.r)||
       ![e.qty,e.price].every(s=>/^-?\d{1,12}$/u.test(s)))return
    entries.push(e)
  }
  return {entries,sku,prefix,brief:[...lines.slice(0,h+1),"[строки у локального исполнителя]",...lines.slice(end)].join("\n")}
}

export function stockCounter(q:string){
  const input=stockInput(q)
  if(!input)return
  const {entries,sku,prefix}=input
  const last=new Map<string,Record<string,string>>()
  for(const e of entries){
    const old=last.get(e.id)
    if(!old||+e.r>=+old.r)last.set(e.id,e)
  }
  const rejected:string[][]=[]
  const rows=[...last.values()].filter(e=>e.type!=="VOID"&&e.date.startsWith(prefix))
  rows.sort((a,b)=>a.date===b.date?(a.id<b.id?-1:a.id>b.id?1:0):a.date<b.date?-1:1)
  for(const e of rows){
    const row=sku.get(e.sku),n=+e.qty,cost=+e.price,sale=e.type==="SALE"
    const error=n<=0?"QTY":cost<=0?"PRICE":!row?"SKU":!sale&&row.units<n?"OVER":""
    if(error||!row){rejected.push([e.id,error]);continue}
    const signed=sale?n:-n
    row[sale?"inc":"dec"]+=n
    row.units+=signed
    row.net+=signed*cost
    if(!Number.isSafeInteger(signed*cost)||!Object.values(row).every(Number.isSafeInteger))return
  }
  const totals={inc:0,dec:0,units:0,net:0}
  for(const row of sku.values())for(const k of Object.keys(totals) as (keyof typeof totals)[]){
    totals[k]+=row[k]
    if(!Number.isSafeInteger(totals[k]))return
  }
  return {sku:Object.fromEntries(sku),rejected,totals}
}

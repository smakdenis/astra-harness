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

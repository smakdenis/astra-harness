import { createHash, randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

export type Observation = {
  domain: string
  role: string
  model: string
  ok: boolean | null
  tokens: number
  ms: number
  uncached?: number
}

export type ReviewBatch = { id: string; order: number; rows: Observation[] }
const oldest = 9999999999999
const limit = 1500
const domains = new Set(["3D","закупки","код","аналитика","документы","прочее"])
const filePattern = /^\d{13}-[a-f0-9]{64}\.json$/
const hash = (value:string) => createHash("sha256").update(value).digest("hex")

function observations(input:unknown): Observation[] {
  if(!Array.isArray(input))return []
  const rows:Observation[]=[]
  for(const item of input.slice(0,40)){
    if(!item||typeof item!=="object")continue
    const r=item as Record<string,unknown>
    const number=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x)&&x>=0
    if(typeof r.domain!=="string"||!domains.has(r.domain)||
       typeof r.role!=="string"||!/^team-[a-z-]{1,60}$/.test(r.role)||
       typeof r.model!=="string"||!/^[-\w./:#]{1,180}$/.test(r.model)||
       !(r.ok===null||typeof r.ok==="boolean")||!number(r.tokens)||!number(r.ms))continue
    rows.push({domain:r.domain,role:r.role,model:r.model,ok:r.ok,tokens:r.tokens,ms:r.ms,
      ...(number(r.uncached)?{uncached:r.uncached}:{})})
  }
  return rows
}

export function batchForReview(key:string,value:unknown):ReviewBatch|undefined {
  // The same reviewed turn has the same identifier even if its directory
  // changes or another instance of the plugin imports it.
  const match=key.match(/^reviews\/v1\/[^/]+\/(\d{13})\/([^/]+)\/([^/]+)$/)
  const rows=observations(value)
  if(!match||!rows.length)return
  return {id:hash(match[2]+"/"+match[3]),order:Number(match[1]),rows}
}

export function batchForSeed(value:unknown):ReviewBatch|undefined {
  const rows=observations(value)
  if(!rows.length)return
  return {id:hash("seed/"+JSON.stringify(rows)),order:oldest,rows}
}

export function mergeExperience(local:ReviewBatch[],shared:ReviewBatch[],seed?:ReviewBatch):Observation[] {
  const seen=new Set<string>()
  const rows:Observation[]=[]
  for(const batch of [...local,...shared,...(seed?[seed]:[])]){
    if(seen.has(batch.id))continue
    seen.add(batch.id)
    rows.push(...batch.rows)
    if(rows.length>=limit)break
  }
  return rows.slice(0,limit)
}

// Separate from project files, version control and chat history. Only the
// validated numerical observations above are persisted. No prompt or path
// is written, including the identifiers used to avoid counting a turn twice.
export class SharedHistory {
  private cache?:{until:number;batches:ReviewBatch[]}
  private directory:string
  constructor(directory=join(process.env.XDG_DATA_HOME||join(homedir(),".local","share"),"opencode","astra-experience","v1")){
    this.directory=directory
  }

  async publish(batch:ReviewBatch) {
    const clean=observations(batch.rows)
    if(!clean.length||!Number.isSafeInteger(batch.order)||batch.order<0||batch.order>oldest||!/^[a-f0-9]{64}$/.test(batch.id))return
    await fs.mkdir(this.directory,{recursive:true,mode:0o700})
    const name=String(batch.order).padStart(13,"0")+"-"+batch.id+".json"
    const target=join(this.directory,name)
    const temporary=join(this.directory,"."+randomUUID()+".tmp")
    const body=JSON.stringify({id:batch.id,order:batch.order,rows:clean})
    if(await fs.readFile(target,"utf8").catch(()=>undefined)===body)return
    try {
      // Publication is atomic. Repeated idle events and concurrent imports
      // replace the same reviewed turn instead of counting it twice.
      await fs.writeFile(temporary,body,{mode:0o600,flag:"wx"})
      try{
        await fs.rename(temporary,target)
      }catch(error){
        // Windows may refuse a rename while a concurrent publisher is
        // opening the same destination. An identical committed record is a
        // successful publication.
        if(await fs.readFile(target,"utf8").catch(()=>undefined)!==body)throw error
      }
      this.cache=undefined
    } finally {
      await fs.unlink(temporary).catch(()=>undefined)
    }
  }

  async read():Promise<ReviewBatch[]> {
    if(this.cache&&Date.now()<this.cache.until)return this.cache.batches
    await fs.mkdir(this.directory,{recursive:true,mode:0o700})
    const names=(await fs.readdir(this.directory,{withFileTypes:true})).filter(e=>e.isFile()&&filePattern.test(e.name)).map(e=>e.name).sort()
    const batches:ReviewBatch[]=[]
    const seen=new Set<string>()
    let count=0
    for(const name of names){
      try{
        const file=join(this.directory,name)
        if((await fs.stat(file)).size>32768)continue
        const value=JSON.parse(await fs.readFile(file,"utf8"))
        const rows=observations(value?.rows)
        if(!rows.length||value.id!==name.slice(14,-5)||String(value.order).padStart(13,"0")!==name.slice(0,13)||seen.has(value.id))continue
        seen.add(value.id)
        batches.push({id:value.id,order:value.order,rows})
        count+=rows.length
        if(count>=limit)break
      }catch{ /* A damaged or concurrently replaced record is skipped. */ }
    }
    this.cache={until:Date.now()+5000,batches}
    return batches
  }
}

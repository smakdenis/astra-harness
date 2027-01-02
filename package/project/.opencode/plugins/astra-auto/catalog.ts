// Only project-scoped OpenCode metadata is consumed here. No keys, URLs, or
// provider settings are returned to the user or passed down as model input.
import {disabledModel,inventory,isLoopback,refKey,ROUTER,type Policy,type RawModel,type Candidate} from "./core.ts"
export const passModels:ReadonlySet<string>=new Set([
  "zai/glm-5.3-flash","zai/glm-5.3","zai/glm-5.4","deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-flash-1017","deepseek/deepseek-v4.1-flash-1214",
  "moonshotai/kimi-k3","moonshotai/kimi-k3.1-pro","amazon/ergo-1.0"
])
type Provider={id:string;activation?:string;integrationID?:string}
type Link={type?:string;method?:string;status?:{status?:string}}|null|undefined
type Source={models:readonly RawModel[];providers:readonly Provider[];checkOpenAI?:boolean;
  connection:(provider:Provider)=>Promise<Link>;quota:(id:string)=>Promise<string>;cooldown:ReadonlyMap<string,number>}
const excludedOAuth=/-(?:fast|ultrafast|flex|healthcare|pro|persistent|cyber)(?:-|$)/i
const meteredPlan=(id:string)=>id==="vercel"||id==="xiaomi-token-plan-sgp"
type Status={connection:string;quota:string;oauth:boolean;active:boolean}
// A connector can stall while refreshing credentials. Bound each lookup
// independently and ignore late results instead of blocking healthy providers.
async function bounded<T>(lookup:Promise<T>,ms:number){
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    return await Promise.race([lookup,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error("Catalog lookup timed out")),ms)
    })])
  }finally{if(timer!==undefined)clearTimeout(timer)}
}
export async function inspect(source:Source,p:Policy,full=false){
  const models=source.models.filter(m=>m&&typeof m.id==="string"&&typeof m.providerID==="string"&&
    m.providerID!==ROUTER&&(!m.type||m.type==="chat"))
  const providers=new Map(source.providers.filter(x=>x&&typeof x.id==="string").map(x=>[x.id,x]))
  const status=new Map<string,Status>()
  const cooling=(key:string)=>(source.cooldown.get(key)??0)>Date.now()
  const enabled=(m:RawModel)=>m.enabled===true&&!m.disabled&&m.status!=="deprecated"&&!disabledModel(p,m.providerID,m.id,m.modelID)
  const local=(m:RawModel)=>(p.discover||p.localProviders.includes(m.providerID))&&isLoopback(m.settings?.baseURL)
  await Promise.all([...new Set(models.map(m=>m.providerID))].map(async id=>{
    const provider=providers.get(id)
    if(!provider||provider.activation==="disabled"||cooling(id)||id==="zidos-flash")return
    const here=models.filter(m=>m.providerID===id&&enabled(m))
    if(!here.length&&!full)return
    const plan=meteredPlan(id)
    const explicit=p.providers.includes(id),approved=explicit||p.connected||p.plans?.includes(id)||here.some(m=>p.allowModels?.includes(id+"/"+m.id))
    if(!full&&!approved&&!(p.discover&&id==="openai")&&!here.some(local))return
    let link:Link,unavailable=false
    try{link=await bounded(source.connection(provider),2500)}catch{unavailable=true}
    const needs=link?.status?.status==="needs_auth"
    const active=!needs&&(link?.type==="credential"||link?.type==="env")
    const oauth=!!(p.discover&&id==="openai"&&(provider.integrationID??id)===id&&active&&link?.type==="credential"&&link.method==="oauth")
    let quota="not-checked"
    if((plan&&approved||oauth&&source.checkOpenAI)&&active&&here.length&&(provider.integrationID??id)===id){
      try{quota=await bounded(source.quota(id),8000)}catch{quota="unavailable"}
    }
    status.set(id,{connection:unavailable?"unknown":needs?"needs-auth":active?oauth?"oauth":"active":"none",quota,oauth,active})
  }))
  const pool:Candidate[]=[]
  const rows=models.map(m=>{
    const id=m.providerID,key=id+"/"+m.id,provider=providers.get(id),s=status.get(id)
    const plan=meteredPlan(id),loop=local(m),explicit=p.providers.includes(id)
    const approved=explicit||p.connected||p.allowModels?.includes(key)||p.plans?.includes(id)
    const subscription=!!(s?.oauth&&!explicit&&!p.connected&&!p.allowModels?.includes(key)&&!loop)
    let reason=""
    if(!provider||provider.activation==="disabled"||id==="zidos-flash")reason="provider-disabled"
    else if(m.enabled!==true||m.disabled)reason="model-disabled"
    else if(m.status==="deprecated")reason="deprecated"
    else if(disabledModel(p,id,m.id,m.modelID))reason="policy-disabled"
    else if(cooling(id)||cooling(key))reason="cooldown"
    else if(id==="vercel"&&!passModels.has(m.id))reason="outside-token-pass"
    else if(s?.connection==="needs-auth")reason="needs-auth"
    else if(plan&&(provider.integrationID??id)!==id)reason="integration-mismatch"
    else if(plan&&!approved)reason="plan-not-allowed"
    else if(plan&&!s?.active)reason="not-connected"
    else if(plan&&s?.quota!=="ready"&&s?.quota!=="tight")reason="plan-"+(s?.quota??"unavailable")
    else if(s?.oauth&&["reserve","cooldown","disconnected"].includes(s.quota))reason="plan-"+s.quota
    else if(!loop&&!s?.active&&!(explicit&&isLoopback(m.settings?.baseURL)))reason="not-connected"
    else if(!loop&&!approved&&!subscription)reason="policy"
    else if(subscription&&(excludedOAuth.test(m.id)||!!m.modelID&&excludedOAuth.test(m.modelID)))reason="nonstandard-oauth"
    const variants:string[]=[]
    if(!reason){
      const eligible=inventory([m],{...p,providers:[id]})
      for(const c of eligible){
        if(cooling(refKey(c.ref)))continue
        pool.push({...c,subscription,...(s?.quota==="tight"?{tight:true}:{})})
        variants.push(c.ref.variant??"default")
      }
      if(!variants.length)reason=eligible.length?"cooldown":"unsupported"
    }
    return {provider:id,model:m.id,enabled:m.enabled===true&&!m.disabled,...(p.manualModels?.includes(key)?{manualOnly:true}:{}),
      connection:loop?"local":s?.connection??"unchecked",quota:s?.quota??"not-checked",
      status:reason||"eligible",variants,tools:m.capabilities?.tools===true,input:Array.isArray(m.capabilities?.input)?m.capabilities.input:[],context:m.limit?.context??0}
  })
  return {pool,rows}
}

// Only gateway routing is constrained. Preserve compliance, cache, session
// and provider-specific reasoning preferences. Do not mutate host options.
const redirectFields=["models","order","sort","fast","fallback","fallbacks","byok","providerOptions","provider_options"]
export function passOptions(value:unknown){
  const gateway:Record<string,unknown>=value&&typeof value==="object"&&!Array.isArray(value)?{...value}:{}
  for(const field of redirectFields)delete gateway[field]
  return {...gateway,only:["token-pass"]}
}

// Both the global guard and the controller enforce this, independent of plugin order.
export async function passRequest(request:Request,id:string){
  const u=new URL(request.url)
  if(u.origin!=="https://ai-gateway.vercel.sh"||u.username||u.password||u.search||u.hash||request.method!=="POST"||
     !/^\/v1\/(?:chat\/completions|responses|messages)\/?$/u.test(u.pathname)||!passModels.has(id))
    throw Error("Invalid Token Pass endpoint or model")
  const body=await request.clone().json()
  if(!body||body.model!==id)throw Error("Token Pass model mismatch")
  // Token Pass does not cover gateway-hosted tools. OpenCode client tools
  // are sent as local function definitions or Anthropic input schemas.
  if(body.tools!=null&&(!Array.isArray(body.tools)||body.tools.some((tool:any)=>
      !tool||!(tool.type==="function"||tool.type==="custom"||(!tool.type&&tool.input_schema&&typeof tool.name==="string")))))
    throw Error("Token Pass requires client-side tools")
  const options=body.providerOptions??{}
  if(typeof options!=="object"||Array.isArray(options))throw Error("Invalid provider options")
  const gateway=passOptions(options.gateway)
  for(const field of [...redirectFields,"gateway","provider","only"])delete body[field]
  if(["priority","fast"].includes(body.service_tier))delete body.service_tier
  if(["priority","fast"].includes(body.serviceTier))delete body.serviceTier
  body.providerOptions={...options,gateway}
  const headers=new Headers(request.headers)
  headers.delete("content-length")
  return new Request(request,{headers,body:JSON.stringify(body),redirect:"error"})
}

'use strict'
// Read a consistent SQLite snapshot. Emit identifiers, counters and fixed categories only.
const {DatabaseSync}=require('node:sqlite')
const {parseArgs}=require('node:util')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const parse=s=>{try{return JSON.parse(s)}catch{return null}}
const safeRef=v=>typeof v==='string'&&/^[\w.:-]+\/[\w./:#-]{1,140}$/.test(v)?v:null
const safeID=v=>typeof v==='string'&&/^(?:ses|msg)_[\w-]{1,80}$/.test(v)?v:null
function inspect(db,c){
  const messages=db.prepare("SELECT data FROM session_message WHERE session_id=? AND type='assistant' ORDER BY seq").all(c.id).map(r=>parse(r.data)||{})
  const tools=db.prepare("SELECT data FROM session_part WHERE session_id=? AND type='tool' ORDER BY time_created,ordinal").all(c.id).map(r=>parse(r.data)||{})
  const last=messages.at(-1), err=last?.error
  const knownTools=new Set(['read','grep','glob','list','question','edit','write','patch','apply_patch','shell','todo','todowrite'])
  const actions=tools.filter(t=>!['read','grep','glob','list','question'].includes(t.name))
  const denied=tools.filter(t=>t.state?.error?.type==='permission.rejected')
  const external=denied.some(t=>t.state.error.message?.includes('external_directory'))
  const status=Number.isInteger(err?.status)?err.status:null
  const local=typeof err?.message==='string'&&err.message.startsWith('Astra Auto:')
  const legacy=err?.message==='Astra Auto: denied route, cancellation, or request budget'
  const model=last?.model||parse(c.model)
  const phase=parse(c.metadata)?.astraStage
  return {id:safeID(c.id),role:['parallel','synthesis','concept','implementation','design-review'].includes(phase)?phase:c.review?'review':'execution',archived:Boolean(c.time_archived),
    model:model?safeRef(model.providerID+'/'+model.id+(model.variant?'#'+model.variant:'')):null,
    outcome:['succeeded','failed','interrupted','cancelled'].includes(c.idle_outcome)?c.idle_outcome:null,
    status,local,legacy,toolTurns:messages.filter(m=>m.finish==='tool-calls').length,
    code:local?'ASTRA_GATE':status?'HTTP_'+status:err?.type==='aborted'?'INTERRUPTED':err?'MODEL_ERROR':external?'EXTERNAL_DIRECTORY':denied.length?'PERMISSION_DENIED':tools.some(t=>t.state?.status!=='completed')?'TOOL_ERROR':null,
    tools:tools.map(t=>({name:knownTools.has(t.name)?t.name:'other',status:['completed','error','running','pending'].includes(t.state?.status)?t.state.status:'unknown'})),
    possibleChanges:actions.length>0,completedActions:actions.filter(t=>t.state?.status==='completed').length}
}
function sameDirectory(a,b){
  const canonical=value=>{try{return fs.realpathSync(value)}catch{return path.resolve(value)}}
  return canonical(a)===canonical(b)
}
// A receipt is data, never a free-form error message for the public report.
const publicFailures=new Set(['ARENA_RESULT','ARENA_JUDGE','ARENA_TIE','ARENA_TASK','ARENA_BUDGET','ARENA_ROUTES','POLICY_INVALID','CATALOG_UNAVAILABLE','NO_MODELS','NO_COMPATIBLE_MODEL','NO_REVIEWER',
  'ATTACHMENT','CONTEXT_LIMIT','OUTSIDE_PROJECT','HISTORY_ROUTE','CONTROLLER_ERROR','POLICY_CLOSED'])
function diagnose(db,project){
  const records=db.prepare("SELECT key,value,time_created,time_updated FROM kv WHERE instr(key,'astra-auto/v2/')>0 AND instr(key,'/turn/')>0 ORDER BY time_created").all()
  const turns=records.flatMap(row=>{
    const m=/astra-auto\/v2\/([^/]+)\/turn\/(ses_[\w-]+)\/(msg_[\w-]+)$/.exec(row.key),v=parse(row.value)
    if(!m||!v)return []
    let dir
    try{dir=decodeURIComponent(m[1])}catch{return []}
    return [{...row,parent:m[2],user:m[3],dir,v}]
  })
  const children=db.prepare(`SELECT id,metadata,model,time_created,time_archived,idle_outcome,title LIKE 'Astra Auto · review · %' AS review
    FROM session_v2 WHERE agent='astra-worker' AND json_valid(metadata) AND json_extract(metadata,'$.astraAutoParent')=? ORDER BY time_created`)
  const user=db.prepare("SELECT 1 FROM session_message WHERE session_id=? AND id=? AND type='user'")
  const failures=[]
  for(const t of turns){
    if(!['unverified','cancelled','running','timeout','blocked'].includes(t.v.state)||project&&!sameDirectory(t.dir,project))continue
    const peers=turns.filter(r=>r.parent===t.parent&&r.dir===t.dir)
    const next=peers.find(r=>r.time_created>t.time_created)
    const boundsEnd=Math.min(next?.time_created??Infinity,t.v.state==='running'?Infinity:t.time_updated+1000)
    const ids=new Set([...(t.v.trace??[]).map(e=>e.child),t.v.checkpoint?.worker,t.v.checkpoint?.review].filter(Boolean))
    // A blocked preflight never launches a worker. A nearby child without
    // a matching tag belongs to some other turn, even within the same second.
    const blocked=t.v.state==='blocked'
    const rows=blocked?[]:children.all(t.parent).filter(c=>{
      const tag=parse(c.metadata)?.astraAutoTurn
      return tag?tag===t.user:ids.has(c.id)||c.time_created>=t.time_created&&c.time_created<boundsEnd
    })
    const steps=rows.map(c=>inspect(db,c)),last=steps.at(-1),v=t.v
    const requests=v.requests??v.checkpoint?.requests??null,budget=v.selection?.budget??v.checkpoint?.budget??null
    let code=last?.code??'UNVERIFIED'
    if(last?.legacy&&Number.isInteger(budget)&&requests>=budget&&last.toolTurns===requests)code='ASTRA_BUDGET'
    const duration=t.time_updated-t.time_created
    if(code==='INTERRUPTED'&&v.version==='2.0.0-rc.6'&&v.state==='cancelled'&&duration>=120000&&duration<121000)
      code='INTERRUPTED_AT_RC6_DEADLINE'
    if(typeof v.checkpoint?.cause==='string'){
      const why=v.checkpoint.cause
      if(why.includes('тайм-аут'))code='ASTRA_TIMEOUT'
      else if(why.includes('локальный бюджет'))code='ASTRA_BUDGET'
      else if(why.includes('рецензент отклонил'))code='REVIEW_VETO'
      else if(why.includes('формат вердикта'))code='REVIEW_FORMAT'
      else if(!last?.code&&why.includes('инструмент'))code='TOOL_ERROR'
      else if(why.includes('недоступн'))code='UNAVAILABLE'
    }
    if(v.state==='timeout')code='ASTRA_TIMEOUT'
    else if((!steps.length||String(v.failureCode).startsWith('ARENA_')&&!last?.code)&&publicFailures.has(v.failureCode))code=v.failureCode
    else if(blocked)code='PREFLIGHT_BLOCKED'
    failures.push({utc:new Date(t.time_created).toISOString(),durationSeconds:Math.round((t.time_updated-t.time_created)/1000),
      state:v.state,parent:safeID(t.parent),message:safeID(t.user),parentMessagePresent:Boolean(user.get(t.parent,t.user)),
      code,requests,budget,steps,possibleChanges:blocked?false:steps.length?steps.some(s=>s.possibleChanges):null})
  }
  return {matched:failures.length>0,code:failures.length?'FOUND':'NO_MATCHING_CONTROLLER_RECORD',failures}
}
function activeDatabase(){
  // Desktop and the CLI may use different data roots. Inspect only the registered local server.
  if(process.platform!=="win32"){
    try{
      const state=process.env.XDG_STATE_HOME||path.join(os.homedir(),'.local','state')
      const pid=JSON.parse(fs.readFileSync(path.join(state,'opencode','service.json'),'utf8')).pid
      if(Number.isSafeInteger(pid)&&pid>0){
        const {execFileSync}=require('node:child_process')
        const rows=execFileSync('lsof',['-nP','-a','-p',String(pid),'-Fn'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:3000}).split('\n')
        const db=rows.find(row=>row.startsWith('n/')&&path.basename(row)==='opencode.db')
        if(db)return db.slice(1)
      }
    }catch{}
  }
  return path.join(process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local','share'),'opencode','opencode.db')
}
function main(){
  const {values}=parseArgs({options:{project:{type:'string'},db:{type:'string'}}})
  const file=values.db??activeDatabase()
  const db=new DatabaseSync(path.resolve(file),{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA temp_store=MEMORY;BEGIN')
    return diagnose(db,values.project)
  }finally{db.close()}
}
if(require.main===module){
  try{console.log(JSON.stringify(main(),null,2))}
  catch{process.exitCode=1;console.log(JSON.stringify({matched:false,code:'DB_SCHEMA_OR_ARGUMENT_ERROR'}))}
}
module.exports={diagnose}

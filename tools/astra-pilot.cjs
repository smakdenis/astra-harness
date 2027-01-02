'use strict'
// Full paired workload only. Preparing the plan never authorizes inference.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {parseArgs,promisify}=require('node:util')
const exec=promisify(require('node:child_process').execFile)
const {createHash,randomBytes}=require('node:crypto')
const {benchmark,measure,assessTarget,standardGPT}=require('../tests/paired-bench.cjs')
const suite=require('../tests/workload-suite.cjs')
const root=path.resolve(__dirname,'..'),source=path.join(root,'package/project')
const plugins=path.join(source,'.opencode/plugins'),version=fs.readFileSync(path.join(root,'VERSION'),'utf8').trim()
const check=(value,message)=>{if(!value)throw Error(message)}
const hash=x=>createHash('sha256').update(x).digest('hex')
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600,flush:true})
const supported=/^openai\/(gpt-(\d+)(?:\.(\d+))?-(astra|sol|terra|luna))#(high|medium|xhigh|low|max)$/
function routes(catalog){
  check(catalog?.version===version&&catalog.mode==='catalog-only'&&catalog.requests===0&&catalog.filter==='openai'&&
    Array.isArray(catalog.eligible)&&Array.isArray(catalog.models),'Missing current OpenAI catalog')
  check(Number.isSafeInteger(catalog.maxRequests)&&catalog.maxRequests>=3,'Policy must already allow three requests per Auto turn')
  return [...new Set(catalog.eligible)].filter(key=>{
    if(typeof key!=='string'||!standardGPT(key)||!key.includes('#'))return false
    const [model,effort]=key.slice(7).split('#')
    return catalog.models.some(m=>m.provider==='openai'&&m.model===model&&m.status==='eligible'&&m.enabled===true&&
      m.connection==='oauth'&&Array.isArray(m.input)&&m.input.includes('text')&&Array.isArray(m.variants)&&m.variants.includes(effort))
  }).sort()
}
function choose(catalog){
  const rows=[]
  for(const key of routes(catalog)){
    const match=typeof key==='string'&&supported.exec(key)
    if(!match)continue
    const [,id,major,minor,family,effort]=match
    rows.push({key,id,family,generation:Number(major)*100+Number(minor||0),
      rank:['high','xhigh','medium','low','max'].indexOf(effort)})
  }
  const picked=[]
  for(const family of ['astra','sol','terra','luna']){
    const best=rows.filter(m=>m.family===family).sort((a,b)=>a.rank-b.rank||b.generation-a.generation||a.key.localeCompare(b.key))[0]
    if(best)picked.push(best)
  }
  for(const m of rows.sort((a,b)=>a.rank-b.rank||b.generation-a.generation||a.key.localeCompare(b.key))){
    if(!picked.some(x=>x.id===m.id))picked.push(m)
  }
  check(picked.length>=3,'Need three distinct enabled OAuth models with verified effort levels')
  const [fixed,secondFixed,reviewer]=picked.map(x=>x.key)
  return {fixed,secondFixed,reviewer}
}

// Isolate model discovery from the working project and prohibit any model call.
// Global auth remains owned by OpenCode. The CLI never reads auth.json.
async function snapshot(bin,env){
  const rootDir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-discovery-'))
  const dir=path.join(rootDir,'project'),trace=path.join(rootDir,'catalog.jsonl')
  try{
    fs.mkdirSync(dir,{mode:0o700})
    fs.writeFileSync(trace,'',{mode:0o600,flag:'wx'})
    const cfg=JSON.parse(fs.readFileSync(path.join(source,'opencode.jsonc'),'utf8'))
    const permissions=[{action:'*',resource:'*',effect:'deny'}]
    const agents=Object.fromEntries(['astra-auto','astra-worker'].map(k=>[k,{...cfg.agents[k],permissions}]))
    fs.writeFileSync(path.join(dir,'opencode.jsonc'),JSON.stringify({agents,providers:{'astra-auto':cfg.providers['astra-auto']},permissions}))
    const base=path.join(dir,'.opencode/plugins')
    fs.cpSync(path.join(plugins,'astra-auto'),path.join(base,'astra-auto'),{recursive:true})
    fs.mkdirSync(path.join(base,'pilot-discovery'))
    fs.writeFileSync(path.join(base,'pilot-discovery/index.ts'),`
import {Plugin} from "@opencode/plugin"
export default Plugin.define({id:"pilot-discovery",async setup(ctx){
  function deny(){throw Error("Catalog only")}
  await ctx.session.hook("title",e=>{e.result="Catalog"})
  await ctx.session.hook("model.request",e=>{if(e.model.providerID!=="astra-auto"||e.model.id!=="auto")deny()})
  await ctx.session.hook("http.request",e=>{
    if(e.model.providerID!=="astra-auto"||e.model.id!=="auto"||new URL(e.request.url).hostname!=="127.0.0.1")deny()
  })
  await ctx.session.hook("experimental.ws.handshake",deny)
  await ctx.session.hook("experimental.ws.send",deny)
  await ctx.tool.hook("execute.before",deny)
}})`)
    const opts={cwd:dir,env:{...env,OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',
      ASTRA_BENCH_TRACE:trace,ASTRA_PAIR_CHATGPT_ONLY:'1',ASTRA_PAIR_LIMIT:''},
      encoding:'utf8',timeout:45000,maxBuffer:2e6}
    const cli=(await exec(bin,['--version'],opts)).stdout.trim()
    const cliVersion=/^(?:opencode )?v?(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)$/.exec(cli)?.[1]
    check(cliVersion,'Cannot identify the OpenCode version')
    const {stdout}=await exec(bin,['run','--standalone','--format','json','--archived','--title','Catalog',
      '--agent','astra-auto','--model','astra-auto/auto','Astra: каталог openai'],opts)
    const row=JSON.parse(fs.readFileSync(trace,'utf8'))
    const response=measure({stdout,wire:[],trace:[row],fixed:null,limit:0})
    check(row.attempts.length===0,'Unexpected discovery attempt')
    const data=JSON.parse(response.text)
    check(data.mode==='catalog-only'&&data.requests===0,'Failed to obtain a zero-call catalog')
    return {...data,cliVersion}
  }catch{throw Error('Catalog unavailable. Verify OpenCode CLI and the active profile. No pilot started.')}
  finally{fs.rmSync(rootDir,{recursive:true,force:true})}
}

function fingerprint(env){
  const policy=path.join(env.XDG_CONFIG_HOME||path.join(env.HOME||os.homedir(),'.config'),'opencode','astra-auto-policy.json')
  const files=['VERSION','tools/astra-pilot.cjs','tests/paired-bench.cjs','tests/workload-suite.cjs','tests/operations.cjs','tests/input-meter.cjs',
    'package/project/opencode.jsonc']
  for(const name of ['astra-auto','team-quota','vercel-token-pass']){
    for(const f of fs.readdirSync(path.join(plugins,name)).sort())if(/\.(ts|py)$/.test(f))files.push('package/project/.opencode/plugins/'+name+'/'+f)
  }
  return hash(JSON.stringify([fs.existsSync(policy)?hash(fs.readFileSync(policy)):null,...files.map(f=>[f,hash(fs.readFileSync(path.join(root,f)))])]))
}
function options(catalog,seed){
  const limit=suite.generate(seed).length
  return {...choose(catalog),allowedRoutes:routes(catalog),seed,limit,maxRequests:3,offset:0,ceiling:78,workload:true,equalReview:true,chatgptOnly:true}
}
async function plan(catalog,seed,env=process.env){
  const dry=await benchmark(options(catalog,seed))
  check(dry.limit===12&&dry.turns===14&&dry.requiredReviewTasks===4&&dry.requestCeiling===78,'Revalidate the workload budget')
  const refs=[[...catalog.eligible].sort(),catalog.maxRequests,catalog.models.filter(m=>m.provider==='openai')
    .map(m=>[m.model,m.enabled,m.status,m.connection,[...m.variants].sort(),[...m.input].sort(),m.context,m.tools])
    .sort((a,b)=>a[0].localeCompare(b[0]))]
  return {...dry,cliVersion:catalog.cliVersion,codeAndPolicy:fingerprint(env),profile:hash(JSON.stringify(refs))}
}
function result(r){
  const target=assessTarget(r)
  const arm=x=>({solved:x.passed,requests:x.requests,falseAccepts:x.falseAccepted,falseRejects:x.falseRejected,
    allPerPass:x.perPass.all,uncachedPerPass:x.perPass.uncached,p50ms:x.p50ms,p95ms:x.p95ms})
  const valid=!!r.complete&&target?.comparable===true&&r.summary.n===r.limit&&r.vsSecondFixed.n===r.limit
  return {version:r.harnessVersion,sampleOnly:true,quotaMeasured:false,visualQualityMeasured:false,
    tasks:r.limit,requests:r.totalGenerationRequests,eligibleForComparison:valid,
    meetsStrictTarget:valid?target.met===true&&r.summary.auto.passed===r.limit:null,
    auto:arm(r.summary.auto),first:arm(r.summary.fixed),second:arm(r.vsSecondFixed.fixed),
    savingsVsFirst:valid?r.summary.savingPctPerPass:null,savingsVsSecond:valid?r.vsSecondFixed.savingPctPerPass:null,
    failures:r.pairs.filter(p=>!p.auto.pass).map(p=>p.id),reason:valid?undefined:target?.reason||'incomplete'}
}
async function main(args,{env=process.env,inspect=snapshot,execute=benchmark}={}){
  const {values:v}=parseArgs({args,options:{prepare:{type:'string'},run:{type:'string'},
    'authorize-subscription-calls':{type:'boolean'},'meter-root':{type:'string'},seed:{type:'string'}}})
  check(Boolean(v.prepare)!==Boolean(v.run),'Use --prepare NEW_DIRECTORY or --run EXISTING_DIRECTORY')
  const dir=v.prepare||v.run
  check(path.isAbsolute(dir),'Provide an absolute pilot directory')
  const bin=env.OPENCODE_BIN||'opencode'
  const file=path.join(dir,'plan.json')
  if(v.prepare){
    check(!v['authorize-subscription-calls']&&!v['meter-root'],'Preparation cannot authorize spending')
    check(!fs.existsSync(dir),'Choose a new pilot directory')
    const seed=v.seed===undefined?randomBytes(4).readUInt32LE():Number(v.seed)
    check(Number.isSafeInteger(seed)&&seed>=0&&seed<=0xffffffff&&String(seed)===(v.seed??String(seed)),'Expected uint32 seed')
    const preflight=await plan(await inspect(bin,env),seed,env)
    fs.mkdirSync(dir,{mode:0o700})
    save(file,preflight)
    return preflight
  }
  check(v.seed===undefined&&v['authorize-subscription-calls']===true,'Live run needs a prepared plan and explicit subscription authorization')
  const meterRoot=v['meter-root']
  check(meterRoot&&path.isAbsolute(meterRoot),'Use --meter-root with js-tiktoken 1.0.21')
  check(fs.lstatSync(dir).isDirectory()&&fs.lstatSync(file).isFile(),'Invalid pilot directory')
  const claim=path.join(dir,'started.json')
  check(!fs.existsSync(claim)&&!fs.existsSync(path.join(dir,'report.json'))&&
    !fs.existsSync(path.join(dir,'summary.json')),'Pilot already started. Do not replay')
  const saved=JSON.parse(fs.readFileSync(file,'utf8'))
  const catalog=await inspect(bin,env)
  const current=await plan(catalog,saved.seed,env)
  check(JSON.stringify(saved)===JSON.stringify(current),'Catalog, plan, policy or source changed. Prepare a new comparison')
  const opts={...options(catalog,saved.seed),meterRoot,env:{...env,
    OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1'},bin}
  await benchmark(opts) // verifies the optional tokenizer before claiming the run
  save(claim,{suiteHash:current.suiteHash,requestCeiling:current.requestCeiling,started:new Date().toISOString()})
  const report=await execute({...opts,authorize:true,run:true,out:path.join(dir,'report.json')})
  check(report.complete&&report.suiteHash===current.suiteHash&&report.harnessVersion===current.harnessVersion&&
    report.totalGenerationRequests<=current.requestCeiling,'Incomplete or changed run')
  for(const field of ['seed','offset','limit','turns','fixed','secondFixed','reviewer','maxRequests','requestCeiling',
    'requiredReviewTasks','fixedReviewCeiling','equalReview','chatgptOnly','suite','auto'])
    check(report[field]===current[field],'Comparison differs from the prepared plan')
  check(report.meter==='js-tiktoken@1.0.21/o200k_base'&&
    JSON.stringify(report.allowedRoutes)===JSON.stringify(current.allowedRoutes),'Changed pilot routes or meter')
  const tasks=suite.generate(current.seed)
  check(report.pairs.length===tasks.length&&report.pairs.every((row,i)=>row.id===tasks[i].id&&
    row.kind===tasks[i].kind&&row.auto.turns.length===tasks[i].turns.length&&
    row.auto.reviewRequired===tasks[i].requireReview),'Mismatched paired tasks')
  check(report.pairs.every(p=>['fixed','secondFixed','auto'].every(name=>p[name].turns.every(t=>
    t.attempts.every(a=>!a.requests||current.allowedRoutes.includes(a.actual))))),'Route outside prepared plan')
  const summary=result(report)
  save(path.join(dir,'summary.json'),summary)
  return summary
}
module.exports={choose,options,snapshot,plan,result,main}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{
  console.error(e.message)
  process.exitCode=1
})

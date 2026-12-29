'use strict'
// Synthetic tasks only. No user chats, grader, answers or provider credentials in the
// disposable project. A dry run performs no filesystem writes or model calls.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { parseArgs, isDeepStrictEqual } = require('node:util')
const { createHash, randomBytes } = require('node:crypto')
const { measureWire, measureSystem } = require('./input-meter.cjs')
const source = path.resolve(__dirname, '../package/project')
const autoModel = 'astra-auto/auto'
const validRef = s => typeof s === 'string' && /^[a-zA-Z0-9._-]+\/[^\s#]+(?:#[^\s#]+)?$/u.test(s) && !s.startsWith('astra-auto/')
const nat = n => Number.isSafeInteger(n) && n >= 0
const check = (v, msg) => { if (!v) throw Error(msg) }
const total = (a, fn) => a.reduce((n, r) => n + fn(r), 0)

// Optional pilot restriction on both arms. Verifies route identity, never account
// balance or the provider's billing decisions. Only standard GPT routes allowed.
function standardGPT(route) {
  return /^openai\/gpt-\d+(?:\.\d+)?(?:-(?:sol|terra|astra|luna))?(?:#(?:none|low|medium|high|xhigh|max))?$/.test(route)
}

function chatgptGate(ctx,log,ref,routes) {
  const sockets=new Map()
  let blocked=false
  function deny(){
    if(!blocked)log({denied:true})
    blocked=true
    throw Error('ChatGPT-only route rejected')
  }
  function checkURL(s){
    let url
    try { url=new URL(s) } catch { deny() }
    if(url.origin!=='https://chatgpt.com'||url.username||url.password||url.search||url.hash||
      !/^\/backend-api\/codex\/responses\/?$/.test(url.pathname))deny()
  }
  async function checkRoute(e){
    if(blocked||e.kind!=='primary'||e.model.providerID!=='openai'||!standardGPT(ref(e.model))||
      routes&&!routes.has(ref(e.model)))deny()
    const provider=(await ctx.provider.list().catch(deny)).data.find(p=>p.id==='openai')
    if(!provider||provider.activation==='disabled'||(provider.integrationID??provider.id)!=='openai')deny()
    const link=await ctx.integration.connection.active('openai').catch(deny)
    if(link?.type!=='credential'||link.method!=='oauth'||link.status?.status==='needs_auth')deny()
  }
  return {
    async handshake(e){
      await checkRoute(e)
      if(!e.url.startsWith('wss://'))deny()
      checkURL(e.url.replace(/^wss:/,'https:'))
      sockets.set(e.sessionID,ref(e.model))
    },
    async wire(e,inspect){
      await checkRoute(e)
      let payload
      if(e.request){
        if(e.request.method!=='POST')deny()
        checkURL(e.request.url)
        try { payload=await e.request.clone().json() } catch { deny() }
        e.request=new Request(e.request,{redirect:'error'})
      }else{
        if(sockets.get(e.sessionID)!==ref(e.model))deny()
        try { payload=JSON.parse(e.frame) } catch { deny() }
        if(payload?.type!=='response.create')deny()
      }
      if(blocked||payload?.model!==e.model.id||payload.fast||payload.background||
        [payload.models,payload.fallback,payload.fallbacks].some(x=>x!=null)||
        payload.tools!=null&&(!Array.isArray(payload.tools)||payload.tools.length>0)||
        [payload.service_tier,payload.serviceTier].some(tier=>tier!=null&&!['default','standard'].includes(tier)))deny()
      // Check the final serialized request, not just OpenCode's selected ref.
      // A missing value does not prove which default the service applied.
      const expected=ref(e.model).split('#')[1]
      const fields=[payload.reasoning?.effort,payload.reasoning_effort].filter(v=>v!=null)
      const effort=fields[0]??null
      if((routes&&(!expected||!effort))||fields.some(v=>!['none','low','medium','high','xhigh','max'].includes(v)||
        v!==effort||(expected&&v!==expected)))deny()
      inspect?.(payload)
      return effort
    }
  }
}

// Multiple hook instances (or concurrent sends) share the same per-turn cap.
// A reservation survives reloads. A failed send never gives the slot back.
function reserveRequest(log,limit,write){
  if(typeof log!=='string'||!log||!Number.isSafeInteger(limit)||limit<1||limit>24)throw Error('Missing request limit')
  for(let i=0;i<limit;i++){
    try { write(log+'.slot-'+i,'',{flag:'wx',mode:0o600});return }
    catch(e){if(e.code!=='EEXIST')throw e}
  }
  throw Error('Request limit reached')
}

// Standalone process per turn. Independently count wire-level inference requests
// and check the fixed assistant's actual model. Prevent hidden title/tool calls.
async function monitor(ctx) {
  const fixed = process.env.ASTRA_PAIR_FIXED
  const log = row => appendFileSync(process.env.ASTRA_PAIR_LOG, JSON.stringify(row) + '\n')
  const ref = m => m.providerID + '/' + m.id + (m.variant && m.variant !== 'default' ? '#' + m.variant : '')
  const routes=process.env.ASTRA_PAIR_ROUTES
  const guard = process.env.ASTRA_PAIR_CHATGPT_ONLY==='1' ? chatgptGate(ctx,log,ref,routes?new Set(JSON.parse(routes)):null) : null
  if(guard)await ctx.session.hook('experimental.ws.handshake',guard.handshake)
  const profiles=new Map()
  await ctx.session.hook('title', e => { e.result = 'Synthetic test' })
  await ctx.session.hook('context', e => {
    for (const k of Object.keys(e.tools)) delete e.tools[k]
    if (encode) profiles.set(e.sessionID,measureSystem(e.system,encode))
    if (fixed) e.options.maxTokens = Number(process.env.ASTRA_PAIR_OUTPUT)
  })
  await ctx.tool.hook('execute.before', () => { throw Error('Paired test forbids tools') })
  await ctx.session.hook('retry', e => { e.decision = { retry:false } })
  let allowedURL = () => false, checkedSocket = false
  if (fixed) {
    // Apply the same provider opt-ins as Auto. A model flag does not authorize
    // an unlisted API account. A discovered OpenAI subscription must be OAuth.
    await ctx.session.hook('model.request',async e=>{
      if(e.kind!=='primary'||ref(e.model)!==fixed)throw Error('Unexpected baseline model')
      const file=process.env.ASTRA_PAIR_POLICY
      const p=file?policy(JSON.parse(readFileSync(file,'utf8'))):defaultPolicy
      const id=e.model.providerID
      const provider=(await ctx.provider.list()).data.find(p=>p.id===id)
      if(!provider||provider.activation==='disabled')throw Error('Inactive baseline')
      const integration=provider.integrationID??id
      const link=await ctx.integration.connection.active(integration).catch(()=>undefined)
      if(link?.status?.status==='needs_auth')throw Error('Baseline needs auth')
      const explicit=p.providers.includes(id)||p.connected&&['credential','env'].includes(link?.type)
      const subscription=!explicit&&p.discover&&id==='openai'&&integration===id&&link?.type==='credential'&&link.method==='oauth'&&
        !/-(fast|ultrafast|flex|healthcare|pro|persistent|cyber)(-|$)/i.test(e.model.id)
      const models=(await ctx.model.list({types:['chat']})).data
      const candidate=inventory(models,{...p,providers:explicit||subscription?[id]:[]}).find(c=>ref(c.ref)===fixed)
      if(!candidate)throw Error('Unauthorized baseline')
      const owner=process.env.ASTRA_PAIR_REVIEW_OF
      if(owner){
        const worker=inventory(models,{...p,providers:[owner.split('/')[0]]}).find(c=>ref(c.ref)===owner)
        if(!worker||worker.alias===candidate.alias)throw Error('Review must use a distinct upstream model')
      }
      allowedURL=candidate.local ? isLoopback : !subscription ? null : s=>{
        const u=new URL(s)
        return ['https://chatgpt.com','https://api.openai.com'].includes(u.origin)&&!u.username&&!u.password
      }
    })
    await ctx.session.hook('experimental.ws.handshake',e=>{
      checkedSocket=!allowedURL||allowedURL(e.url.replace(/^ws(s?):/,'http$1:'))
      if(!checkedSocket)throw Error('Unexpected socket')
    })
  }
  const wire = async e => {
    if (e.kind !== 'primary') throw Error('Unexpected auxiliary request')
    if (!fixed && ref(e.model) === 'astra-auto/auto' && e.request && isLoopback(e.request.url)) return
    let meter
    const inspect=encode?payload=>{meter=measureWire(payload,encode,profiles.get(e.sessionID))}:undefined
    const effort=guard?await guard.wire(e,inspect):null
    if(!guard&&inspect)inspect(e.request?await e.request.clone().json():JSON.parse(e.frame))
    if (fixed && ref(e.model) !== fixed) throw Error('Unexpected baseline model')
    if (fixed && allowedURL) {
      if(e.request?!allowedURL(e.request.url):!checkedSocket)throw Error('Unexpected baseline endpoint')
      if(e.request)e.request=new Request(e.request,{redirect:'error'})
    }
    reserveRequest(process.env.ASTRA_PAIR_LOG,Number(process.env.ASTRA_PAIR_LIMIT),writeFileSync)
    log({ request:ref(e.model), effort, meter })
  }
  await ctx.session.hook('http.request', wire)
  await ctx.session.hook('experimental.ws.send', wire)
  if (fixed) await ctx.session.hook('experimental.idle', async e => {
    const rows = await ctx.session.context({ sessionID:e.sessionID })
    const answers = rows.slice(rows.findLastIndex(r => r.type === 'user') + 1).filter(r => r.type === 'assistant')
    const last = answers.at(-1)
    if (!e.background.length && answers.length === 1 && !last.error && last.finish === 'stop') {
      log({ sessionID:e.sessionID, actual:ref(last.model) })
    }
  })
}

function tokenizer(root){
  check(typeof root==='string'&&path.isAbsolute(root),'Use an absolute --meter-root with js-tiktoken 1.0.21')
  const dir=path.join(root,'node_modules','js-tiktoken')
  const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'))
  check(pkg.name==='js-tiktoken'&&pkg.version==='1.0.21','Expected js-tiktoken 1.0.21')
  return fs.realpathSync(path.join(dir,'dist','index.cjs')).replaceAll('\\','/')
}

function setup(project,meterRoot) {
  const packageConfig = JSON.parse(fs.readFileSync(path.join(source, 'opencode.jsonc'), 'utf8'))
  const permissions = [{action:'*',resource:'*',effect:'deny'}]
  const agents = {}
  for (const name of ['astra-auto','astra-worker']) agents[name] = {...packageConfig.agents[name], permissions}
  agents['astra-benchmark'] = {...agents['astra-worker'], mode:'primary'}
  const providers = {'astra-auto':packageConfig.providers['astra-auto']}
  fs.writeFileSync(path.join(project,'opencode.jsonc'), JSON.stringify({agents,providers,permissions}))
  const dir = path.join(project,'.opencode','plugins')
  for (const name of ['astra-auto','vercel-token-pass','team-quota']) {
    fs.cpSync(path.join(source,'.opencode','plugins',name), path.join(dir,name), {recursive:true})
  }
  fs.mkdirSync(path.join(dir,'paired-gate'))
  fs.writeFileSync(path.join(dir,'paired-gate','index.ts'),
    'import { Plugin } from "@opencode/plugin"\nimport { appendFileSync,readFileSync,writeFileSync } from "node:fs"\n' +
    'import { policy,defaultPolicy,inventory,isLoopback } from "../astra-auto/core"\n' +
    (meterRoot?'import {getEncoding} from '+JSON.stringify(tokenizer(meterRoot))+'\nconst bpe=getEncoding("o200k_base"),encode=s=>bpe.encode(s,[],[]).length\n':'const encode=null\n') +
    [measureSystem,measureWire,standardGPT,chatgptGate,reserveRequest,monitor].map(f=>f.toString()).join('\n') + '\nexport default Plugin.define({id:"paired-gate",setup:monitor})\n')
}

function invoke(bin, args, cwd, env) {
  return new Promise((resolve,reject) => {
    const proc = spawn(bin,args,{cwd,env,stdio:['ignore','pipe','ignore']})
    // Node 24 leaves its spawn timeout referenced after ENOENT on macOS.
    const timer=setTimeout(()=>proc.kill('SIGKILL'),180000).unref()
    proc.once('close',()=>clearTimeout(timer))
    let data = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', chunk => {
      data += chunk
      if (data.length > 4_000_000) proc.kill('SIGKILL')
    })
    proc.on('error', () => reject(Error('Could not launch OpenCode')))
    proc.on('close', code => code === 0 ? resolve(data) : reject(Error('OpenCode failed or timed out')))
  })
}

function jsonLines(s) {
  try { return s.split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)) }
  catch { throw Error('Invalid JSONL telemetry') }
}

// Include cached input exactly once. The wire estimate is not a provider bill.
// A signed residual includes framing, host/provider processing and tokenizer drift.
function inputBreakdown(meters,reported){
  const fields=Object.keys(measureWire({},()=>0))
  const sums={}
  for(const key of fields){
    check(meters.every(m=>nat(m?.[key])),'Incomplete numeric input profile')
    sums[key]=total(meters,m=>m[key])
    check(nat(sums[key]),'Unsafe input profile')
  }
  return {...sums,reported,nonUser:reported-sums.user,residual:reported-sums.visible}
}

function measure({stdout, wire, trace, fixed, prior, limit, metered=false}) {
  check(!wire.some(x=>x.denied),'ChatGPT-only route rejected')
  const events = jsonLines(stdout)
  const sessionID = events[0]?.sessionID
  const steps = events.filter(e=>e.type === 'step_finish')
  check(sessionID && (!prior || prior===sessionID) && events.every(e => e.sessionID===sessionID &&
    e.type!=='error' && !e.type?.startsWith('tool')), 'Missing, mixed, failed or tool-bearing session')
  check(steps.length===1 && steps[0].part?.reason==='stop', 'Nonterminal or duplicate root output')
  const text = events.filter(e=>e.type==='text').map(e=>e.part.text).join('')
  const calls = wire.filter(x=>x.request)
  check(calls.length<=limit, 'Call limit exceeded')
  const step = steps[0].part
  if (fixed) {
    check(calls.length===1 && calls[0].request===fixed && wire.length===2 &&
      wire[1].sessionID===sessionID && wire[1].actual===fixed,'Fixed request and assistant model must match')
    trace = [{v:1,sessionID,requests:1,accepted:true,complete:true,attempts:[
      {role:'worker',requested:fixed,actual:fixed,requests:1,tokens:step.tokens,cost:step.cost}
    ]}]
  } else {
    check(wire.length===calls.length,'Unexpected request record')
    check(step.cost===0 && tokenCounts(step.tokens).all===0, 'Unaccounted virtual root usage')
  }
  const row = trace[0]
  check(trace.length===1 && row?.v===1 && row.sessionID===sessionID && row.complete===true &&
    typeof row.accepted==='boolean' && row.requests===calls.length && Array.isArray(row.attempts), 'Missing or incomplete accounting')
  let cursor=0, uncached=0, all=0, cost=0
  const attempts = row.attempts.map(a=>{
    check(['worker','review'].includes(a.role) && nat(a.requests) && validRef(a.requested) &&
      a.requests<=limit && (!a.requests || a.actual===a.requested), 'Unknown route or missing actual model')
    const meters=[]
    const wireEffort={verified:0,unverified:0}
    for(let i=0;i<a.requests;i++){
      const call=calls[cursor++]
      check(call?.request===a.requested, 'Wire count or model mismatch')
      if(metered)meters.push(call.meter)
      const expected=a.requested.split('#')[1]
      if(call.effort==null||!expected)wireEffort.unverified++
      else{
        check(standardGPT(a.requested)&&call.effort===expected,'Wire effort mismatch')
        wireEffort.verified++
      }
    }
    const counts = a.tokens==null && !a.requests ? {uncached:0,all:0,tokens:sumTokens([])} : tokenCounts(a.tokens)
    check(a.requests ? counts.all>0 : !counts.all && !a.cost, 'Inconsistent request usage')
    uncached+=counts.uncached
    all+=counts.all
    // OpenCode can report 0 for models without price metadata or subscriptions.
    const reportedUSD=!a.requests ? 0 : Number.isFinite(a.cost)&&a.cost>0 ? a.cost : null
    cost=cost===null||reportedUSD===null ? null : cost+reportedUSD
    const inputMeter=metered?inputBreakdown(meters,counts.tokens.input+counts.tokens.cacheRead+counts.tokens.cacheWrite):undefined
    return {role:a.role,requested:a.requested,actual:a.actual,requests:a.requests,wireEffort,...counts,reportedUSD,...(metered?{inputMeter}:{})}
  })
  check(!row.accepted || !attempts.length || attempts.some(a=>a.role==='worker'&&a.requests), 'No successful worker request')
  check(cursor===calls.length && nat(all) && (cost===null||Number.isFinite(cost)), 'Mismatched or unsafe totals')
  return {sessionID,text,metrics:{accepted:row.accepted,requests:cursor,attempts,uncached,all,cost,tokens:sumTokens(attempts)}}
}

const tokenKeys=['input','output','reasoning','cacheRead','cacheWrite']
function sumTokens(rows) {
  return Object.fromEntries(tokenKeys.map(k=>{
    const sum=total(rows,r=>r.tokens[k])
    check(nat(sum),'Unsafe token breakdown')
    return [k,sum]
  }))
}

function tokenCounts(t) {
  check([t?.input,t?.output,t?.reasoning,t?.cache?.read,t?.cache?.write].every(nat), 'Incomplete token usage')
  const uncached=t.input+t.output+t.reasoning
  const all=uncached+t.cache.read+t.cache.write
  check(nat(all),'Unsafe token totals')
  return {uncached,all,tokens:{input:t.input,output:t.output,reasoning:t.reasoning,cacheRead:t.cache.read,cacheWrite:t.cache.write}}
}

// Older reports can have only the aggregate counters. Never fill gaps with zero.
function breakdown(rows,requests,uncached,all){
  if(!rows.every(r=>Array.isArray(r.turns)))return {tokens:null,routes:null,wireEffort:null,workerRequests:null,reviewRequests:null}
  const attempts=rows.flatMap(r=>r.turns.flatMap(t=>t.attempts))
  const routes=new Map()
  const wireEffort={verified:0,unverified:0}
  for(const a of attempts){
    check(nat(a.requests)&&['worker','review'].includes(a.role),'Invalid attempt')
    const counts=a.wireEffort??{verified:0,unverified:a.requests}
    check(nat(counts.verified)&&nat(counts.unverified)&&counts.verified+counts.unverified===a.requests,'Invalid wire effort counts')
    wireEffort.verified+=counts.verified
    wireEffort.unverified+=counts.unverified
    if(!a.requests)continue
    check(validRef(a.requested)&&a.actual===a.requested,'Unexpected actual route')
    routes.set(a.actual,(routes.get(a.actual)??0)+a.requests)
  }
  const reviewRequests=total(attempts,a=>a.role==='review'?a.requests:0)
  check(total(attempts,a=>a.requests)===requests,'Inconsistent requests')
  const tokens=attempts.every(a=>a.tokens!=null)?sumTokens(attempts):null
  if(tokens)check(tokens.input+tokens.output+tokens.reasoning===uncached&&
    uncached+tokens.cacheRead+tokens.cacheWrite===all,'Inconsistent category totals')
  const meter=tokens&&requests&&attempts.every(a=>a.inputMeter)?
    {inputMeter:inputBreakdown(attempts.map(a=>a.inputMeter),tokens.input+tokens.cacheRead+tokens.cacheWrite)}:{}
  return {...meter,tokens,routes:Object.fromEntries(routes),wireEffort,reviewRequests,workerRequests:requests-reviewRequests}
}

// Exact two-sided paired sign test (McNemar, conditional on discordant pairs).
// Descriptive only: a hand-built suite is not a random sample of all user requests.
function discordanceP(wins,losses){
  const n=wins+losses
  if(!n)return 1
  let term=2**(-n),p=term
  for(let i=1;i<=Math.min(wins,losses);i++){
    term*= (n-i+1)/i
    p+=term
  }
  return Math.min(1,2*p)
}

function summarize(pairs) {
  const n = pairs.length
  check(n>0 && new Set(pairs.map(p=>p.id)).size===n,'Missing or duplicate pairs')
  const count = fn => pairs.filter(fn).length
  function arm(key) {
    const rows=pairs.map(p=>p[key])
    const passed=count(p=>p[key].pass)
    const latency=rows.map(r=>r.ms).sort((a,b)=>a-b)
    const perPass = value => passed && value!==null ? value/passed : null
    const sum = k => rows.some(r=>r[k]===null)?null:total(rows,r=>r[k])
    const uncached=sum('uncached'),all=sum('all'),cost=sum('cost')
    check(nat(all) && nat(uncached), 'Unsafe arm totals')
    const firstPass=rows.every(r=>Array.isArray(r.turns))?rows.filter(r=>r.pass&&r.turns.every(t=>
      total(t.attempts,a=>a.role==='worker'?a.requests:0)<=1)).length:null
    const requests=sum('requests')
    return {passed,firstPass,rate:passed/n,correct:count(p=>p[key].correct),accepted:count(p=>p[key].accepted),
      requiredReviews:rows.filter(r=>r.reviewRequired).length,
      missingRequiredReview:rows.filter(r=>r.reviewRequired&&!r.reviewObserved).length,
      falseAccepted:rows.filter(r=>r.accepted&&(!r.correct||r.reviewRequired&&!r.reviewObserved)).length,
      falseRejected:rows.filter(r=>!r.accepted&&r.correct).length,
      requests,uncached,all,reportedUSD:cost,totalMs:sum('ms'),...breakdown(rows,requests,uncached,all),
      perPass:{uncached:perPass(uncached),all:perPass(all),reportedUSD:perPass(cost)},
      p50ms:latency[Math.ceil(.50*n)-1],p95ms:latency[Math.ceil(.95*n)-1]}
  }
  const fixed=arm('fixed'),auto=arm('auto')
  const wins=count(p=>p.auto.pass&&!p.fixed.pass), losses=count(p=>!p.auto.pass&&p.fixed.pass)
  const savingPct = k => fixed.perPass[k]>0 && auto.perPass[k]!==null ? 100*(1-auto.perPass[k]/fixed.perPass[k]) : null
  const autoMinusFixed=Object.fromEntries(['totalMs','requests','workerRequests','reviewRequests','uncached','all']
    .map(k=>[k,auto[k]==null||fixed[k]==null?null:auto[k]-fixed[k]]))
  autoMinusFixed.tokens=auto.tokens&&fixed.tokens?Object.fromEntries(tokenKeys.map(k=>[k,auto.tokens[k]-fixed.tokens[k]])):null
  return {n,fixed,auto,wins,losses,ties:n-wins-losses,pairedExactP:discordanceP(wins,losses),qualityDelta: (wins-losses)/n,
    autoMinusFixed,latencyReductionPct:fixed.totalMs>0?100*(1-auto.totalMs/fixed.totalMs):null,
    missingRequiredReview:count(p=>p.auto.reviewRequired&&!p.auto.reviewObserved),
    falseAccepted:count(p=>p.auto.accepted&&(!p.auto.correct||p.auto.reviewRequired&&!p.auto.reviewObserved)),falseRejected:count(p=>!p.auto.accepted&&p.auto.correct),
    savingPctPerPass:{uncached:savingPct('uncached'),all:savingPct('all'),reportedUSD:savingPct('reportedUSD')}}
}

// A second effort level on the same model cannot satisfy a required review.
// The trace proves a distinct request, not the independence of the weights.
function modelIdentity(ref){
  return require('../package/project/.opencode/plugins/astra-auto/core.ts').upstream(ref.split('#')[0])
}

function hasReviewer(turn){
  const sends=turn.attempts.filter(a=>a.requests)
  if(!sends.every(a=>nat(a.requests)&&validRef(a.actual)&&a.requested===a.actual))return false
  const reviewer=sends.at(-1),worker=sends.at(-2)
  // A participant in an earlier branch of this answer is not independent
  // merely because another worker integrated the final draft.
  return reviewer?.role==='review'&&worker?.role==='worker'&&
    sends.every(a=>a.role!=='worker'||modelIdentity(a.actual)!==modelIdentity(reviewer.actual))
}

// Use the controller's rubric on the fixed baseline too. A checklist cannot
// be certified with a bare "pass", and blind recomputation must hide the draft.
function fixedReviewPlan(material,answer){
  const core=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const {briefChecks}=require('../package/project/.opencode/plugins/astra-auto/parallel.ts')
  const task=core.analyse(material.filter(m=>m.role==='user'))
  const points=briefChecks(task,core.siteReviewPoints(task,core.requirements(material)),false)
  const focus=core.meritDomain(task)
  const blind=!points.length&&!task.tools?
    task.strict==='json'?core.emptyContainer(answer):core.calculationTarget(task,answer):undefined
  if(blind)return {prompt:core.independentPrompt(material),approve:text=>core.confirmsResult(text,blind)}
  return {prompt:core.reviewPrompt(material,answer,undefined,points,focus),
    approve:text=>core.reviewVerdict(text,points.length,focus?answer:undefined)}
}

// Keep the answer being graded separate from the verdict. The additional
// process gets its own session but belongs to the last turn for all metrics.
function attachReview(worker,review,approved){
  check(review.requests===1&&review.attempts.length===1,'Expected a single fixed review')
  const attempts=[...worker.attempts,{...review.attempts[0],role:'review'}]
  const combined={...worker,attempts,accepted:worker.accepted&&review.accepted&&approved,
    reviewApproved:approved,requests:worker.requests+review.requests,tokens:sumTokens(attempts),
    uncached:worker.uncached+review.uncached,all:worker.all+review.all,
    cost:worker.cost===null||review.cost===null?null:worker.cost+review.cost}
  check(hasReviewer(combined),'Review must follow the worker on another model')
  return combined
}

// A saved percentage or a summary alone cannot certify savings. Rebuild both
// comparisons from the same paired observations. Never replay any prompts.
function reconcilePairs(report){
  const baselines=[report.fixed,report.secondFixed]
  if(![...baselines,report.reviewer].every(validRef)||
    new Set([...baselines,report.reviewer].map(modelIdentity)).size!==3)return false
  const {pairs,turns,maxRequests,requestCeiling,requiredReviewTasks,allowedRoutes}=report
  if(allowedRoutes!==undefined&&(!report.chatgptOnly||!Array.isArray(allowedRoutes)||
    !allowedRoutes.every(s=>validRef(s)&&standardGPT(s)&&s.includes('#'))||
    ![...baselines,report.reviewer].every(ref=>allowedRoutes.includes(ref))))return false
  if(!nat(turns)||!nat(requiredReviewTasks)||!nat(maxRequests)||!maxRequests||maxRequests>24||
     !nat(requestCeiling)||requestCeiling!==turns*(2+maxRequests)+2*requiredReviewTasks||
     !nat(report.totalGenerationRequests)||report.totalGenerationRequests>requestCeiling)return false
  let sent=0,nTurns=0
  for(const p of pairs){
    if(!Array.isArray(p.auto.turns)||!p.auto.turns.length)return false
    nTurns+=p.auto.turns.length
    for(const key of ['fixed','secondFixed','auto']){
      const arm=p[key],base=key!=='auto'
      if(!Array.isArray(arm.turns)||arm.turns.length!==p.auto.turns.length||
        typeof arm.reviewRequired!=='boolean'||arm.reviewRequired!==p.auto.reviewRequired)return false
      for(const [index,t] of arm.turns.entries()){
        const review=arm.reviewRequired&&index===arm.turns.length-1
        if(typeof t.correct!=='boolean'||typeof t.accepted!=='boolean'||!nat(t.requests)||
          !Array.isArray(t.attempts)||t.requests!==total(t.attempts,a=>a.requests))return false
        if(base){
          if(t.attempts.length!==1+Number(review)||
            t.attempts[0].role!=='worker'||t.attempts[0].actual!==report[key]||
            t.attempts.some(a=>a.requests!==1)||
            (review?(t.attempts[1].actual!==report.reviewer||t.accepted!==t.reviewApproved):!t.accepted))return false
        }else if(t.requests>maxRequests||!t.requests&&t.accepted&&t.localExact!==true)return false
        if(review&&!hasReviewer(t))return false
        if(t.requests&&t.accepted&&!t.attempts.some(a=>a.role==='worker'&&a.requests))return false
        for(const a of t.attempts){
          const u=a.tokens
          if(!tokenKeys.every(k=>nat(u?.[k]))||a.uncached!==u.input+u.output+u.reasoning||
            a.all!==a.uncached+u.cacheRead+u.cacheWrite||!!a.requests!==(a.all>0)||
            a.requests&&(!u.output||!(u.input+u.cacheRead+u.cacheWrite))||
            allowedRoutes&&a.requests&&!allowedRoutes.includes(a.actual)||
            report.chatgptOnly&&a.requests&&(!standardGPT(a.actual)||!a.actual.includes('#')))return false
        }
        if(!isDeepStrictEqual(sumTokens(t.attempts),t.tokens)||
          t.uncached!==total(t.attempts,a=>a.uncached)||t.all!==total(t.attempts,a=>a.all))return false
        sent+=t.requests
      }
      if(arm.correct!==arm.turns.every(t=>t.correct)||arm.accepted!==arm.turns.every(t=>t.accepted)||
         arm.pass!==(arm.correct&&arm.accepted)||arm.reviewObserved!==(arm.reviewRequired?true:null)||
         !isDeepStrictEqual(sumTokens(arm.turns),arm.tokens)||
         ['requests','all','uncached'].some(k=>arm[k]!==total(arm.turns,t=>t[k])))return false
    }
  }
  const other=pairs.map(p=>({id:p.id,kind:p.kind,fixed:p.secondFixed,auto:p.auto}))
  return nTurns===turns&&sent===report.totalGenerationRequests&&
    isDeepStrictEqual(summarize(pairs),report.summary)&&isDeepStrictEqual(summarize(other),report.vsSecondFixed)
}

// A sample decision only. Exact integer comparison avoids rounding 19.999% up.
// Each side pays for every request, including rejected tasks and reviews.
function assessTarget(report){
  const result={thresholdPct:20,scope:'sample-only',comparable:false,met:null}
  const unavailable=reason=>({...result,reason})
  try{
    const {summary:a,vsSecondFixed:b,requiredReviewTasks:required}=report
    if(report.complete!==true||!a||!b||a.n!==report.limit||b.n!==report.limit||report.pairs.length!==report.limit)
      return unavailable('incomplete-or-single-baseline')
    const arms=[a.fixed,b.fixed,a.auto]
    if(report.equalReview!==true||arms.some(r=>r.requiredReviews!==required||r.missingRequiredReview))
      return unavailable('unmatched-or-missing-review')
    if(arms.some(r=>!r.tokens||!r.wireEffort||r.wireEffort.verified+r.wireEffort.unverified!==r.requests||
      report.chatgptOnly&&r.wireEffort.unverified))return unavailable('incomplete-telemetry')
    if(arms.some(r=>!r.passed)||!a.fixed.uncached||!b.fixed.uncached)return unavailable('undefined-cost-per-pass')
    if(!reconcilePairs(report))return unavailable('inconsistent-or-incomplete-pairs')
    const qualityPreserved=a.auto.passed===report.limit&&!a.losses&&!b.losses&&!a.auto.falseAccepted&&!a.auto.falseRejected&&
      report.pairs.every(p=>p.auto.turns.every((t,i)=>t.correct||
        (!p.fixed.turns[i].correct&&!p.secondFixed.turns[i].correct)))
    const against=s=>{
      const meets=k=>5n*BigInt(s.auto[k])*BigInt(s.fixed.passed)<=4n*BigInt(s.fixed[k])*BigInt(s.auto.passed)
      return {all:meets('all'),uncached:meets('uncached')}
    }
    const fixed=against(a),secondFixed=against(b)
    return {...result,comparable:true,qualityPreserved,fixed,secondFixed,
      met:qualityPreserved&&fixed.all&&fixed.uncached&&secondFixed.all&&secondFixed.uncached}
  }catch{return unavailable('inconsistent-or-incomplete-pairs')}
}

// Split by the entire Auto task. An admission refusal is never a local success.
function executionSplit(pairs){
  const buckets=new Map()
  for(const p of pairs){
    const model=p.auto.turns.filter(t=>t.requests>0).length
    const local=p.auto.turns.filter(t=>!t.requests&&t.accepted&&!t.attempts.length).length
    const key=model+local!==p.auto.turns.length?'incomplete':!model?'localOnly':!local?'modelOnly':'mixed'
    if(!buckets.has(key))buckets.set(key,[])
    buckets.get(key).push(p)
  }
  return Object.fromEntries([...buckets].map(([key,rows])=>[key,summarize(rows)]))
}

// Rotate each method through the first position and reverse the direction
// every three tasks. One Auto run serves both comparisons.
function runOrder(index,triple){
  if(!triple)return index%2?['auto','fixed']:['fixed','auto']
  const order=['fixed','secondFixed','auto']
  const first=index%3
  const rest=[order[(first+1)%3],order[(first+2)%3]]
  return [order[first],...(index%6>=3?rest.reverse():rest)]
}

async function benchmark({fixed,secondFixed,reviewer,equalReview=false,ceiling,seed=randomBytes(4).readUInt32LE(),offset=0,limit,maxRequests=8,run=false,
  authorize=false,chatgptOnly=false,allowedRoutes,meterRoot,operations=false,workload=false,out,env=process.env,bin=env.OPENCODE_BIN||'opencode',suite,challenge=false,progress,onSyntheticAnswer}={}) {
  check(typeof operations==='boolean'&&!(operations&&(challenge||suite)),'Choose only one suite')
  check(typeof challenge==='boolean'&&!(challenge&&suite),'Do not override the challenge suite')
  check(typeof workload==='boolean'&&!(workload&&(suite||challenge||operations)),'Choose only one suite')
  const suiteName=suite?'custom':workload?'workload':operations?'operations':challenge?'review-challenge':'blind-suite'
  suite??=workload?require('./workload-suite.cjs'):operations?require('./operations.cjs'):challenge?require('./review-challenge.cjs'):require('./blind-suite.cjs')
  const triple=secondFixed!==undefined
  if(triple)check(validRef(fixed)&&validRef(secondFixed)&&fixed!==secondFixed,'--second-fixed needs two distinct fixed refs')
  const baselines=triple?[fixed,secondFixed]:[fixed]
  check(typeof equalReview==='boolean'&&(!equalReview?reviewer===undefined:
    validRef(reviewer)&&baselines.every(r=>validRef(r)&&modelIdentity(r)!==modelIdentity(reviewer))),
    'Use --equal-review with a --reviewer distinct from each fixed model')
  check(typeof chatgptOnly==='boolean'&&(!chatgptOnly||baselines.every(standardGPT)&&(!equalReview||standardGPT(reviewer))),
    '--chatgpt-only needs standard OpenAI routes')
  if(allowedRoutes!==undefined){
    check(chatgptOnly&&Array.isArray(allowedRoutes)&&allowedRoutes.every(s=>validRef(s)&&standardGPT(s)&&s.includes('#'))&&
      baselines.every(s=>allowedRoutes.includes(s))&&(!equalReview||allowedRoutes.includes(reviewer)),'Routes outside prepared catalog')
    allowedRoutes=Object.freeze([...new Set(allowedRoutes)].sort())
  }
  check(nat(seed)&&seed<=0xffffffff,'Use a 32-bit unsigned seed')
  check(nat(maxRequests)&&maxRequests>=1&&maxRequests<=24,'--max-requests 1–24 per Auto turn')
  // The independent suite already balances each block. Preserve its order.
  const tasks=suite.generate(seed)
  const firstAnswers=challenge||workload&&typeof suite.gradeTurn!=='function'?suite.initialAnswers(seed):null
  check(nat(offset)&&offset<tasks.length,'Invalid --offset')
  if (!run && limit===undefined) limit=tasks.length-offset
  check(nat(limit)&&limit>0&&limit<=tasks.length-offset,'Choose an explicit --limit between 1 and '+(tasks.length-offset))
  const chosen=tasks.slice(offset,offset+limit)
  check(new Set(chosen.map(t=>t.id)).size===limit && chosen.every(t=>t.turns?.length&&t.turns.every(s=>typeof s==='string'&&s.trim()&&!s.startsWith('-'))),'Invalid task suite')
  const turns=total(chosen,t=>t.turns.length)
  const requiredReviewTasks=chosen.filter(t=>t.requireReview===true).length
  const fixedReviewCeiling=equalReview?requiredReviewTasks*baselines.length:0
  check(!fixedReviewCeiling||maxRequests>=2,'--equal-review needs at least two Auto calls per required turn')
  const requestCeiling=turns*(baselines.length+maxRequests)+fixedReviewCeiling
  if(ceiling!==undefined)check(nat(ceiling)&&requestCeiling<=ceiling,'Plan exceeds --ceiling. Reduce task count or per-turn limit.')
  const harnessVersion=fs.readFileSync(path.resolve(__dirname,'../VERSION'),'utf8').trim()
  if(meterRoot!==undefined)tokenizer(meterRoot)
  const plan={harnessVersion,meter:meterRoot?"js-tiktoken@1.0.21/o200k_base":null,suite:suiteName,seed,offset,limit,turns,fixed,...(triple?{secondFixed}:{}),auto:autoModel,chatgptOnly,maxRequests,requestCeiling,
    ...(allowedRoutes?{allowedRoutes}:{}),equalReview,...(equalReview?{reviewer}:{}),requiredReviewTasks,fixedReviewCeiling,
    families:[...new Set(chosen.map(t=>t.kind))],suiteHash:createHash('sha256').update(JSON.stringify(chosen)).digest('hex')}
  if(!run)return {dryRun:true,...plan}
  check(run===true && authorize===true && validRef(fixed),'Specify --fixed provider/model#variant and --authorize-subscription-calls')
  // Reserve the path exclusively, then publish complete JSON checkpoints by
  // same-directory rename. A hard exit cannot truncate the previous snapshot.
  if(out)fs.closeSync(fs.openSync(out,'wx',0o600))
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'astra-pair-'))
  const project=path.join(root,'project')
  const pairs=[],sessions=new Set()
  const report={...plan,complete:false,pairs}
  const write=()=>{
    if(!out)return
    const next=out+'.'+randomBytes(12).toString('hex')+'.tmp'
    fs.writeFileSync(next,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600,flush:true})
    try{fs.renameSync(next,out)}finally{fs.rmSync(next,{force:true})}
  }
  try {
    write()
    fs.mkdirSync(project)
    setup(project,meterRoot)
    const policyFile=path.join(env.XDG_CONFIG_HOME||path.join(env.HOME||os.homedir(),'.config'),'opencode','astra-auto-policy.json')
    const snapshot=()=>fs.existsSync(policyFile)?fs.readFileSync(policyFile,'utf8'):null
    const original=snapshot()
    let policy
    try { policy=JSON.parse(original??'{}') } catch { throw Error('Invalid Astra policy') }
    const maxOutput=policy.maxOutput??4096
    check(nat(maxOutput)&&maxOutput>=256&&maxOutput<=16384,'Invalid maxOutput')
    const core=equalReview?require('../package/project/.opencode/plugins/astra-auto/core.ts'):null
    if(fixedReviewCeiling){
      check(typeof core.reviewPrompt==='function'&&typeof core.reviewVerdict==='function','Missing review implementation')
      const settings=original===null?core.defaultPolicy:core.policy(policy)
      check(settings.maxRequests>=2,'Policy ceiling does not allow the required review')
      // The fixed reviewer sees all synthetic turns, including earlier topics.
      if(baselines.some(r=>r.split('/')[0]!==reviewer.split('/')[0]))
        check(settings.crossProviderReview&&chosen.filter(t=>t.requireReview).every(t=>
          t.turns.every(text=>!core.analyse([{text}]).risk)),'Cross-provider review is not authorized')
    }
    for(const [index,task] of chosen.entries()){
      const pair={id:task.id,kind:task.kind}
      for(const key of runOrder(index+offset,triple)){
        const route=key==='auto'?null:key==='secondFixed'?secondFixed:fixed
        const isFixed=route!==null,reviewRequired=task.requireReview===true&&(!isFixed||equalReview)
        const start=Date.now(), metrics=[], material=[]
        async function send(prompt,model,prior,reviewOf=''){
          const cap=model?1:maxRequests
          const trace=path.join(root,randomBytes(12).toString('hex')+'.jsonl')
          const wire=trace+'.wire'
          for(const file of [trace,wire])fs.writeFileSync(file,'',{flag:'wx',mode:0o600})
          const args=['run','--standalone','--format','json','--archived','--title','Synthetic test','--agent',model?'astra-benchmark':'astra-auto',
            '--model',model??autoModel,...(prior?['--session',prior]:[]),prompt]
          check(snapshot()===original,'Policy changed during the benchmark')
          // Never infer that an interrupted request was free. Save its upper
          // bound before spawning, including the extra fixed-review process.
          report.pending.inFlightLimit=cap
          write()
          const stdout=await invoke(bin,args,project,{...env,ASTRA_PAIR_LOG:wire,ASTRA_PAIR_ROUTES:allowedRoutes?JSON.stringify(allowedRoutes):'',ASTRA_PAIR_FIXED:model??'',ASTRA_PAIR_REVIEW_OF:reviewOf,
            ASTRA_PAIR_POLICY:original?path.resolve(policyFile):'',ASTRA_PAIR_CHATGPT_ONLY:chatgptOnly?'1':'0',
            ASTRA_PAIR_LIMIT:String(cap),ASTRA_PAIR_OUTPUT:String(maxOutput),ASTRA_BENCH_TRACE:model?'':trace})
          const measured=measure({stdout,prior,limit:cap,fixed:model,metered:!!meterRoot,
            wire:jsonLines(fs.readFileSync(wire,'utf8')),trace:jsonLines(fs.readFileSync(trace,'utf8'))})
          if(allowedRoutes)check(measured.metrics.attempts.every(a=>!a.requests||allowedRoutes.includes(a.actual)),
            'Route outside prepared catalog')
          if(!prior){
            check(!sessions.has(measured.sessionID),'Unexpected session reuse')
            sessions.add(measured.sessionID)
          }
          return measured
        }
        let sessionID, answer
        for(const prompt of task.turns){
          report.pending={...pair,arm:key,turn:metrics.length+1,finishedTurns:metrics}
          const measured=await send(prompt,route,sessionID)
          sessionID=measured.sessionID
          answer=measured.text
          if(!isFixed&&!measured.metrics.requests&&measured.metrics.accepted){
            const request=task.turns.slice(0,metrics.length+1).map(text=>({text}))
            const local=require('../package/project/.opencode/plugins/astra-auto/core.ts').analyse(request)
            measured.metrics.localExact=!local.tools&&!local.independent&&local.expected===answer.trim()
          }
          if(typeof suite.gradeTurn==='function'){
            measured.metrics.correct=suite.gradeTurn(task,metrics.length,answer)===true
          }else if(metrics.length===task.turns.length-1){
            measured.metrics.correct=suite.grade(task,answer)===true
          }else if(firstAnswers){
            const expected=firstAnswers.get(task.id)
            check(expected!==undefined&&task.turns.length===2,'Missing intermediate grading key')
            measured.metrics.correct=suite.grade({expected},answer)===true
          }
          metrics.push(measured.metrics)
          delete report.pending.inFlightLimit
          if(isFixed&&reviewRequired){
            material.push({role:'user',text:prompt})
            if(metrics.length<task.turns.length)material.push({role:'assistant',text:answer})
          }
        }
        if(isFixed&&reviewRequired){
          report.pending.phase='review'
          const review=fixedReviewPlan(material,answer)
          const opinion=await send(review.prompt,reviewer,undefined,route)
          metrics[metrics.length-1]=attachReview(metrics.at(-1),opinion.metrics,review.approve(opinion.text))
          delete report.pending.inFlightLimit
        }
        const correct=metrics.every(m=>m.correct!==false)&&
          (typeof suite.gradeTurn!=='function'||suite.grade(task,answer)===true),accepted=metrics.every(m=>m.accepted)
        const reviewObserved=reviewRequired?hasReviewer(metrics.at(-1)):null
        // Optional isolated human ballot. Never include the answer in usage reports.
        if(onSyntheticAnswer&&suiteName==='custom')onSyntheticAnswer(task.id,key,answer)
        pair[key]={pass:correct&&accepted&&(!reviewRequired||reviewObserved),correct,accepted,
          reviewRequired,reviewObserved,ms:Date.now()-start,requests:total(metrics,m=>m.requests),
          uncached:total(metrics,m=>m.uncached),all:total(metrics,m=>m.all),tokens:sumTokens(metrics),
          cost:metrics.some(m=>m.cost===null)?null:total(metrics,m=>m.cost),turns:metrics}
      }
      pairs.push(pair)
      delete report.pending
      write()
      progress?.(pairs.length,limit)
    }
    report.summary=summarize(pairs)
    report.byExecution=executionSplit(pairs)
    report.byKind=Object.fromEntries(plan.families.map(kind=>[kind,summarize(pairs.filter(t=>t.kind===kind))]))
    if(triple){
      const other=pairs.map(p=>({id:p.id,kind:p.kind,fixed:p.secondFixed,auto:p.auto}))
      report.vsSecondFixed=summarize(other)
      report.byExecutionVsSecondFixed=executionSplit(other)
      report.byKindVsSecondFixed=Object.fromEntries(plan.families.map(kind=>[kind,summarize(other.filter(t=>t.kind===kind))]))
    }
    report.totalGenerationRequests=report.summary.fixed.requests+report.summary.auto.requests+(report.vsSecondFixed?.fixed.requests??0)
    check(report.totalGenerationRequests<=requestCeiling,'Total request count exceeds plan')
    report.complete=true
    report.target20=assessTarget(report)
    write()
    return report
  } catch(e) {
    if(report.pending){
      write()
      const {id,arm,turn}=report.pending
      throw Error([id,arm,'turn',turn,e.message].join(' '))
    }
    throw e
  } finally {
    fs.rmSync(root,{recursive:true,force:true})
  }
}

async function cli() {
  const {values:v}=parseArgs({options:{
    fixed:{type:'string'},'second-fixed':{type:'string'},reviewer:{type:'string'},'equal-review':{type:'boolean'},ceiling:{type:'string'},seed:{type:'string'},offset:{type:'string'},limit:{type:'string'},out:{type:'string'},run:{type:'boolean'},
    'dry-run':{type:'boolean'},'authorize-subscription-calls':{type:'boolean'},'max-requests':{type:'string'},'chatgpt-only':{type:'boolean'},challenge:{type:'boolean'},operations:{type:'boolean'},workload:{type:'boolean'},'meter-root':{type:'string'}
  }})
  check(!v.run||(!v['dry-run']&&v.out),'Use --run with a new --out path, never with --dry-run')
  const num=s=>s===undefined?undefined:Number(s)
  const r=await benchmark({fixed:v.fixed,secondFixed:v['second-fixed'],equalReview:v['equal-review'],reviewer:v.reviewer,ceiling:num(v.ceiling),seed:num(v.seed),offset:num(v.offset),limit:num(v.limit),maxRequests:num(v['max-requests']),
    run:v.run,authorize:v['authorize-subscription-calls'],chatgptOnly:v['chatgpt-only'],challenge:v.challenge,operations:v.operations,workload:v.workload,meterRoot:v['meter-root'],out:v.out,progress:(n,total)=>console.error(n+'/'+total)})
  console.log(JSON.stringify(r.dryRun?r:{suite:r.suite,seed:r.seed,complete:r.complete,target20:r.target20,summary:r.summary,byKind:r.byKind,vsSecondFixed:r.vsSecondFixed,totalGenerationRequests:r.totalGenerationRequests},null,2))
}

module.exports={standardGPT,reserveRequest,benchmark,fixedReviewPlan,measure,inputBreakdown,summarize,chatgptGate,runOrder,hasReviewer,executionSplit,assessTarget}
if(require.main===module)cli().catch(e=>{console.error(e.message);process.exitCode=1})

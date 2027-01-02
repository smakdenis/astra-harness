'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {check}=require('../tools/check-astra-install.cjs')
const {install,roots}=require('../package/install-transaction.cjs')
test('offline inspection detects a stale quota guard, missing pass hook and controller drift without disclosing settings',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-inspect-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const project=path.join(dir,'sandbox'),config=path.join(dir,'profile')
  install(roots(project,config))
  const ok=check(project,config)
  assert.deepEqual(ok.issues,[])
  assert.equal(ok.version,require('../package/project/.opencode/plugins/astra-auto/core.ts').VERSION)
  assert.ok(ok.checkedFiles>=26)
  fs.appendFileSync(path.join(config,'plugins/team-quota/policy.ts'),'\n// stale guard')
  fs.unlinkSync(path.join(project,'.opencode/plugins/vercel-token-pass/index.ts'))
  const target=path.join(project,'opencode.jsonc')
  const settings=JSON.parse(fs.readFileSync(target))
  settings.providers['astra-auto'].settings.baseURL='https://invalid.example/v1'
  settings.providers['astra-auto'].settings.apiKey='PRIVATE-MARKER'
  settings.agents['astra-worker'].permissions.push({action:'subagent',resource:'*',effect:'allow'})
  settings.agents['astra-auto'].steps=3
  fs.writeFileSync(target,JSON.stringify(settings))
  const bad=check(project,config)
  assert.deepEqual(bad.issues.sort(),['project:check-astra-worker','project:check-controller-model',
    'project:check-controller-transport','project:missing-or-unreadable:vercel-token-pass/index.ts',
    'global:outdated:team-quota/policy.ts'].sort())
  assert.equal(bad.checkedFiles,ok.checkedFiles-2)
  assert.doesNotMatch(JSON.stringify(bad),/PRIVATE-MARKER|invalid\.example/)
  assert.equal(fs.readFileSync(target,'utf8'),JSON.stringify(settings))
})

test('a valid budget-only policy can close every route, unlike absent settings or a project-scoped plan',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-policy-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const project=path.join(dir,'sandbox'),config=path.join(dir,'profile')
  install(roots(project,config))
  const policyFile=path.join(config,'astra-auto-policy.json')
  const {policy,defaultPolicy}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const {inspect}=require('../package/project/.opencode/plugins/astra-auto/catalog.ts')
  const pool=async p=>(await inspect({models:[{id:'gpt-6.1-terra',providerID:'openai',enabled:true,
      capabilities:{input:['text'],output:['text']},limit:{context:128000,output:8192}}],
    providers:[{id:'openai'}],connection:async()=>({type:'credential',method:'oauth'}),
    quota:async()=>{},cooldown:new Map()},p,true)).pool.length
  assert.equal(await pool(defaultPolicy),1)
  assert.equal(check(project,config).access.status,'requires-catalog')
  for(const data of [{},{maxRequests:4},{discover:false},{planProjects:{vercel:[dir]}},
    {allowModels:['test/private-id'],disabledModels:['test/private-id']}]){
    const raw=JSON.stringify(data)
    fs.writeFileSync(policyFile,raw)
    const result=check(project,config)
    assert.equal(await pool(policy(data,fs.realpathSync.native(project))),0)
    assert.deepEqual(result.issues,[])
    assert.equal(result.access.status,'blocked-by-policy')
    assert.doesNotMatch(JSON.stringify(result),/private-id|astra-policy-/)
    assert.equal(fs.readFileSync(policyFile,'utf8'),raw)
  }
  for(const data of [{discover:true},{providers:['local']},{localProviders:['local']},{allowModels:['test/other']},
    {connected:true},{planProjects:{vercel:[fs.realpathSync.native(project)]}}]){
    fs.writeFileSync(policyFile,JSON.stringify(data))
    assert.equal(check(project,config).access.status,'requires-catalog')
  }
})

test('compare an explicit local report with the inspected version, project and routing status without copying its contents',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-runtime-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const project=path.join(dir,'sandbox'),config=path.join(dir,'profile')
  install(roots(project,config))
  const {spawnSync}=require('node:child_process')
  const projectShape=require('node:crypto').createHash('sha256').update(await fs.promises.realpath(project)).digest('hex').slice(0,24)
  const profileShape=require('node:crypto').createHash('sha256').update(await fs.promises.realpath(config)).digest('hex').slice(0,24)
  const valid={profileShape,version:check(project,config).version,mode:'route-health',requests:0,status:'planned',projectShape,private:'DO-NOT-ECHO'}
  for(const [delta,issue] of [[{},null],[{status:'limited'},null],[{status:'blocked'},'routes-blocked'],
    [{version:'1.0.0'},'version-mismatch'],[{projectShape:'a'.repeat(24)},'project-mismatch'],
    [{profileShape:'b'.repeat(24)},'profile-mismatch'],[{projectShape:undefined},'unconfirmed'],[{mode:'stats'},'unconfirmed'],[{requests:1},'unconfirmed'],
    [{status:'unknown'},'unconfirmed'],['malformed','unconfirmed']]){
    const input=typeof delta==='string'?delta:JSON.stringify({...valid,...delta})
    const call=spawnSync(process.execPath,[require.resolve('../tools/check-astra-install.cjs'),project,config,'--runtime'],{input,encoding:'utf8'})
    assert.equal(call.status,issue?1:0,call.stdout+call.stderr)
    const report=JSON.parse(call.stdout)
    assert.deepEqual(report.issues,issue?['runtime:'+issue]:[])
    assert.doesNotMatch(call.stdout,/DO-NOT-ECHO|astra-runtime-/)
    assert(!call.stdout.includes(projectShape)&&!call.stdout.includes(profileShape))
  }
})

test('doctor retries cold read-only RPC, filters provider data, and refuses a malformed host reply',async t=>{
  const {doctor}=require('../tools/astra-doctor.cjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-rpc-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const project=path.join(dir,'test + project'),config=path.join(dir,'config')
  install(roots(project,config))
  const shape=x=>require('node:crypto').createHash('sha256').update(fs.realpathSync.native(x)).digest('hex').slice(0,24)
  const info={mode:'route-health',version:check(project,config).version,status:'limited',requests:0,models:3,
    projectShape:shape(project),profileShape:shape(config),hint:'private-data',excluded:{cooldown:7,'private-data':1}}
  const reply={status:0,stdout:JSON.stringify({output:{report:JSON.stringify(info)}})}
  const calls=[]
  const report=await doctor(project,config,(_,argv)=>{
    calls.push(argv)
    if(calls.length===1)return {status:1,stdout:'{"type":"rpc.unavailable"}'}
    if(calls.length===3)return {status:0,stdout:JSON.stringify({output:{report:JSON.stringify({
      ...info,status:'blocked',models:0,enabled:0,excluded:{},code:'NO_MODELS'})}})}
    return reply
  },async()=>{})
  assert.deepEqual(report.issues,[])
  assert.equal(report.runtime.status,'limited')
  assert.deepEqual(report.runtime.excluded,{cooldown:7})
  assert(!JSON.stringify(report).includes('private-data'))
  assert.deepEqual(calls.map(a=>a.slice(0,2)),[['api','POST'],['api','GET'],['api','POST'],['api','POST']])
  assert.equal(calls[0][2],'/api/rpc/astra-health/check?location%5Bdirectory%5D='+encodeURIComponent(fs.realpathSync.native(project)))
  assert.deepEqual(calls[0],calls[2])
  const bad=await doctor(project,config,()=>({status:1,stdout:'private-data'}))
  assert.deepEqual(bad.issues,['runtime:unconfirmed'])
  assert(!JSON.stringify(bad).includes('private-data'))
})

'use strict'
// Use a separate service and profile. The RPC never submits a chat prompt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const {DatabaseSync}=require('node:sqlite')
const {roots,install}=require('../package/install-transaction.cjs')
const bin=process.env.OPENCODE_BIN
assert(bin&&path.isAbsolute(bin))
const root=fs.mkdtempSync(path.join(os.tmpdir(),'astra-doctor-'))
const config=path.join(root,'config','opencode'),project=path.join(root,'lab + пример')
const env={PATH:process.env.PATH,HOME:root,USERPROFILE:root,XDG_CONFIG_HOME:path.dirname(config),XDG_DATA_HOME:path.join(root,'data'),
  XDG_STATE_HOME:path.join(root,'state'),XDG_CACHE_HOME:path.join(root,'cache'),OPENCODE_BIN:bin,OPENCODE_DISABLE_MODELS_FETCH:'1',
  OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
const opts={cwd:project,env,timeout:60000,encoding:'utf8'}
try{
  install(roots(project,config))
  const policy=path.join(config,'astra-auto-policy.json')
  fs.writeFileSync(policy,'{"maxRequests":4}')
  const run=()=>spawnSync(process.execPath,[path.join(__dirname,'../tools/astra-doctor.cjs'),project,config],opts)
  const first=run()
  assert.equal(first.status,1,first.stdout+first.stderr)
  const report=JSON.parse(first.stdout)
  assert.deepEqual(report.issues,['runtime:routes-blocked'],first.stdout)
  assert.equal(report.runtime.code,'POLICY_CLOSED')
  assert.equal(report.runtime.requests,0)
  assert.equal(report.access.status,'blocked-by-policy')
  assert.equal(fs.readFileSync(policy,'utf8'),'{"maxRequests":4}')
  assert(!first.stdout.includes(root))
  const db=new DatabaseSync(path.join(env.XDG_DATA_HOME,'opencode','opencode.db'),{readOnly:true})
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM session_v2').get().n,0)}finally{db.close()}
  console.log('RC24_DOCTOR_OK cold service, same project and profile, policy blocked, zero chats')
}finally{
  spawnSync(bin,['service','stop'],opts)
  fs.rmSync(root,{force:true,recursive:true})
}

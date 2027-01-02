'use strict'
// Project-specific consent is kept in user config, outside the project. A
// repository cannot silently grant itself access to another provider.
const {parseArgs}=require('node:util')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {randomUUID}=require('node:crypto')
const {defaultPolicy,policy}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
function enable({project,plan,configDir,apply=false}){
  if(!project||!path.isAbsolute(project)||!['vercel','xiaomi-token-plan-sgp'].includes(plan))
    throw Error('Supply --project /absolute/path --plan vercel or --plan xiaomi-token-plan-sgp')
  const directory=fs.realpathSync(project)
  if(!fs.statSync(directory).isDirectory())throw Error('Project must be a directory')
  const dir=fs.realpathSync(configDir??path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode'))
  const file=path.join(dir,'astra-auto-policy.json')
  function read(){
    const st=fs.lstatSync(file,{throwIfNoEntry:false})
    if(!st)return null
    if(!st.isFile()||st.nlink!==1||st.size>262144)throw Error('Expected a regular private policy file')
    return fs.readFileSync(file,'utf8')
  }
  const old=read()
  const raw=old===null?structuredClone(defaultPolicy):JSON.parse(old.replace(/^\uFEFF/,""))
  const before=policy(raw,directory)
  const result={directory,plan,file,applied:false,alreadyAllowed:!!(before.plans?.includes(plan)||before.providers.includes(plan)||before.connected)}
  if(result.alreadyAllowed)return result
  raw.planProjects??={}
  raw.planProjects[plan]=[...(raw.planProjects[plan]??[]),directory]
  if(!policy(raw,directory).plans?.includes(plan))throw Error('Plan not selected')
  if(!apply)return result
  const next=JSON.stringify(raw,null,2)+'\n'
  const tmp=file+'.'+randomUUID()+'.tmp'
  const backup=old===null?null:file+'.'+randomUUID()+'.bak'
  const options={flag:'wx',mode:0o600}
  if(backup)fs.writeFileSync(backup,old,options)
  fs.writeFileSync(tmp,next,options)
  try{
    if(read()!==old)throw Error('Policy changed concurrently')
    if(old===null)fs.linkSync(tmp,file)
    else fs.renameSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
  if(read()!==next)throw Error('Policy readback failed')
  return {...result,applied:true,backup}
}
module.exports={enable}
if(require.main===module){
  const {values:v}=parseArgs({options:{project:{type:'string'},plan:{type:'string'},'config-dir':{type:'string'},apply:{type:'boolean'}}})
  console.log(JSON.stringify(enable({project:v.project,plan:v.plan,configDir:v['config-dir'],apply:v.apply}),null,2))
}

'use strict'
// OpenCode reload is server-wide. Inspect every loaded location, including
// non-Astra sessions. Never reply to forms, approve permissions or interrupt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawnSync}=require('node:child_process')
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const unavailable=()=>{throw Error('OpenCode state unavailable. Update deferred.')}
function checkIdle(api){
  const active=()=>{
    const data=api('/api/session/active')?.data
    if(!data||typeof data!=='object'||Array.isArray(data))unavailable()
    return !Object.keys(data).length
  }
  if(!active())return
  const loaded=api('/api/debug/location')
  if(!Array.isArray(loaded)||loaded.some(v=>!v||typeof v.directory!=='string'||!path.isAbsolute(v.directory)))unavailable()
  const directories=[...new Set(loaded.map(v=>v.directory))].sort()
  for(const directory of directories){
    for(const endpoint of ['/api/form','/api/permission/request']){
      const response=api(endpoint,directory)
      if(!Array.isArray(response?.data)||response.location?.directory!==directory)unavailable()
      if(response.data.length)return
    }
  }
  return active()?JSON.stringify(directories):undefined
}
async function guard(api,reload,wait=0,pause=delay){
  const deadline=Date.now()+wait*1000
  do{
    const first=checkIdle(api)
    if(first){
      await pause(900)
      if(checkIdle(api)===first){
        if(reload)reload()
        return
      }
    }
    if(Date.now()>=deadline)break
    await pause(2000)
  }while(Date.now()<=deadline)
  throw Error('OpenCode is busy or has a pending request. Update deferred. No sessions interrupted.')
}
async function main(){
  const [mode,project='.',arg,config]=process.argv.slice(2)
  if(!['--check','--reload','--install'].includes(mode))throw Error('Use --check or --reload PROJECT [WAIT_SECONDS].')
  const wait=Number(arg??0)
  if(!Number.isInteger(wait)||wait<0||wait>3600)throw Error('Invalid wait time.')
  const cwd=fs.existsSync(project)?path.resolve(project):process.cwd()
  if(mode==='--install'){
    const global=path.resolve(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode')
    // A standalone files-only installation into a separate config root has
    // no default server to query. An explicit CLI binds it to a live host.
    if(!process.env.OPENCODE_BIN&&path.resolve(config)!==global)return
    if(![path.join(project,'.opencode'),config].some(dir=>fs.existsSync(path.join(dir,'plugins','astra-auto','index.ts'))))return
  }
  const desktop='/Applications/OpenCode.app/Contents/Resources/opencode-cli'
  const cli=process.env.OPENCODE_BIN||(process.platform==='darwin'&&fs.existsSync(desktop)?desktop:'opencode')
  if(process.env.OPENCODE_BIN&&!path.isAbsolute(cli))throw Error('OPENCODE_BIN must be an absolute path.')
  function run(args,directory=cwd){
    const res=spawnSync(cli,args,{cwd:directory,encoding:'utf8',timeout:20000,windowsHide:true})
    if(res.error||res.status!==0)throw Error(args[0]==='reload'?'OpenCode reload was not confirmed.':'Cannot query OpenCode. Check OPENCODE_BIN. Update deferred.')
    return res.stdout
  }
  const api=(endpoint,directory)=>{
    const query=directory?'?location%5Bdirectory%5D='+encodeURIComponent(directory):''
    const text=run(['api','GET',endpoint+query])
    try{return JSON.parse(text)}catch{unavailable()}
  }
  await guard(api,mode==='--reload'?()=>run(['reload']):undefined,wait)
  console.log(mode==='--reload'?'OpenCode reloaded after idle checks.':'OpenCode idle checks passed.')
}
module.exports={guard}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1})

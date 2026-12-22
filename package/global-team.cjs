const fs=require('fs'),path=require('path'),os=require('os')
const {parseConfig}=require('./merge-team-config.js')
const root=path.resolve(process.argv[2]||path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode'))
const project=path.resolve(process.argv[3]||path.join(os.homedir(),'AI-Team-Lab'))
const src=path.join(__dirname,'project'),read=f=>fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')
const names=['opencode.json','opencode.jsonc'].map(n=>path.join(root,n)).filter(f=>fs.existsSync(f))
if(names.length>1)throw Error('Two global configuration files exist. Consolidate them before installation.')
const cfg=names[0]||path.join(root,'opencode.json')
const c=fs.existsSync(cfg)?parseConfig(read(cfg)).value:{}
const team=parseConfig(read(path.join(src,'opencode.jsonc'))).value
for(const a of Object.values(team.agents))a.permissions=[...team.permissions,...(a.permissions||[])]
c.agents={...c.agents,...team.agents}
c.providers={...c.providers,vercel:{...c.providers?.vercel,...team.providers.vercel}}
c.default_agent='team-lead'
if(c.compaction===undefined)c.compaction=team.compaction
const changes=[[cfg,JSON.stringify(c,null,2)+'\n']]
function collect(from,to,transform=x=>x){
 for(const e of fs.readdirSync(from,{withFileTypes:true})){
  if(e.isSymbolicLink())throw Error('Unexpected link in package')
  const f=path.join(from,e.name),d=path.join(to,e.name)
  if(e.isDirectory())collect(f,d,transform)
  else changes.push([d,transform(read(f),e.name)])
 }
}
const plugins=['team-memory','team-quota','lead-context','vercel-token-pass','astra-images']
for(const name of plugins)collect(path.join(src,'.opencode/plugins',name),path.join(root,'plugins',name),(text,file)=>{
 if(file==='index.ts'){
  // Separate IDs keep local project plugins registered. The guard prevents double execution.
  text=text.replace(/(Plugin.define\(\{\s*id:\s*")/,'$1global-')
  const guard='if(ctx.location.directory.replace(/\\\\/g,"/").replace(/\\/+$/,"").toLowerCase()==='+JSON.stringify(project.replaceAll('\\','/').toLowerCase())+')return'
  text=text.replace(/async setup\(ctx\)\s*\{/,'async setup(ctx){\n    '+guard)
  if(name==='astra-images')text=text.replace('session.agent==="team-vision"','session.agent!=="team-lead"')
  if(name==='team-memory')text=text.replace('const hint = sceneHint(user.text)','const hint = ""')
 }
 return text
})
collect(path.join(src,'.opencode/plugins/team-focus'),path.join(root,'plugins/team-focus'))
collect(path.join(src,'.opencode/skills/i-have-adhd'),path.join(root,'skills/i-have-adhd'))
// Reject linked destinations before touching existing settings.
for(const [f] of changes){for(let p=f;;p=path.dirname(p)){
 if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('Linked destination '+p)
 if(path.dirname(p)===p)break
}}
const pending=changes.filter(([f,text])=>!fs.existsSync(f)||read(f)!==text)
if(!pending.length){console.log('GLOBAL_TEAM=unchanged');process.exit(0)}
const backup=path.join(root,'team-backups',Date.now()+'-'+process.pid)
fs.mkdirSync(backup,{recursive:true})
for(const [f] of pending)if(fs.existsSync(f)){
 const b=path.join(backup,path.relative(root,f));fs.mkdirSync(path.dirname(b),{recursive:true});fs.copyFileSync(f,b)
 if(read(f)!==read(b))throw Error('Backup verification failed')
}
for(const [f,text] of pending){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,text)}
console.log('GLOBAL_BACKUP='+backup+'\nGLOBAL_TEAM='+root)

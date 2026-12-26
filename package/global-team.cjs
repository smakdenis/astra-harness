const fs=require('fs'),path=require('path'),os=require('os')
const {migrateTeamConfig,parseConfig}=require('./merge-team-config.js')
function canonical(p){
 p=path.resolve(p); const tail=[]
 while(!fs.existsSync(p)){tail.unshift(path.basename(p));const parent=path.dirname(p);if(parent===p)throw Error('Missing root');p=parent}
 return path.join(fs.realpathSync(p),...tail)
}
const requested=path.resolve(process.argv[2]||path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode'))
if(fs.existsSync(requested)&&fs.lstatSync(requested).isSymbolicLink())throw Error('Linked config root')
const root=canonical(requested),project=canonical(process.argv[3]||path.join(os.homedir(),'AI-Team-Lab'))
const src=path.join(__dirname,'project'),read=f=>fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')
const names=['opencode.json','opencode.jsonc'].map(n=>path.join(root,n)).filter(f=>fs.existsSync(f))
if(names.length>1)throw Error('Two global configuration files exist. Consolidate them before installation.')
const cfg=names[0]||path.join(root,'opencode.json')
function rejectLinked(f){
 if(!path.resolve(f).startsWith(root+path.sep))throw Error('Destination outside config')
 for(let p=f;p!==root;p=path.dirname(p)){
  try{const item=fs.lstatSync(p);if(item.isSymbolicLink())throw Error('Linked destination '+p);if(p!==f&&!item.isDirectory())throw Error('Not a directory '+p)}
  catch(e){if(e.code!=='ENOENT')throw e}
 }
}
rejectLinked(cfg)
const current=fs.existsSync(cfg)?read(cfg):'{}\n'
const merged=migrateTeamConfig(current,read(path.join(src,'opencode.jsonc')),true)
if(!merged)throw Error('Invalid global configuration')
parseConfig(merged.text)
const changes=[[cfg,merged.text]]
function collect(from,to,transform=x=>x){
 for(const e of fs.readdirSync(from,{withFileTypes:true})){
  if(e.isSymbolicLink())throw Error('Unexpected link in package')
  const f=path.join(from,e.name),d=path.join(to,e.name)
  if(e.isDirectory())collect(f,d,transform)
  else if(!(e.name==='history.ts'&&fs.existsSync(d)))changes.push([d,transform(read(f),e.name)])
 }
}
const plugins=['team-memory','team-quota','lead-context','vercel-token-pass','astra-images','astra-auto']
for(const name of plugins)collect(path.join(src,'.opencode/plugins',name),path.join(root,'plugins',name),(text,file)=>{
 if(file==='index.ts'){
  text=text.replace(/(Plugin.define\(\{\s*id:\s*")/,'$1global-')
  // Guard every installed project plugin, not just the first lab path.
  text='import { existsSync as astraExists } from "node:fs"\nimport { join as astraJoin } from "node:path"\n'+text
  const guard='if(astraExists(astraJoin(ctx.location.directory,".opencode","plugins",'+JSON.stringify(name)+',"index.ts")))return'
  text=text.replace(/async setup\(ctx\)\s*\{/,'async setup(ctx){\n    '+guard)
  if(name==='team-memory')text=text.replace('const hint = sceneHint(user.text)','const hint = ""')
 }
 return text
})
collect(path.join(src,'.opencode/plugins/team-focus'),path.join(root,'plugins/team-focus'))
collect(path.join(src,'.opencode/skills/i-have-adhd'),path.join(root,'skills/i-have-adhd'))
for(const [f] of changes)rejectLinked(f)
const pending=changes.filter(([f,text])=>!fs.existsSync(f)||read(f)!==text)
if(process.argv.includes('--check')){console.log('GLOBAL_PREFLIGHT=ok');process.exit(0)}
if(!pending.length){console.log('GLOBAL_TEAM=unchanged');process.exit(0)}
const backup=path.join(root,'team-backups',Date.now()+'-'+process.pid)
rejectLinked(backup)
fs.mkdirSync(backup,{recursive:true})
const manifest=[]
for(const [f,text] of pending){
 const old=fs.existsSync(f),relative=path.relative(root,f)
 if(old){const b=path.join(backup,relative);fs.mkdirSync(path.dirname(b),{recursive:true});fs.copyFileSync(f,b);if(!fs.readFileSync(f).equals(fs.readFileSync(b)))throw Error('Backup verification failed')}
 manifest.push({relative,existed:old})
}
fs.writeFileSync(path.join(backup,'manifest.json'),JSON.stringify(manifest,null,2))
const applied=[]
try{
 for(let i=0;i<pending.length;i++){
  const [f,text]=pending[i];rejectLinked(f)
  if(manifest[i].existed&&!fs.readFileSync(f).equals(fs.readFileSync(path.join(backup,manifest[i].relative))))throw Error('Global file changed concurrently')
  if(!manifest[i].existed&&fs.existsSync(f))throw Error('Global file appeared concurrently')
  fs.mkdirSync(path.dirname(f),{recursive:true})
  const temp=f+'.astra-stage-'+process.pid
  try{fs.writeFileSync(temp,text,{flag:'wx',mode:manifest[i].existed?fs.statSync(f).mode&0o777:0o600});fs.renameSync(temp,f);applied.push(i)}
  finally{fs.rmSync(temp,{force:true})}
 }
}catch(e){
 for(const i of applied.reverse()){
  const [f]=pending[i],m=manifest[i]
  if(m.existed)fs.copyFileSync(path.join(backup,m.relative),f);else fs.rmSync(f,{force:true})
 }
 throw e
}
console.log('GLOBAL_BACKUP='+backup+'\nGLOBAL_TEAM='+root)

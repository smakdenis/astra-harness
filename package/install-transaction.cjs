'use strict'
// One journal for the project, Desktop UI and global profile. A failed
// replacement must never leave the first half on a different version.
const fs=require('node:fs'),path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const {migrateTeamConfig}=require('./merge-team-config.js')
const globalPlugin=require('./global-plugin.cjs')
const payload=path.join(__dirname,'project')
const names=['opencode.json','opencode.jsonc']
const hash=b=>b===null?null:createHash('sha256').update(b).digest('hex')
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false})
function check(ok,message){if(!ok)throw Error(message)}
function plain(root,relative,directory=false){
  check(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(relative),'Invalid installation path')
  const base=stat(root)
  check(!base||base.isDirectory(),'Expected directory: '+root)
  const parts=relative.split('/')
  let file=root
  for(const [i,name] of parts.entries()){
    check(name!=='.'&&name!=='..','Invalid installation path')
    file=path.join(file,name)
    const item=stat(file)
    check(!item||(directory||i<parts.length-1?item.isDirectory():item.isFile()),'Invalid managed path: '+file)
  }
  return file
}
function canonical(p){
  check(typeof p==='string'&&p.trim()&&!/[\x00-\x1f]/.test(p),'Missing or invalid directory')
  const tail=[]
  let cursor=path.resolve(p)
  while(!stat(cursor)){
    tail.unshift(path.basename(cursor))
    const parent=path.dirname(cursor)
    check(parent!==cursor,'Missing root')
    cursor=parent
  }
  check(stat(cursor).isDirectory()||(tail.length&&fs.statSync(cursor).isDirectory()),'Choose a normal directory: '+cursor)
  const resolved=path.join(fs.realpathSync(cursor),...tail)
  check(resolved!==path.dirname(resolved),'Choose a directory below the filesystem root')
  return resolved
}
function inside(parent,child){
  const rel=path.relative(parent,child)
  return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)
}
function roots(project,config){
  const p=canonical(project),g=canonical(config)
  check(!inside(p,g)&&!inside(g,p),'Project and global config must use separate directories')
  for(const r of [p,g])check(!inside(fs.realpathSync(__dirname),r),'Choose a directory outside the package')
  return {project:p,global:g}
}
const manifest=()=>fs.readFileSync(path.join(__dirname,'project-files.txt'),'utf8').trim().split(/\r?\n/)
const obsolete='.opencode/plugins/zidos-compat/index.ts'
const dots=['plugin.toml','icons/mark.svg','init.js']
const plugins=new Set(['team-memory','team-quota','lead-context','vercel-token-pass','astra-images','astra-auto','team-focus'])
function globalName(rel){
  const [,type,name]=rel.split('/')
  if(rel.startsWith('.opencode/')&&(type==='plugins'&&plugins.has(name)||type==='skills'&&name==='i-have-adhd'))return rel.slice('.opencode/'.length)
}
function plan(r,globalOnly=false){
  const changes=[],files=manifest()
  check(files.includes('opencode.jsonc')&&new Set(files).size===files.length,'Invalid project file list')
  const template=fs.readFileSync(plain(payload,'opencode.jsonc'),'utf8')
  function add(scope,relative,produce){
    const file=plain(r[scope],relative)
    const before=stat(file)?fs.readFileSync(file):null
    const after=produce(before)
    if(after===undefined||hash(before)===hash(after))return
    changes.push({scope,relative,before,after,mode:before===null?0o600:stat(file).mode&0o777})
  }
  for(const scope of globalOnly?['global']:['project','global']){
    const global=scope==='global'
    const found=names.filter(name=>stat(plain(r[scope],name)))
    check(found.length<2,'Two '+scope+' configuration files exist. Consolidate them before installation.')
    const fresh=!found.length
    if(!global&&fresh&&stat(r.project))check(!fs.readdirSync(r.project).length,'Choose an empty directory or an existing team project')
    add(scope,found[0]||(global?'opencode.json':'opencode.jsonc'),before=>{
      if(!global&&fresh)return Buffer.from(template)
      const merged=migrateTeamConfig(before?.toString('utf8')??'{}\n',template,global,!global&&process.env.ASTRA_ENABLE_AUTO==='1')
      check(merged,global?'Invalid global configuration':'This project has no team-lead')
      if(!global)console.log(JSON.stringify(merged.summary))
      return Buffer.from(merged.text)
    })
    for(const rel of files){
      if(rel==='opencode.jsonc')continue
      const relative=global?globalName(rel):rel
      if(!relative)continue
      // Examples, starter prompts and locally maintained skills are seeded once.
      if(!global&&!fresh&&!/^\.opencode\/(?:plugins|helpers)\//.test(rel)&&!['AI-Team-Guide.md','Test-Advanced.txt','Test-Vercel.txt'].includes(rel))continue
      const source=plain(payload,rel)
      if(!fresh&&!global&&rel.startsWith('.opencode/plugins/team-focus/'))continue
      if(relative.endsWith('/history.ts')&&stat(plain(r[scope],relative)))continue
      add(scope,relative,()=>{
        const bytes=fs.readFileSync(source)
        if(!global||!relative.startsWith('plugins/')||relative.startsWith('plugins/team-focus/'))return bytes
        return Buffer.from(globalPlugin(relative.split('/')[1],bytes.toString('utf8'),path.basename(relative)))
      })
    }
    if(!global&&!fresh)add('project',obsolete,()=>null)
  }
  if(!globalOnly)for(const rel of dots){
    add('global','plugins/team-dots/'+rel,()=>{
      const src=plain(path.join(__dirname,'ui/team-dots'),rel==='init.js'?'init.template.js':rel)
      if(rel!=='init.js')return fs.readFileSync(src)
      const template=fs.readFileSync(src,'utf8')
      const placeholder='"__AI_TEAM_PROJECT_DIR__"'
      check(template.split(placeholder).length===2,'Invalid Desktop path template')
      return Buffer.from(template.replace(placeholder,()=>JSON.stringify(r.project)))
    })
  }
  return changes
}
function readHash(file){return stat(file)?hash(fs.readFileSync(file)):null}
function replace(r,c,beforeHash,bytes){
  const file=plain(r[c.scope],c.relative)
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
  const stage=file+'.astra-'+randomUUID()
  let staged=false
  try{
    if(bytes!==null){
      const descriptor=fs.openSync(stage,'wx',0o600)
      staged=true
      try{
        fs.writeFileSync(descriptor,bytes)
        fs.fsyncSync(descriptor)
      }finally{fs.closeSync(descriptor)}
      if(process.platform!=='win32')fs.chmodSync(stage,c.mode)
      check(readHash(stage)===hash(bytes),'Staging verification failed')
    }
    check(readHash(plain(r[c.scope],c.relative))===beforeHash,'Concurrent change: '+file)
    if(bytes===null)fs.unlinkSync(file)
    else if(beforeHash===null){fs.linkSync(stage,file)}
    else fs.renameSync(stage,file)
  }finally{
    if(staged)try{fs.rmSync(stage,{force:true})}
    catch{console.error('Check temporary file: '+stage)}
  }
}
// Only empty directories recorded as absent in the original plan are
// eligible for cleanup. Never recurse into folders on rollback.
function createdDirectories(r,changes){
  const created=new Set()
  for(const {scope,relative} of changes){
    const parts=relative.split('/')
    while(parts.length>1){
      parts.pop()
      const dir=parts.join('/')
      if(!stat(plain(r[scope],dir,true)))created.add(scope+'/'+dir)
    }
  }
  return [...created].sort((a,b)=>b.length-a.length)
}
function cleanup(r,dirs,changes){
  for(const key of dirs){
    if(!changes.some(c=>(c.scope+'/'+c.relative).startsWith(key+'/')))continue
    const [scope,...parts]=key.split('/')
    try{fs.rmdirSync(plain(r[scope],parts.join('/'),true))}
    catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))console.error('Check directory: '+key)}
  }
}
function transact(r,changes,globalOnly=false){
  if(!changes.length){console.log('GLOBAL_TEAM=unchanged');return}
  const directories=createdDirectories(r,changes)
  const directory=plain(r.global,'team-backups',true)
  fs.mkdirSync(directory,{recursive:true,mode:0o700})
  const backup=fs.mkdtempSync(path.join(directory,'astra-'))
  const journal=[]
  for(const c of changes){
    const {scope,relative,before,after,mode}=c
    const beforeHash=hash(before),afterHash=hash(after)
    if(before!==null){
      const old=plain(backup,scope==='project'?'project/'+relative:relative)
      fs.mkdirSync(path.dirname(old),{recursive:true,mode:0o700})
      fs.writeFileSync(old,before,{flag:'wx',mode:0o600,flush:true})
      check(readHash(old)===beforeHash,'Backup verification failed')
    }
    journal.push({scope,relative,beforeHash,afterHash,mode})
  }
  const save=(name,data)=>fs.writeFileSync(path.join(backup,name),JSON.stringify(data,null,2),{flag:'wx',mode:0o600,flush:true})
  save('manifest.json',journal.filter(c=>c.scope==='global').map(c=>({relative:c.relative,existed:c.beforeHash!==null})))
  save('transaction.json',{format:1,roots:r,changes:journal,directories})
  if(!globalOnly)console.log('BACKUP='+backup)
  console.log('GLOBAL_BACKUP='+backup)
  const applied=[]
  try{
    for(const [i,c] of changes.entries()){
      replace(r,c,journal[i].beforeHash,c.after)
      applied.push(i)
    }
    for(const c of journal)check(readHash(plain(r[c.scope],c.relative))===c.afterHash,'Installation verification failed: '+c.relative)
  }catch(e){
    for(const i of applied.reverse()){
      const c=changes[i]
      try{replace(r,c,journal[i].afterHash,c.before)}
      catch{console.error('Restore manually: '+c.scope+'/'+c.relative)}
    }
    cleanup(r,directories,journal)
    throw e
  }
  console.log('GLOBAL_TEAM='+r.global)
  return backup
}
function rollback(r,dir){
  const backup=canonical(dir)
  check(path.dirname(backup)===plain(r.global,'team-backups',true)&&/^astra-[\w-]+$/.test(path.basename(backup)),'Unexpected backup directory')
  const doc=JSON.parse(fs.readFileSync(plain(backup,'transaction.json'),'utf8'))
  check(doc.format===1&&doc.roots?.project===r.project&&doc.roots?.global===r.global&&
    Array.isArray(doc.changes)&&Array.isArray(doc.directories)&&doc.directories.every(x=>typeof x==='string'),
    'Invalid backup or backup for a different installation')
  const files=manifest(),seen=new Set()
  const allowed={project:new Set([...files,...names,obsolete]),global:new Set([...files.map(globalName).filter(Boolean),...names,...dots.map(name=>'plugins/team-dots/'+name)])}
  const pending=[]
  for(const c of doc.changes){
    const key=c.scope+'/'+c.relative
    check((c.scope==='project'||c.scope==='global')&&allowed[c.scope].has(c.relative)&&!seen.has(key)&&
      Number.isInteger(c.mode)&&c.mode>=0&&c.mode<=0o777&&[c.beforeHash,c.afterHash].every(h=>h===null||typeof h==='string'&&/^[a-f0-9]{64}$/.test(h)),'Invalid backup record')
    seen.add(key)
    const file=plain(r[c.scope],c.relative),current=readHash(file)
    if(current===c.beforeHash)continue
    check(current===c.afterHash,'Refusing to overwrite later edits: '+key)
    const data=c.beforeHash===null?null:fs.readFileSync(plain(backup,c.scope==='project'?'project/'+c.relative:c.relative))
    check(hash(data)===c.beforeHash,'Backup verification failed: '+key)
    pending.push([c,data])
  }
  for(const [c,data] of pending.reverse())replace(r,c,c.afterHash,data)
  if(pending.length)cleanup(r,doc.directories,doc.changes)
  console.log('RESTORED_FILES='+pending.length)
}
function install(r,globalOnly=false,checkOnly=false){
  const changes=plan(r,globalOnly)
  if(checkOnly){console.log('GLOBAL_PREFLIGHT=ok');return}
  const backup=transact(r,changes,globalOnly)
  if(!globalOnly)console.log('TEAM_PROJECT='+r.project+'\nDOTS_DIRECTORY='+path.join(r.global,'plugins/team-dots')+'\nUpdated files: '+changes.length)
  if(!globalOnly)console.log('Select Astral Harness (astra-auto/auto) in OpenCode.')
  return backup
}
module.exports={roots,install,rollback}
if(require.main===module)try{
  const [mode,project,config,arg]=process.argv.slice(2),r=roots(project,config)
  if(mode==='--rollback'){
    require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'../tools/safe-update.cjs'),'--install',project,'0',config],{stdio:'inherit'})
    rollback(r,arg)
  }
  else{
    check(mode==='--install','Use --install PROJECT CONFIG MODEL or --rollback PROJECT CONFIG BACKUP')
    check(['plan','auto',...require('./project/.opencode/helpers/local.cjs').catalog.map(m=>m.id)].includes(arg),'Unknown local model')
    install(r)
  }
}catch(e){console.error('Astra installation: '+e.message);process.exitCode=1}

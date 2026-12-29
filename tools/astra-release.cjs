'use strict'
// Use a trusted, separate copy of this tool to verify a delivered directory.
// No private key handling, build scripts, checkout filters or network fetches.
const fs=require('node:fs'),path=require('node:path')
const {createHash,createPublicKey,verify}=require('node:crypto')
const {execFileSync}=require('node:child_process')
const hex=data=>createHash('sha256').update(data).digest('hex')
const check=(condition,message)=>{if(!condition)throw Error(message)}
const revision=s=>check(/^[0-9a-f]{40}$/.test(s),'Expected a pinned full commit ID')
function valid(name){
  check(name.length<512&&/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(name)&&
    name.split('/').every(part=>!/^(?:\.git|\.{1,2}|(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\..*)?)$/i.test(part)&&!part.endsWith('.')),
    'Unsupported release path')
}
function read(file,max=4*1024*1024){
  const st=fs.lstatSync(file)
  check(st.isFile()&&st.nlink===1&&st.size<=max,'Expected a bounded regular file')
  const bytes=fs.readFileSync(file)
  check(bytes.length===st.size,'File changed while reading')
  return bytes
}
function manifest(dir,commit){
  revision(commit)
  const files=[],names=new Set()
  let total=0
  function walk(rel){
    const base=path.join(dir,rel)
    check(fs.lstatSync(base).isDirectory(),'Unexpected folder or link')
    const items=fs.readdirSync(base).sort()
    check(items.length>0&&items.length<=1024,'Invalid directory')
    for(const entry of items){
      const name=rel?rel+'/'+entry:entry
      valid(name)
      const key=name.toLowerCase(),file=path.join(dir,name)
      check(!names.has(key)&&names.size<1024,'Duplicate or excessive release paths')
      names.add(key)
      if(fs.lstatSync(file).isDirectory()){walk(name);continue}
      const content=read(file)
      total+=content.length
      check(total<=32*1024*1024,'Package too large')
      files.push({path:name,size:content.length,sha256:hex(content)})
    }
  }
  walk('')
  const version=read(path.join(dir,'VERSION'),80).toString('utf8').trim()
  check(/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version),'Invalid package version')
  for(const f of ['install.sh','install.ps1','package/install-transaction.cjs','tools/check-astra-install.cjs'])
    check(files.some(x=>x.path===f),'Missing installation component')
  return Buffer.from(JSON.stringify({format:'astra-source-v1',commit,version,files})+'\n')
}
function stage(repo,commit,target){
  revision(commit)
  const env={...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'}
  for(const k of Object.keys(env))if(/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/i.test(k))delete env[k]
  const git=(args,input)=>execFileSync('git',['--no-replace-objects',...args],{cwd:repo,env,input,
    maxBuffer:34*1024*1024,timeout:60000,windowsHide:true,stdio:['pipe','pipe','pipe']})
  check(git(['rev-parse','--verify',commit+'^{commit}']).toString().trim()===commit,'Unexpected revision')
  const list=git(['ls-tree','-rz','--full-tree',commit]).toString().split('\0').filter(Boolean)
  check(list.length>0&&list.length<=1024,'Unexpected file count')
  const paths=list.map(line=>{
    const row=/^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(line)
    check(row,'Git tree contains a link, submodule or unsupported path')
    valid(row[2])
    return {oid:row[1],name:row[2]}
  })
  // Read only committed blobs. Untracked files, local edits and smudge
  // filters must not affect the payload or expose the developer's profile.
  const data=git(['cat-file','--batch'],paths.map(p=>p.oid+'\n').join(''))
  fs.mkdirSync(target,{mode:0o700})
  try{
    const dir=path.join(target,'source')
    let cursor=0
    for(const {oid,name} of paths){
      const line=data.indexOf(10,cursor)
      check(line>=cursor,'Truncated Git response')
      const header=data.subarray(cursor,line).toString().split(' '),len=Number(header[2])
      check(header.length===3&&header[0]===oid&&header[1]==='blob'&&Number.isSafeInteger(len)&&len>=0&&len<=4*1024*1024,'Invalid Git object')
      const bytes=data.subarray(line+1,line+1+len)
      check(bytes.length===len&&data[line+1+len]===10,'Incomplete Git object')
      cursor=line+len+2
      const file=path.join(dir,name)
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
      fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600})
    }
    check(cursor===data.length,'Unmatched Git data')
    const body=manifest(dir,commit)
    fs.writeFileSync(path.join(target,'manifest.json'),body,{flag:'wx',mode:0o600,flush:true})
    return {commit,files:paths.length,manifestSha256:hex(body),status:'unsigned',verified:false}
  }catch(e){fs.rmSync(target,{recursive:true,force:true});throw e}
}
function verifyPackage(target,commit,keyFile,pin){
  revision(commit)
  check(/^[0-9a-f]{64}$/.test(pin),'Expected trusted public key fingerprint')
  check(fs.lstatSync(target).isDirectory(),'Expected a release directory')
  const keyBytes=read(keyFile,8192)
  check(keyBytes.toString().startsWith('-----BEGIN PUBLIC KEY-----'),'Use a public key only')
  const key=createPublicKey(keyBytes)
  check(key.asymmetricKeyType==='ed25519'&&hex(key.export({format:'der',type:'spki'}))===pin,'Untrusted publisher key')
  const body=read(path.join(target,'manifest.json'),512*1024),signature=read(path.join(target,'manifest.sig'),64)
  check(signature.length===64&&verify(null,body,key,signature),'Invalid manifest signature')
  const expected=manifest(path.join(target,'source'),commit)
  check(expected.equals(body),'Commit or package contents differ from signed release')
  return {commit,version:JSON.parse(body).version,manifestSha256:hex(body),verified:true}
}
module.exports={stage,manifest,verifyPackage}
if(require.main===module)try{
  const [mode,...args]=process.argv.slice(2)
  const result=mode==='stage'&&args.length===3?stage(...args):mode==='verify'&&args.length===4?verifyPackage(...args):null
  check(result,'stage REPO COMMIT NEW_DIR or verify DIR PINNED_COMMIT PUBLIC_PEM SPKI_SHA256')
  console.log(JSON.stringify(result))
}catch(e){console.error('Release check failed. '+e.message);process.exitCode=1}

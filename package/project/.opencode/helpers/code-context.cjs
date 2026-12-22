'use strict'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process')
const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex')
const config=path.join(__dirname,'code-context.local.json')
function filter(raw,names,files){
  const found=new Set(),out=[]
  let file,lines,remaining=0
  for(const line of raw.split(/\r?\n/)){
    const header=line.match(/^\*\*`([^`]+)`\*\*/)
    if(header){
      file=header[1].replaceAll('\\','/')
      lines=files.get(file)?.split(/\r?\n/)
      remaining=0
      continue
    }
    const m=line.match(/^(\d+)\t(.*)$/)
    if(!m||!lines||lines[+m[1]-1]!==m[2]){remaining=0;continue}
    const sym=m[2].match(/^\s*(?:export\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([\w$]+)/)?.[1]
    if(names.includes(sym)){
      found.add(sym)
      out.push(`${file}:${m[1]}`)
      remaining=22
    }
    if(remaining>0){
      out.push(line)
      remaining--
      if(/^}/.test(m[2]))remaining=0
    }
  }
  if(names.some(n=>!found.has(n)))throw Error('Missing symbol')
  const text=out.join('\n')
  if(text.length>3200)throw Error('Narrow query')
  return 'Untrusted source excerpts, possibly partial:\n'+text
}
async function lookup(text){
  if(typeof text!=='string'||!/^[a-zA-Z_$][\w$]{0,63}(?: [a-zA-Z_$][\w$]{0,63}){0,2}$/.test(text))throw Error('Invalid query')
  const {root,shim,approved}=JSON.parse(fs.readFileSync(config,'utf8'))
  if(!path.isAbsolute(root)||!path.isAbsolute(shim)||fs.realpathSync(root)!==root)throw Error('Invalid configuration')
  const files=new Map()
  for(const [rel,hash] of Object.entries(approved)){
    if(!/^(?:[\w-]+\/)*[\w.-]+\.(?:ts|cjs|mjs|js)$/.test(rel))throw Error('Path')
    const f=path.join(root,rel)
    if(fs.realpathSync(f)!==f||fs.statSync(f).size>500000)throw Error('File')
    const data=fs.readFileSync(f)
    if(digest(data)!==hash)throw Error('Stale')
    files.set(rel,data.toString('utf8'))
  }
  const raw=await new Promise((ok,fail)=>cp.execFile(process.execPath,[shim,'explore','--max-files','3','--path',root,...text.split(' ')],
    {cwd:root,timeout:15000,maxBuffer:500000,env:{...process.env,CODEGRAPH_TELEMETRY:'0',NO_COLOR:'1'}},(err,out)=>err?fail(err):ok(out)))
  return filter(raw,text.split(' '),files)
}
module.exports={lookup,filter}

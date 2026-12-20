'use strict'
// Local, read-only helper for trusted scene data. No plugins, network, or subprocesses.
const fs = require('node:fs')
const path = require('node:path')
const fail = code => { throw new Error(code) }
const check = (v,code='denied') => { if (!v) fail(code) }
const sensitive = /secret|token|key|password|passwd|passphrase|credential|private|auth|cookie|session|bearer|login|config|certificat|id_rsa|ssh|\.env|^env|jwt|парол|секрет|токен|ключ|приват/i
function clean(s) {
  const normal = s.normalize('NFKC').toLowerCase()
  return !sensitive.test(normal) && !sensitive.test(normal.replace(/[^a-zа-яё0-9]/g,''))
}
function read(file,ext) {
  check(file && file.length<=512 && file.toLowerCase().endsWith('.'+ext))
  const root=fs.realpathSync.native(process.cwd())
  let name=root, stat
  for (const p of file.split(/[\\/]/)) {
    check(/^[\p{L}0-9_-][\p{L}0-9_. -]{0,119}$/u.test(p) && !/[. ]$/.test(p) && clean(p))
    check(!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))
    name=path.join(name,p)
    stat=fs.lstatSync(name,{bigint:true})
    check(!stat.isSymbolicLink() && fs.realpathSync.native(name)===name)
  }
  check(stat.isFile() && stat.nlink===1n && stat.size<=33554432n)
  const fd=fs.openSync(name,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW||0))
  try {
    const now=fs.fstatSync(fd,{bigint:true})
    check(now.isFile() && now.nlink===1n && now.dev===stat.dev && now.ino===stat.ino && now.size===stat.size)
    check(fs.realpathSync.native(name)===name)
    const bytes=Number(now.size)
    const buf=Buffer.alloc(bytes)
    let offset=0
    while (offset<bytes) {
      const got=fs.readSync(fd,buf,offset,bytes-offset,null)
      check(got>0)
      offset+=got
    }
    const end=fs.fstatSync(fd,{bigint:true})
    check(end.nlink===1n && end.size===now.size && end.mtimeNs===now.mtimeNs)
    const text=new TextDecoder('utf-8',{fatal:true}).decode(buf)
    return {text,bytes}
  } finally { fs.closeSync(fd) }
}
function scalar(x) {
  if(x===null || typeof x==='boolean' || Number.isFinite(x))return x
  check(typeof x==='string' && x.length<=80 && clean(x))
  check(/^[\p{L}\d_ .,+-]*$/u.test(x) && !/[A-Za-z0-9_-]{24,}/.test(x) && !/^(sk-|gh[pousr]_|github_pat_|AKIA|xox.|eyJ)/i.test(x))
  return x
}
function find(file,list,key,id,field) {
  for (const name of [list,key,field]) {
    check(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name) && clean(name) && !/^(?:constructor|prototype)$/i.test(name))
  }
  check(id.length && scalar(id)===id)
  const {text,bytes}=read(file,'json')
  const data=JSON.parse(text)
  check(data && Object.hasOwn(data,list) && Array.isArray(data[list]),'invalid_registry')
  const rows=data[list]
  let index=null,matches=0,lines=0
  for (let i=0;i<text.length;i++) if(text[i]==='\n')lines++
  if(!text.endsWith('\n'))lines++
  for (let i=0;i<rows.length;i++) {
    const item=rows[i]
    if(item && typeof item==='object' && Object.hasOwn(item,key) && item[key]===id) { matches++;index=i }
  }
  if(matches!==1) return {bytes,lines,rows:rows.length,matches,index:null}
  check(Object.hasOwn(rows[index],field),'missing_field')
  return {bytes,lines,rows:rows.length,matches,index,id,field,value:scalar(rows[index][field])}
}
const sub=(a,b)=>a.map((x,i)=>x-b[i])
const cross=([x,y,z],[i,j,k])=>[y*k-z*j,z*i-x*k,x*j-y*i]
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const round=x=>Number(x.toPrecision(12))
function obj(file) {
  const {text,bytes}=read(file,'obj')
  const v=[],edges=new Map(),parents=[],parts=[]
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x)
  let faces=0,degenerate=0
  function root(i){
    while(i!==parents[i]) {parents[i]=parents[parents[i]];i=parents[i]}
    return i
  }
  for(const line of text.matchAll(/[^\r\n]+/g)){
    const body=line[0].split('#',1)[0].trim()
    if(!body)continue
    check(body.length<8192 && !body.endsWith('\\'),'unsupported_obj')
    const [kind,...args]=body.split(/\s+/)
    if(['g','o','s','usemtl','mtllib','vn','vt'].includes(kind))continue // never load external files
    if(kind==='v'){
      const p=args.map(Number)
      check(p.length===3 && p.every(x=>Number.isFinite(x) && Math.abs(x)<=1e12),'unsupported_obj')
      check(v.length<300000,'mesh_limit')
      p.forEach((x,i)=>{lo[i]=Math.min(lo[i],x);hi[i]=Math.max(hi[i],x)})
      parents.push(v.length);v.push(p)
      continue
    }
    check(kind==='f' && args.length===3,'triangles_only')
    check(++faces<=300000,'mesh_limit')
    const tri=args.map(a=>{
      check(/^-?\d+(?:\/-?\d+|\/(?:-?\d+)?\/-?\d+)?$/.test(a),'invalid_index')
      const n=Number(a.split('/')[0]), i=n<0?v.length+n:n-1
      check(i>=0 && i<v.length,'invalid_index')
      return i
    })
    for(let j=0;j<3;j++){
      const a=tri[j],b=tri[(j+1)%3]
      const k=Math.min(a,b)*300000+Math.max(a,b)
      const edge=edges.get(k)||[0,0]
      edge[0]++;edge[1]+=a<b?1:-1;edges.set(k,edge)
      parents[root(b)]=root(a)
    }
    const [a,b,c]=tri.map(i=>v[i])
    const ab=sub(b,a),ac=sub(c,a),n=cross(ab,ac)
    if(Math.hypot(...n)<=1e-12*Math.max(dot(ab,ab),dot(ac,ac)))degenerate++
    parts.push(tri)
  }
  check(v.length && faces,'empty_mesh')
  let openEdges=0,misorientedEdges=0,nonManifoldEdges=0
  for(const [count,orientation] of edges.values()){
    if(count===1)openEdges++
    else if(count>2)nonManifoldEdges++
    else if(orientation!==0)misorientedEdges++
  }
  let volume=null
  if(!(openEdges||misorientedEdges||nonManifoldEdges||degenerate)){
    const volumes=new Map()
    for(const tri of parts){
      const id=root(tri[0])
      const [a,b,c]=tri.map(i=>sub(v[i],v[id]))
      volumes.set(id,(volumes.get(id)||0)+dot(a,cross(b,c))/6)
    }
    const values=[...volumes.values()]
    if(values.every(x=>x>0)||values.every(x=>x<0))volume=round(Math.abs(values.reduce((a,b)=>a+b,0)))
  }
  return {bytes,vertices:v.length,faces,min:lo,max:hi,size:sub(hi,lo).map(round),openEdges,misorientedEdges,nonManifoldEdges,
    degenerateTriangles:degenerate,volume,limits:'Indexed triangles only. Assumes disjoint, non-nested solids without self-intersections. Units, global outward normals and vertex fans unchecked.'}
}
try {
  const [op,...a]=process.argv.slice(2)
  const result=op==='find' && a.length===5?find(...a):op==='obj' && a.length===1?obj(...a):fail('usage')
  console.log(JSON.stringify(result))
} catch(e) {
  const known=['usage','denied','missing_field','invalid_registry','invalid_index','unsupported_obj','mesh_limit','empty_mesh','triangles_only']
  console.log(JSON.stringify({error:known.includes(e.message)?e.message:'unavailable_or_invalid'}))
  process.exitCode=1
}

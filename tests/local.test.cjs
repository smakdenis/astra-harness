const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {createHash}=require('node:crypto')
const {catalog,plan,download,settings,target}=require('../package/project/.opencode/helpers/local.cjs')
const {allowed,rpc}=require('../package/project/.opencode/helpers/worker.cjs')
const hw={freeDisk:60,ram:32,freeRam:22,freeVram:8,vram:12}
test('preserve the art direction, reject code or changed geometry',()=>{
  const {geometry,validate}=require('../package/project/.opencode/helpers/layout.cjs')
  const text='{"width":1000,"height":600,"count":3,"mx":30,"my":60,"gap":20}'
  const good='[[30,60,300,480],[350,60,300,480],[670,60,300,480]]'
  assert.equal(validate(text,good),good)
  assert.throws(()=>validate(text,good.replace('300','320')))
  assert.throws(()=>validate(text,'<script>'))
  assert.throws(()=>geometry(text.replace('1000','1001')))
  assert.throws(()=>geometry(text.replace('1000','5')))
})
test('auto selects only qualified models and avoids loading a second GPU model',()=>{
  const {rank}=require('../package/project/.opencode/helpers/worker.cjs')
  const a={id:'ollama',resident:false,version:'v',report:{version:'v',at:10,ms:20,scores:{extract:1}}}
  const b={...a,id:'muse10',resident:true,report:{...a.report,ms:100}}
  assert.deepEqual(rank([a,b],'extract',{...hw,freeVram:.5},20),[b])
  assert.deepEqual(rank([a,b],'summary',hw,20),[])
  assert.deepEqual(rank([a,b],'extract',{...hw,busy:true},20),[])
  assert.equal(rank([{...a,resident:true},b],'extract',hw,20)[0].id,'ollama')
})
test('download budget, busy and explicit-only models',()=>{
  assert.equal(plan(hw).auto,'coder7')
  assert.equal(plan({...hw,freeDisk:16.5}).auto,'mini')
  for(const delta of [{freeDisk:15},{freeDisk:null},{busy:true}]) assert.equal(plan({...hw,...delta}).auto,null)
  assert.equal(plan(hw,'.',catalog.slice(-2)).auto,null)
  assert.throws(()=>target('../x'))
  for(const m of catalog) assert.match(m.sha,/^[0-9a-f]{64}$/)
})
test('no network on refusal, corrupt downloads discarded, verified files reused',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-local-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  let calls=0
  const get=async()=>{calls++;return {status:200,url:'https://example.org',body:[Buffer.from('abc')]}}
  const m={...catalog[0],bytes:3}
  await assert.rejects(download(m,dir,get,async()=>({...hw,freeDisk:null})),/disk_unknown/)
  assert.equal(calls,0)
  if(fs.statfsSync(dir).bavail*fs.statfsSync(dir).bsize<16*2**30) return
  await assert.rejects(download(m,dir,get,async()=>hw),/SHA256/)
  assert.deepEqual(fs.readdirSync(dir),[])
  m.sha=createHash('sha256').update('abc').digest('hex')
  await download(m,dir,get,async()=>hw)
  await download(m,dir,get,async()=>hw)
  assert.equal(calls,2)
})
test('route requires full score, freshness and same version',async()=>{
  const r={at:100,version:'a',scores:{extract:1,summary:.75,logic:1}}
  assert.ok(allowed(r,'extract','a',110))
  for(const task of ['summary','logic','tool']) assert.ok(!allowed(r,task,'a',110))
  assert.ok(!allowed(r,'extract','b',110))
  assert.ok(!allowed(r,'extract','a',9e9))
  assert.equal(settings('ollama').agents['team-local'].permissions[0].effect,'deny')
  assert.equal(settings('coder7').mcp.servers.astra.command.at(-1),'coder7')
  assert.equal(settings('coder7',true).mcp.servers.astra.command.at(-1),'auto')
  assert.ok(target('mini').model.endsWith(catalog[2].sha))
  assert.ok((await rpc('ollama',{method:'tools/call',params:{name:'worker',arguments:{text:'нет task'}}})).isError)
  assert.equal((await rpc('ollama',{method:'tools/list'})).tools.length,1)
  assert.ok((await rpc('ollama',{method:'tools/call',params:{name:'worker',arguments:{text:'x'.repeat(2201)}}})).isError)
})

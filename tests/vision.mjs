import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {stripTypeScriptTypes} from 'node:module'
const source=await fs.readFile(new URL('../package/project/.opencode/plugins/astra-images/index.ts',import.meta.url),'utf8')
const body=source.replace(/^import .* from .*\r?\n/gm,'').replace('export default Plugin.define','const plugin = Plugin.define')
const plugin=new Function('Plugin','createHash','readFile',stripTypeScriptTypes(body)+'\nreturn plugin')({define:x=>x},createHash,fs.readFile)
let hook,calls=[],cache=new Map(),mode='ok',native=false
const terra='gpt-6.1-terra',astra='gpt-6.3-astra'
const ctx={location:{directory:'fixture'},storage:{
  get:k=>cache.get(k),set:(k,v)=>cache.set(k,v),remove:k=>cache.delete(k),
  scan:()=>({entries:[...cache.entries()].map(([key,value])=>({key,value}))})},
  session:{hook:(k,f)=>{if(k==='prompt')hook=f},get:()=>({agent:'team-lead',model:{id:native?astra:'text-only',providerID:'openai'}}),
    create:({model})=>{calls.push(model.id);if(mode==='error')throw new Error('test failure');return {id:model.id}},
    update(){},prompt(){},wait(){},context:({sessionID})=>[{type:'assistant',content:[{type:'text',text:mode==='unsure'&&sessionID===terra?'CHECK':'PINE 4729'}]}]}}
await plugin.setup(ctx)
async function run(text='ocr',uri='data:image/png;base64,AAA'){
  calls=[]
  const prompt={text,files:uri?[{uri}]:[]}
  await hook({sessionID:'root',prompt})
  return prompt
}
await run('text only',null);assert.deepEqual(calls,[])
await run();assert.deepEqual(calls,[terra])
assert.match((await run()).text,/кэш/);assert.deepEqual(calls,[])
await run('ocr','data:image/png;base64,BBB');assert.deepEqual(calls,[terra])
await run('ocr new question');assert.deepEqual(calls,[terra])
await run('3D diagram');assert.deepEqual(calls,[astra])
native=true
await run('3D diagram');assert.deepEqual(calls,[])
native=false;mode='unsure'
await run('ocr unclear');assert.deepEqual(calls,[terra,astra])
for(const row of cache.values())row.until=0
await run();assert.deepEqual(calls,[terra,astra])
mode='error'
assert.match((await run('ocr failure')).text,/не удалось/)
assert.deepEqual(calls,[terra,astra])
await run('ocr failure');assert.deepEqual(calls,[terra,astra])
mode='ok'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'astra-vision-test-'))
try{
  const file=path.join(tmp,'image.png'),uri=pathToFileURL(file).href
  await fs.writeFile(file,'image version 1')
  await run('ocr local',uri);assert.deepEqual(calls,[terra])
  await run('ocr local',uri);assert.deepEqual(calls,[])
  await fs.writeFile(file,'image version 2')
  await run('ocr local',uri);assert.deepEqual(calls,[terra])
}finally{await fs.rm(tmp,{recursive:true,force:true})}
console.log('PASS vision routing, cache, changed question/file, expiry and escalation')

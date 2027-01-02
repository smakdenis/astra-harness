import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {stripTypeScriptTypes} from 'node:module'
const source=await fs.readFile(new URL('../package/project/.opencode/plugins/astra-images/index.ts',import.meta.url),'utf8')
const body=source.replace(/^import .* from .*\r?\n/gm,'').replace('export default Plugin.define','const plugin = Plugin.define')
const plugin=new Function('Plugin',stripTypeScriptTypes(body)+'\nreturn plugin')({define:x=>x})
const hooks={}
await plugin.setup({session:{hook:(k,f)=>hooks[k]=f,create:()=>{throw Error('Unexpected cloud call')}}})
assert.equal(hooks.prompt,undefined,'An image prompt must never be rewritten or relayed automatically')
for(const text of ['OCR','только локально, распознай картинку','не отправляй в облако']){
 const prompt={text,files:[{uri:'data:image/png;base64,AAA'}]},original=structuredClone(prompt)
 await hooks.prompt?.({sessionID:'root',prompt})
 assert.deepEqual(prompt,original)
}
const e={agent:'team-vision',tools:{shell:{},read:{}}}
await hooks.context(e);assert.deepEqual(e.tools,{})
console.log('PASS vision attachments preserved, no implicit cloud calls')

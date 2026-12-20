import {stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {forecast,poolRoute,emptyTaskUsage} from '../package/project/.opencode/plugins/team-quota/policy.ts'
const src=readFileSync(new URL('../package/project/.opencode/plugins/lead-context/index.ts',import.meta.url),'utf8')
const hooks={}
const plugin=new Function(stripTypeScriptTypes(src.replace(/^import .*$/m,'').replace('export default Plugin.define','const plugin='))+'\nreturn plugin')()
let messages=[]
await plugin.setup({session:{hook:(name,fn)=>hooks[name]=fn,context:async()=>messages}})
const astra='gpt-6.3-astra'
async function route(text,files=[],model=astra,kind='primary'){
  messages=[{type:'user',text,files}]
  const e={agent:'team-lead',model:{id:model,providerID:'openai',variant:'high'},kind}
  await hooks['experimental.model.resolve'](e)
  return e.model.id
}
assert.equal(await route('Переведи: hello'),'gpt-6.1-terra')
assert.equal(await route('Вычисли: 357 * 24'),'gpt-6.1-sol')
assert.equal(await route('Переведи: hello',[{}]),astra)
assert.equal(await route('Переведи: hello',[],astra,'title'),astra)
assert.equal(await route('Привет',[],'custom'),'custom')
for(const q of ['Подготовь решение о закупке','Составь план: бюджет на год','продолжай','Составь план: 3D модель','Астра, переведи: hello','Проверь ошибки'])assert.equal(await route(q),astra)
const day=86400000,now=Date.now()
const s={id:'vercel',status:'reported',checkedAt:now,resetAt:now+10*day,remaining:4,passActive:true,percent:80}
const base={at:now-day,left:5}
assert.equal(forecast(s).dailyBudget,0.4)
assert.equal(forecast(s,{...base,at:now-60000}).dailyRate,undefined)
assert.equal(forecast(s,base).projectedLeft,0)
assert.equal(forecast(s,{...base,left:4.25}).projectedLeft,1.5)
assert.equal(poolRoute([forecast(s,base),{id:'openai',status:'unknown'}],emptyTaskUsage()).favorPass,false)
console.log('PASS leadership and forecast')

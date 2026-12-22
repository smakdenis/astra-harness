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
  return e.model.id===astra && e.model.variant!=='high'?`${astra}#${e.model.variant}`:e.model.id
}
assert.equal(await route('Переведи: hello'),'gpt-6-luna-fast')
assert.equal(await route('Вычисли: 357 * 24'),'gpt-6.1-terra')
assert.equal(await route('Сверь списки: А, Б и Б, В'),'gpt-6.1-terra')
for(const q of ['Астра: переведи: hello','Переведи: пароль','Сверь списки: договоры','Отсортируй: файлы','Переведи: см. выше'])assert.equal(await route(q),astra)
assert.equal(await route('Астра макс: проверь договор'),astra+'#max')
assert.equal(await route('Переведи: hello',[{}]),astra)
assert.equal(await route('Переведи: hello',[],astra,'title'),astra)
assert.equal(await route('Привет',[],'custom'),'custom')
for(const q of ['Подготовь решение о закупке','Составь план: бюджет на год','продолжай','Составь план: 3D модель','Астра, переведи: hello','Проверь ошибки'])assert.equal(await route(q),astra)
const day=86400000,now=Date.now()
const log=Array.from({length:500},(_,i)=>`✔ scenario ${i} (12.50ms)`).join('\n')+'\nexit code 0'
const original=log.replace('scenario 120','ERROR 120').replace('scenario 330','warning 330').replace('✔ scenario 333 (12.50ms)','ok 42 - disk usage 99% (CRITICAL)')+'\nℹ tests 500\nℹ fail 0'
const part={type:'tool-result',name:'shell',result:{type:'text',value:original}}
const history=[{role:'user',content:[part,{...part,name:'read'},{...part,running:true},{...part,result:{type:'error',value:original}}]}]
const event=()=>({agent:'team-lead',model:{id:astra,providerID:'openai'},tools:{read:{}},system:[],messages:history})
for(const [q,tools] of [['Привет',[]],['Вычисли: 123 + 345',[]],['Отсортируй: Б, А',[]],['Сгруппируй: '+Array.from({length:25},(_,i)=>'наименование '+i).join(', '),['subagent']]]){
  const ev=event()
  ev.model.id=await route(q)
  ev.tools.subagent={}
  await hooks.context(ev)
  assert.deepEqual(Object.keys(ev.tools),tools)
  if(tools.length){
    messages.push({type:'assistant',model:ev.model},{type:'synthetic'})
    const next={agent:'team-lead',kind:'primary',model:{id:astra,variant:'high',providerID:'openai'}}
    await hooks['experimental.model.resolve'](next)
    assert.equal(next.model.id,'gpt-6.1-terra')
    await hooks.context(ev)
    assert.deepEqual(Object.keys(ev.tools),[])
  }
}
const lost=event()
lost.model.id=await route('Переведи: hello')
messages=[]
await hooks.context(lost)
assert.deepEqual(Object.keys(lost.tools),[])
messages=[{type:'user',text:'Проверь сборку'},{type:'assistant',tokens:{input:19900,output:100}}]
const e=event()
await hooks.context(e)
const short=e.messages[0].content[0].result.value
assert.ok(short.length<original.length/5)
for(const flag of ['ERROR 120','warning 330','exit code 0','CRITICAL'])assert.ok(short.includes(flag))
assert.equal(history[0].content[0].result.value,original)
for(const p of e.messages[0].content.slice(1))assert.equal(p.result.value,original)
assert.match(e.system[0].text,/20 тыс/)
const compact=event()
await hooks.compaction(compact)
assert.match(compact.system[0].text,/ограничения/)
messages.push({type:'user',text:'Дай полный лог'})
const verbose=event()
await hooks.context(verbose)
assert.deepEqual(verbose.messages,history)
assert.equal(verbose.system.length,0)
assert.equal(await route('Составь план: изучи репозиторий и запусти тесты'),astra)
const complex=event()
await hooks.context(complex)
assert.ok(complex.tools.read)
const manual={agent:'team-lead',model:{id:astra,providerID:'openai',variant:'max'},kind:'primary'}
messages=[{type:'user',text:'Привет'}]
await hooks['experimental.model.resolve'](manual)
assert.equal(manual.model.variant,'max')
console.log(`Fixture: ${original.length} -> ${short.length} chars`)
const s={id:'vercel',status:'reported',checkedAt:now,resetAt:now+10*day,remaining:4,passActive:true,percent:80}
const base={at:now-day,left:5}
assert.equal(forecast(s).dailyBudget,0.4)
assert.equal(forecast(s,{...base,at:now-60000}).dailyRate,undefined)
assert.equal(forecast(s,base).projectedLeft,0)
assert.equal(forecast(s,{...base,left:4.25}).projectedLeft,1.5)
assert.equal(poolRoute([forecast(s,base),{id:'openai',status:'unknown'}],emptyTaskUsage()).favorPass,false)
console.log('PASS leadership and forecast')

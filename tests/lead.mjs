import {stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import merge from '../package/merge-team-config.js'
import {forecast,poolRoute,emptyTaskUsage} from '../package/project/.opencode/plugins/team-quota/policy.ts'
const src=readFileSync(new URL('../package/project/.opencode/plugins/lead-context/index.ts',import.meta.url),'utf8')
const hooks={}
const plugin=new Function(stripTypeScriptTypes(src.replace(/^import .*$/m,'').replace('export default Plugin.define','const plugin='))+'\nreturn plugin')()
let messages=[]
let modelRows=['gpt-6-luna-fast','gpt-6.1-terra','gpt-6.3-astra'].map(id=>({id,providerID:'openai',enabled:true,status:'active',variants:['low','medium','high','max'].map(id=>({id}))}))
await plugin.setup({model:{list:async()=>({data:modelRows})},session:{hook:(name,fn)=>hooks[name]=fn,context:async()=>messages}})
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
assert.equal(await route('Исправь опечатку: добрый ден'),'gpt-6-luna-fast')
assert.equal(await route('Исправь опечатку в README.md'),astra+'#low')
assert.equal(await route('Исправь опечатку в README.md и добавь раздел'),astra)
assert.equal(await route('Исправь опечатку в README. Затем проведи аудит зависимостей'),astra)
assert.equal(await route('Исправь опечатку: домм. Затем проверь источники.'),astra)
assert.equal(await route('Исправь опечатку в файле с паролями'),astra)
assert.equal(await route('Замени «старое» на «новое».'),astra)
messages=[{type:'user',text:'Исправь опечатку: домм'},{type:'assistant',content:[{type:'text',text:'дом'}]},{type:'user',text:'Замени «дом» на «квартира».'}]
const follow=async()=>{
 const e={agent:'team-lead',model:{id:astra,providerID:'openai',variant:'high'},kind:'primary'}
 await hooks['experimental.model.resolve'](e)
 return e.model.id
}
assert.equal(await follow(),'gpt-6-luna-fast')
messages[2].text='Сделай короче и сверь цифры с Росстатом'
assert.equal(await follow(),astra)
messages[2].text='Сделай короче, сохрани в README.md.'
assert.equal(await follow(),astra)
messages[2].text='Сделай короче, сохрани день, время и бесплатный вход.'
assert.equal(await follow(),'gpt-6-luna-fast')
for(let j=0;j<20;j++)messages.push(messages[1],{type:'user',text:'Сделай чуть короче.'})
assert.equal(await follow(),'gpt-6-luna-fast')
messages.length=3
messages[2].text='Сделай короче.'
messages[1].content.push({type:'tool',name:'patch'})
assert.equal(await follow(),astra)
for(const q of ['Подготовь решение о закупке','Составь план: бюджет на год','продолжай','Составь план: 3D модель','Астра, переведи: hello','Проверь ошибки'])assert.equal(await route(q),astra)
let savedRows=modelRows;modelRows=[]
assert.equal(await route('Переведи: hello'),astra)
modelRows=savedRows
assert.equal(await route('Сократи: заголовок в README.md и сохрани изменения'),astra)
const day=86400000,now=Date.now()
const log=Array.from({length:500},(_,i)=>`✔ scenario ${i} (12.50ms)`).join('\n')+'\nexit code 0'
const original=log.replace('scenario 120','ERROR 120').replace('scenario 330','warning 330').replace('✔ scenario 333 (12.50ms)','ok 42 - disk usage 99% (CRITICAL)')+'\nℹ tests 500\nℹ fail 0'
const part={type:'tool-result',name:'shell',result:{type:'text',value:original}}
const history=[{role:'user',content:[part,{...part,name:'read'},{...part,running:true},{...part,result:{type:'error',value:original}}]}]
const event=()=>({agent:'team-lead',model:{id:astra,providerID:'openai'},tools:{read:{}},system:[],messages:history})
const repeated=event()
const read={...part,name:'read',id:'read-1'}
repeated.messages=[{role:'user',content:[read,{...read,id:'read-2'},{...read,id:'read-3',result:{type:'text',value:original+'changed'}}]}]
await route('Исправь опечатку в README.md')
repeated.model.variant='low'
repeated.tools={read:{},patch:{},shell:{},subagent:{}}
await hooks.context(repeated)
assert.deepEqual(Object.keys(repeated.tools),['read','patch','shell'])
assert.equal(repeated.messages[0].content[0].result.value,original)
assert.match(repeated.messages[0].content[1].result.value,/read-1/)
assert.equal(repeated.messages[0].content[2].result.value,original+'changed')
const stock=merge.parseConfig(readFileSync(new URL('../package/project/opencode.jsonc',import.meta.url),'utf8')).value.agents['team-lead'].system
const fileEdit=event()
fileEdit.model.variant='low'
fileEdit.system.push({type:'text',text:'custom\n'+stock+'\nkeep'})
await hooks.context(fileEdit)
assert.match(fileEdit.system[0].text,/^custom\nЗапрещены рекурсия, push, deploy, покупки.*\nkeep$/)
assert.match(fileEdit.system.at(-1).text,/^Lite: решай самостоятельно.*проверь/)
for(const [q,expect] of [['Вычисли: 357 * 24','8568'],['Отсортируй: -2, 1, 0, -2','-2, -2, 0, 1'],['Вычисли: 100 / 0','Только ответ'],['Вычисли: 999999999999999 * 2','1999999999999998'],['Задача. Только данные условия, без файлов, сети и команд. Если нужно, разрешено не более двух текстовых поручений.','Только ответ']]){
 const e=event()
 e.model.id=await route(q)
 e.system=[{type:'text',text:'custom\n'+stock+'\nkeep'}]
 e.tools.subagent={}
 await hooks.context(e)
 assert.equal(e.system[0].text,'custom\n\nkeep')
 assert.ok(e.system.at(-1).text.includes(expect))
 assert.deepEqual(e.tools,{})
}
for(const q of ['Команда: только текст: сравните цены','Проведи независимое ревью проекта']){
 const e=event()
 e.model.id=await route(q)
 e.tools.subagent={}
 await hooks.context(e)
 assert.ok(e.tools.subagent)
}
for(const [q,tools] of [['Привет',[]],['Вычисли: 123 + 345',[]],['Отсортируй: Б, А',[]],['Сгруппируй: '+Array.from({length:25},(_,i)=>'наименование '+i).join(', '),[]]]){
  const ev=event()
  ev.model.id=await route(q)
  ev.tools.subagent={}
  await hooks.context(ev)
  assert.deepEqual(Object.keys(ev.tools),tools)
}
const lost=event()
const prior=event()
prior.model.id=await route('Переведи: Hello')
prior.messages=[{role:'user',content:[{type:'text',text:'Translate into French'}]},{role:'user',content:[{type:'text',text:'Переведи: Hello'}]}]
await hooks.context(prior)
assert.equal(prior.messages.length,2)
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

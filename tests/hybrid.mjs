// Explicit local integration test; no credentials or remote calls.
import worker from '../package/project/.opencode/helpers/worker.cjs'
import assert from 'node:assert/strict'
const text='Заказ 40 шт., максимум 9 дней. Без НДС. А: цена 1200, доставка 0 за партию, 7 дней. Б: 1150, доставка 4500 за партию, 9 дней. В: 1100, доставка 3000 за партию, 12 дней. Исправление А: цена 1210, срок 8, прочее без изменений.'
const msg={method:'tools/call',params:{name:'worker',arguments:{task:'extract',text}}}
const model=await worker.choose('extract')
const before=Date.now()
const result=await worker.rpc('auto',msg)
assert.ok(!result.isError)
const duration=Date.now()-before
const start=Date.now()
assert.deepEqual(await worker.rpc('auto',msg),result)
const repeat=Date.now()-start
const facts=result.content[0].text
const numbers=facts.match(/\d+/g)?.map(Number)
// Fail closed if facts are missing, reordered or ambiguous in this fixture.
assert.deepEqual(numbers,[40,9,1200,0,7,1150,4500,9,1100,3000,12,1210,8],facts)
assert.match(facts,/А[\s\S]*1200[\s\S]*Б[\s\S]*1150[\s\S]*В[\s\S]*1100[\s\S]*А[\s\S]*1210/u)
const [qty,limit,,shipA,,b,shipB,db,c,shipC,dc,a,da]=numbers
const totals=[['А',a,shipA,da],['Б',b,shipB,db],['В',c,shipC,dc]]
  .map(([id,price,delivery,days])=>({id,total:qty*price+delivery,eligible:days<=limit}))
assert.deepEqual(totals.map(x=>x.total),[48400,50500,47000])
assert.deepEqual(totals.map(x=>x.eligible),[true,true,false])
const best=totals.filter(x=>x.eligible).sort((a,b)=>a.total-b.total)[0]
console.log({model,duration,repeat,totals,best})

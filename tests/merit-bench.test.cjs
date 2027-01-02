'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const path=require('node:path')
const {prepare,score}=require('../tools/astra-merit.cjs')
const domains=['architecture','design','analysis']
const cases=domains.flatMap(k=>require('./merit-'+k+'.cjs'))
const cards=batch=>JSON.parse(batch.prompt.split('\n').at(-1))
const row=card=>cases.find(x=>x.prompt===card.task)
function answers(plan){
  return Object.fromEntries(plan.batches.map(batch=>[batch.id,JSON.stringify(cards(batch).map(card=>{
    const x=row(card)
    const winner=x.expected==='A'?x.a:x.expected==='B'?x.b:null
    return {id:card.id,pick:winner===null?x.expected:card.A===winner?'A':'B',reason:'Контрпример в примере '+card.id}
  }))]))
}

test('every public card is blind, balanced, and mirrored at a distinct position',()=>{
  assert.equal(new Set(cases.map(x=>x.id)).size,18)
  for(const seed of [0,1,42,1234567,-2]){
    const plan=prepare(seed)
    assert.deepEqual(plan,prepare(seed))
    assert.equal(plan.requests,0)
    assert.equal(plan.batches.length,6)
    const seen=new Map(),key=answers(plan)
    for(const batch of plan.batches){
      assert.deepEqual(JSON.parse(key[batch.id]).map(x=>x.pick).sort(),['A','A','B','B','neither','tie'])
      const data=cards(batch)
      assert.deepEqual(data.map(x=>x.id),[1,2,3,4,5,6])
      for(const d of domains)assert.equal(data.filter(x=>x.domain===d).length,2)
      for(const item of data){
        assert.deepEqual(Object.keys(item).sort(),['A','B','domain','id','task'])
        const sample=row(item)
        assert.equal(item.domain,sample.domain)
        assert.deepEqual([sample.a,sample.b].sort(),[item.A,item.B].sort())
        assert(!batch.prompt.includes(sample.id)&&!batch.prompt.includes(sample.reason))
        if(seen.has(sample.id)){
          const first=seen.get(sample.id)
          assert.notEqual(first.id,item.id)
          assert.equal(first.A,item.B)
          assert.equal(first.B,item.A)
        }else seen.set(sample.id,item)
      }
    }
    assert.equal(seen.size,18)
  }
  assert.notDeepEqual(prepare(9),prepare(10))
  assert.throws(()=>prepare(1.5))
})

test('all decisions counted against a fixed denominator, including ties and dual failures',()=>{
  const plan=prepare(0),replies=answers(plan),s=score(plan,replies)
  assert.equal(s.total,36)
  assert(s.complete&&s.correct===36&&s.checked===36&&s.accuracy===1)
  assert(s.consistent===18&&s.bothCorrect===18&&s.paired===18)
  for(const k of domains)assert.equal(s.byDomain[k].correct,12)
  for(const k of ['tie','neither'])assert.equal(s.byExpected[k].bothCorrect,3)
  assert.deepEqual(s.errors,[])
  const biased=Object.fromEntries(Object.entries(replies).map(([id,raw])=>[id,JSON.stringify(JSON.parse(raw).map(x=>({...x,pick:'A'})))]))
  const result=score(plan,biased)
  assert(result.complete&&result.checked===36&&result.paired===18)
  assert.equal(result.correct,12)
  assert.equal(result.consistent,0)
  assert.equal(result.bothCorrect,0)
  assert(result.errors.every(x=>x.id&&x.reference))
  const incomplete=score(plan,{'batch-1':replies['batch-1']})
  assert.equal(incomplete.checked,6)
  assert.equal(incomplete.accuracy,6/36)
  assert(!incomplete.complete&&incomplete.paired===0)
})

test('invalid JSON, duplicate keys, missing and repeated IDs, weak reasons and schema extras fail closed',()=>{
  const plan=prepare(14),replies=answers(plan),key=plan.batches[0].id
  const inspect=raw=>score(plan,{...replies,[key]:raw})
  for(const raw of ['{}','not JSON',replies[key].replace('"id":1','"id":5,"\\u0069d":1'),
    replies[key].replace('"id":2','"id":0'),replies[key].replace('"id":2','"id":"2"')]){
    assert.equal(inspect(raw).checked,30)
  }
  const items=JSON.parse(replies[key]),head=items[0],tail=items.slice(1)
  const review=x=>inspect(JSON.stringify([x,...tail]))
  assert.equal(inspect(JSON.stringify(tail)).checked,35)
  assert.equal(review({...head,id:2}).checked,34)
  assert.equal(review({...head,reason:tail[0].reason}).checked,34)
  for(const delta of [{pick:'yes'},{extra:true},{reason:''},{reason:null},{reason:'всё верно'},
    {reason:'Оба варианта подходят.'},{reason:'All good.'},{reason:'example '.repeat(19)}]){
    const s=review({...head,...delta})
    assert.equal(s.checked,35,JSON.stringify(delta))
    assert.equal(s.correct,35)
    assert(!s.complete&&s.bothCorrect===17)
    assert.equal(s.errors[0].id,row(cards(plan.batches[0])[0]).id)
  }
  assert.equal(score(plan,{...replies,unknown:'[]'}).complete,false)
  assert.throws(()=>score({...plan,seed:42},replies))
})

test('CLI is local by default, does not output keys or calls',()=>{
  const raw=execFileSync(process.execPath,[path.resolve(__dirname,'../tools/astra-merit.cjs')],{encoding:'utf8'})
  assert.deepEqual(JSON.parse(raw),{seed:1,requests:0,mode:'offline',cases:18,batches:6})
})

'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {generate,grade}=require('./operations.cjs')

test('operations uses six reproducible single-turn cases with external grading',()=>{
  const tasks=generate(5179)
  assert.deepEqual(generate(5179),tasks)
  assert.notDeepEqual(generate(5180).map(t=>t.turns),tasks.map(t=>t.turns))
  assert.equal(new Set(tasks.map(t=>t.id)).size,6)
  assert.deepEqual(tasks.map(t=>t.kind),['estimate','percent','projection','versions','schedule','inbox'])
  assert.ok(tasks.every(t=>t.turns.length===1&&t.requireReview===false))
  for(const seed of [-1,24.5,null,undefined,NaN,'12',2**32])assert.throws(()=>generate(seed),RangeError)
  for(const seed of [0,1,2,5179,0xffffffff]){
    for(const task of generate(seed)){
      const answer=JSON.stringify(task.expected)
      assert.ok(grade(task,answer))
      assert.equal(grade(task,'Ответ '+answer),false)
      assert.equal(grade(task,answer+'\n'+answer),false)
      assert.equal(grade(task,null),false)
    }
  }
})

test('worked examples cover all operations and reject changed types, order and duplicate keys',()=>{
  const [quote,raise,stock,versions,meeting,inbox]=generate(5179)
  assert.ok(grade(quote,'48471'))
  assert.ok(grade(raise,'35948'))
  assert.ok(grade(stock,'[{"stock":63,"sku":"B-581"},{"sku":"M-800","stock":0},{"sku":"K-776","stock":28},{"sku":"A-559","stock":42}]'))
  assert.ok(grade(versions,'{"changes":["R219","R168"], "base":"R854"}'))
  assert.ok(grade(meeting,'{"start":"09:45","end":"10:15"}'))
  assert.ok(grade(inbox,'["C298","C488"]'))
  assert.ok(grade(generate(2)[4],'{"start":"13:00","end":"14:00"}'))
  for(const invalid of ['"48471"','48471.0','48471.00000000000001','48471 ₽','48471e0'])assert.ok(!grade(quote,invalid))
  assert.ok(!grade(stock,JSON.stringify(stock.expected.slice(1))))
  assert.ok(!grade(stock,JSON.stringify(stock.expected).replace('"stock":0','"stock":1,"stock":0')))
  assert.ok(!grade(versions,'{"base":"R854","changes":["R168","R219"]}'))
  assert.ok(!grade(meeting,'{"start":"09:45","end":"10:15","room":"2"}'))
  assert.ok(!grade(meeting,'{"start":"09:30","\\u0073tart":"09:45","end":"10:15"}'))
  assert.ok(!grade(inbox,'["C488","C298"]'))
})

test('reasoning oracles agree with independent traversal and minute-by-minute scheduling',()=>{
  const minute=t=>60*Number(t.slice(0,2))+Number(t.slice(3))
  const stamp=t=>new Date(t*60000).toISOString().slice(11,16)
  for(let seed=0;seed<100;seed++){
    const [,,,versions,meeting]=generate(seed)
    const graph=versions.turns[0]
    const parents=new Map(Array.from(graph.matchAll(/(R\d+) ← (R\d+)/g),m=>[m[1],m[2]]))
    const [published,proposed]=graph.match(/Опубликована (R\d+), к выпуску предложена (R\d+)/).slice(1)
    function ancestors(v){
      const ids=[]
      while(v){
        assert.ok(!ids.includes(v))
        ids.push(v)
        v=parents.get(v)
      }
      return ids
    }
    const a=ancestors(published),b=ancestors(proposed)
    const base=a.find(id=>b.includes(id))
    assert.ok(base)
    assert.deepEqual(versions.expected,{base,changes:b.slice(0,b.indexOf(base)).reverse()})
    const slots=Array.from(meeting.turns[0].matchAll(/(\d\d:\d\d)–(\d\d:\d\d)/g),m=>[minute(m[1]),minute(m[2])])
    const duration=Number(meeting.turns[0].match(/(\d+) минут/)[1])
    let start=0
    while(start<1440&&slots.filter(([x,y])=>start>=x&&start+duration<=y).length!==3)start++
    assert.ok(start<1440)
    assert.deepEqual(meeting.expected,{start:stamp(start),end:stamp(start+duration)})
  }
})

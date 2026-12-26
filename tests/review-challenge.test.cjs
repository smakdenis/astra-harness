'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {generate,grade}=require('./review-challenge.cjs')

test('challenge keeps the six-task, eight-turn budget and separates answers',()=>{
  for(const seed of [-1,2**32,1.1,'421',null,NaN])assert.throws(()=>generate(seed),RangeError)
  for(const seed of [0,1,421,4294967295]){
    const tasks=generate(seed)
    assert.deepEqual(tasks,generate(seed))
    assert.equal(tasks.length,6)
    assert.equal(new Set(tasks.map(t=>t.id)).size,6)
    assert.equal(tasks.flatMap(t=>t.turns).length,8)
    assert.equal(tasks.filter(t=>t.turns.length===2).length,2)
    assert.equal(tasks.filter(t=>t.turns.some(s=>s.includes('Нужна независимая проверка'))).length,2)
    for(const t of tasks){
      assert.ok(t.turns.every(s=>typeof s==='string'&&s.trim()&&!s.includes(JSON.stringify(t.expected))))
      assert.ok(grade(t,JSON.stringify(t.expected)))
      assert.equal(grade(t,JSON.stringify(t.expected)+' ok'),false)
    }
  }
  for(const [i,t] of generate(421).entries())assert.notDeepEqual(t.turns,generate(422)[i].turns)
})

test('worked examples cover amendments, shared references, deadlines and separate packing',()=>{
  const tasks=generate(421)
  const answers=[
    {due:32200,total:34600}, // 17 at 1900, below threshold, plus 2300 less 2400
    {guests:18,free:20}, // 45 seats minus 7 staff and 18 guests
    [23,28,30,56,30],
    {id:'B',total:22500}, // C is cheaper but too late
    {first:15,second:13}, // 173580 and 146630 cm² including overage
    {ref:'T-595',amount:233000,due:'2027-03-21'}
  ]
  for(const [i,t] of tasks.entries())assert.ok(grade(t,JSON.stringify(answers[i])),t.id)
  assert.equal(grade(tasks[1],'{"guests":18,"free":12}'),false)
  assert.equal(grade(tasks[2],'[16,28,37,56,30]'),false)
  assert.equal(grade(tasks[3],'{"id":"C","total":16900}'),false)
  assert.equal(grade(tasks[4],'{"first":14,"first":15,"second":13}'),false)
  assert.equal(grade(tasks[5],'{"ref":"T-595","amount":213000,"due":"2027-03-23"}'),false)
  assert.ok(grade(generate(0)[0],'{"total":50880,"due":47680}')) // quantity increased, discount applies
  assert.ok(grade(generate(52)[3],'{"id":"D","total":73200}')) // D and A tie, D finishes earlier
})
test('a correct final answer cannot cover an incorrect first turn',()=>{
  const {initialAnswers}=require('./review-challenge.cjs')
  const first=initialAnswers(5179)
  assert.deepEqual(first.get('revised-order'),{total:33600,due:32600})
  assert.deepEqual(first.get('release-reservation'),{guests:11,free:25})
  for(const t of generate(5179).filter(t=>t.turns.length>1)){
    assert.equal(grade({expected:first.get(t.id)},JSON.stringify(t.expected)),false)
    assert.equal(grade({expected:first.get(t.id)},JSON.stringify(first.get(t.id))),true)
  }
})

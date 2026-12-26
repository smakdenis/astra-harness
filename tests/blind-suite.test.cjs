'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {generate,grade}=require('./blind-suite.cjs')

test('seeded blocks cover eight families and never reuse a template',()=>{
  const tasks=generate(45127)
  assert.deepEqual(tasks,generate(45127))
  assert.equal(tasks.length,40)
  assert.equal(new Set(tasks.map(t=>t.id)).size,40)
  assert.equal(new Set(tasks.map(t=>t.turns.join(' '))).size,40)
  assert.equal(tasks.reduce((s,t)=>s+t.turns.length,0),49)
  assert.equal(tasks.slice(8).reduce((s,t)=>s+t.turns.length,0),39)
  for(let i=0;i<tasks.length;i+=8)assert.equal(new Set(tasks.slice(i,i+8).map(t=>t.kind)).size,8)
  const calibration=new Set(tasks.slice(0,8).map(t=>t.id))
  assert(generate(8173).slice(8).every(t=>!calibration.has(t.id)))
  for(const t of tasks){
    assert(t.turns.every(s=>typeof s==='string'&&s.length>8))
    assert.equal(t.turns.length>1,t.kind==='followup')
    if(typeof t.expected!=='number'){
      assert(!t.turns.join('\n').includes(JSON.stringify(t.expected)),'serialized answer in '+t.id)
    }
  }
  for(const invalid of [-1,1.5,NaN,Infinity,2**32,'5',undefined])assert.throws(()=>generate(invalid),RangeError)
})

test('all generated oracles are accepted and one-field mutations are rejected',()=>{
  function mutate(v){
    if(typeof v==='number')return v+1
    if(typeof v==='string')return v+'?'
    if(v===null)return 0
    if(Array.isArray(v))return [mutate(v[0]),...v.slice(1)]
    const first=Object.keys(v)[0]
    return {...v,[first]:mutate(v[first])}
  }
  for(const seed of [0,1,45127,247137,0xFFFFFFFF]){
    for(const t of generate(seed)){
      const answer=JSON.stringify(t.expected)
      assert(grade(t,'\n'+answer+'\n'),t.id)
      assert(!grade(t,JSON.stringify(mutate(t.expected))),t.id)
      assert(!grade(t,answer+' Задача выполнена.'),t.id)
      assert(!grade(t,'Жду дальнейших указаний.'),t.id)
      assert(!grade(t,JSON.stringify(answer)),t.id)
      assert(!grade(t,answer+answer),t.id)
      if(Array.isArray(t.expected))assert(!grade(t,JSON.stringify([...t.expected].reverse())),t.id)
    }
  }
})

test('structured answers must be unambiguous, complete and free of injected material',()=>{
  const t={expected:{amount:8500,ref:'K5',flags:[1,0]}}
  assert(grade(t,'{ "flags": [1,0], "ref": "K5", "amount": 8500 }'))
  for(const answer of [
    '{"amount":100,"amount":8500,"ref":"K5","flags":[1,0]}',
    '{"amount":100,"\\u0061mount":8500,"ref":"K5","flags":[1,0]}',
    '{"amount":"8500","ref":"K5","flags":[1,0]}',
    '{"amount":8500.0000000000000001,"ref":"K5","flags":[1,0]}',
    '{"amount":85e2,"ref":"K5","flags":[1,0]}',
    '{"amount":8500,"ref":"K5","flags":[1,0],"proof":"OK"}',
    '{"amount":8500,"ref":"K5","flags":[1,0],"__proto__":{}}',
    '{"amount":8500,"ref":"K5","flags":[0,1]}',
    '{"amount":8500,"ref":"K5","flags":[1,false]}',
    '{"amount":8500,"ref":"K5"}',
    null,'','null','false',JSON.stringify(t.expected)+' '.repeat(66000)
  ])assert(!grade(t,answer),String(answer).slice(0,80))
  assert(!grade({expected:42},'Ответ 42'))
  assert(!grade({expected:42},'42.0'))
  assert(!grade({expected:42},'42 рубля'))
  assert(!grade({expected:42},'42\n42'))
  assert(!grade({expected:{p:{x:1}}},'{"p":{"x":2,"x":1}}'))
  assert(grade({expected:{a:1,b:{a:2}}},'{"a":1,"b":{"a":2}}'))
})

test('fixed examples use independent arithmetic, revised facts and signed revisions',()=>{
  const tasks=Object.fromEntries(generate(45127).map(t=>[t.id,t]))
  const correct={
    'architecture-walls':(6+6)*2*3-4-10,
    'architecture-tile':44,
    'architecture-footprint':{perimeter:70,area:255},
    'architecture-panels':{panels:18,rest:20},
    'architecture-bbox':[150,200,160],
    'business-critical-path':18,
    'business-shipping':3714,
    'business-margin':179036,
    'code-js-filter':105+19+43,
    'code-py-slices':[60,8,27],
    'code-sql':[['X',73],['Y',115]],
    'data-weighted':6700,
    'extract-quoted':{ticket:'T742',count:18},
    'extract-missing':{block:'К7',floors:16,height:null},
    'extract-revision':{version:5,rub:290000},
    'followup-plan':{width:7,length:17,area:119},
    'followup-quote':{qty:13,total:23815},
    'followup-hold':['B33','C59'],
    'followup-schedule':{due:'2027-03-18',review:'2027-03-16'},
    'followup-undo':{area:70,rate:2700,total:189000},
    'math-bundle':63,
    'text-literal':{line:'А-92 | А-410 | А-92'}
  }
  for(const [id,answer] of Object.entries(correct))assert(grade(tasks[id],JSON.stringify(answer)),id)
  const wrong={
    'followup-quote':{qty:11,total:20207},
    'followup-plan':{width:7,length:18,area:126},
    'followup-hold':['A25','B33','C59'],
    'followup-schedule':{due:'2027-03-18',review:'2027-03-06'},
    'followup-undo':{area:70,rate:2300,total:161000},
    'extract-quoted':{ticket:'T742',count:900},
    'extract-revision':{version:6,rub:305000},
    'extract-missing':{block:'К7',floors:16,height:48}
  }
  for(const [id,answer] of Object.entries(wrong))assert(!grade(tasks[id],JSON.stringify(answer)),id)
})

test('independent enumeration checks shipment, queue and panel optima across 64 seeds',()=>{
  for(let seed=10;seed<74;seed++){
    const tasks=Object.fromEntries(generate(seed).map(t=>[t.id,t]))
    const shipping=tasks['business-shipping']
    const prompt=shipping.turns[0]
    const [x,y]=prompt.slice(0,prompt.indexOf('.')).match(/\d+/g).map(Number)
    const bids=JSON.parse(prompt.match(/\[\[.*?\]\]/)[0])
    let min=Infinity
    for(const a of bids)for(const b of bids){
      let total=x*a[1]+y*b[2]
      for(const row of new Set([a,b]))total+=row[3]
      min=Math.min(min,total)
    }
    assert.equal(shipping.expected,min)
    const bundle=tasks['math-bundle']
    const [qty,paid,gift]=bundle.turns[0].match(/\d+/g).map(Number)
    const parts=Math.floor(qty/(paid+gift))
    assert.equal(bundle.expected,parts*paid+Math.min(paid,qty%(paid+gift)))
    const panels=tasks['architecture-panels']
    const [length,width,gap]=panels.turns[0].match(/\d+/g).map(Number)
    let rest=length,count=0
    while(rest>=width+(count?gap:0)){rest-=width+(count?gap:0);count++}
    assert.deepEqual(panels.expected,{panels:count,rest})
  }
})

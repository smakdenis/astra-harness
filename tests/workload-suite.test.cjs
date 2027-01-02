'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {generate,grade,gradeTurn,initialAnswers}=require('./workload-suite.cjs')
const {analyse,validate,wantsReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')

test('workload is reproducible and every turn has a separate external grading key',()=>{
  const tasks=generate(21021)
  assert.deepEqual(tasks,generate(21021))
  assert.equal(new Set(tasks.map(x=>x.id)).size,12)
  assert.equal(tasks.flatMap(x=>x.turns).length,14)
  assert.deepEqual(tasks.filter(x=>x.requireReview).map(x=>x.id),['lobby-path','income-reconcile','api-bug','evidence-dispute'])
  const alternate=generate(21022)
  for(const [i,t] of tasks.entries())assert.notDeepEqual(t.turns,alternate[i].turns)
  assert.deepEqual([...initialAnswers(21021).keys()],['facade-grid','finish-quote'])
  for(const seed of [-1,0.2,2**32,null,NaN,'15',undefined])assert.throws(()=>generate(seed),RangeError)
  for(const seed of [0,21021,0xffffffff]){
    for(const t of generate(seed)){
      for(const [i,prompt] of t.turns.entries()){
        const answer=JSON.stringify(i===t.turns.length-1?t.expected:t.initial)
        assert.equal(gradeTurn(t,i,answer),true)
        assert.equal(gradeTurn(t,i,'Ответ '+answer),false)
        assert.equal(gradeTurn(t,i,answer+'\n'+answer),false)
        assert.equal(gradeTurn(t,i,null),false)
        assert.ok(!prompt.includes('referenceAnswer'))
      }
      for(const i of [-1,t.turns.length,'0',0.5])assert.equal(gradeTurn(t,i,JSON.stringify(t.expected)),false)
      if(t.turns.length===2){
        assert.equal(gradeTurn(t,0,JSON.stringify(t.expected)),false)
        assert.equal(gradeTurn(t,1,JSON.stringify(t.initial)),false)
      }
    }
  }
})

test('actual Auto analysis matches independent review obligations on both arms, including follow-ups',()=>{
  for(const seed of [0,21021,0xffffffff]){
    for(const t of generate(seed)){
      const history=[]
      for(const [i,text] of t.turns.entries()){
        history.push({text})
        const route=analyse(history)
        const tag=t.id+' at '+seed+' turn '+i
        const review=t.requireReview&&i===t.turns.length-1
        assert.equal(route.independent,review,tag)
        assert.equal(wantsReview(route),review,tag)
        assert.equal(route.tools,false,tag)
        assert.equal(route.startIndex,0,tag)
        assert.equal(route.stopped,false,tag)
        assert.equal(route.historyOnly??false,false,tag)
        const answer=JSON.stringify(i===t.turns.length-1?t.expected:t.initial)
        assert.equal(validate(route,answer).ok,true,tag)
        history.at(-1).previousReply=answer
      }
    }
  }
})

test('worked examples reject one-centimetre overlaps, stale estimates, wrong patches and unsupported source claims',()=>{
  const [lobby,panels,grid,income,quote,stock,code,sources,focus,csv,planning,count]=generate(21021)
  const exact=[
    [lobby,['A','B','C','F'],['A','B','C','E','F']],
    [panels,{free:76,count:17},{free:105,count:20}],
    [grid,[2,2,1,3,3],[3,2,1,3,3]],
    [income,{duplicate:'P22',net:126700,credited:128000},{duplicate:'P22',net:128000,credited:128000}],
    [quote,{due:66688,total:73688},{due:59688,total:73688}],
    [stock,[['B',18],['A',2],['D',1]],[['A',2],['B',18],['D',1]]],
    [code,{after:'steel',patch:1,before:'wood'},{after:'steel',patch:2,before:'wood'}],
    [sources,{sources:['C','D'],floor:8,width:null},{sources:['C','D'],floor:8,width:205}],
    [focus,['logo','help','gallery','help'],['logo','help','quote','help']],
    [csv,{room:'Зал, ось "4"',count:27},{room:'Зал, ось 4',count:27}],
    [planning,{start:15,finish:16},{start:26,finish:27}],
    [count,174,'174']
  ]
  for(const [task,pass,fail] of exact){
    assert.ok(grade(task,JSON.stringify(pass)),task.id)
    assert.equal(grade(task,JSON.stringify(fail)),false,task.id)
  }
  assert.ok(gradeTurn(panels,0,'{"count":20,"free":105}'))
  assert.ok(gradeTurn(quote,0,'{"total":78776,"due":71776}'))
  // JSON.parse alone would silently accept the final key and round a near miss.
  assert.ok(!grade(quote,'{"total":0,"\\u0074otal":73688,"due":66688}'))
  assert.ok(!grade(quote,'{"total":73688.0000000000000001,"due":66688}'))
  assert.ok(!grade(code,'{"before":"wood","patch":1,"after":"steel","run":true}'))
  assert.ok(!grade(sources,'{"sources":["C","D"],"floor":8,"width":"null"}'))
  assert.ok(!grade(count,'1'.repeat(5000)))
})

test('cross-check geometry, grid boundaries, duplicate receipts and version conflicts directly from 100 synthetic briefs',()=>{
  const numbers=s=>s.match(/-?\d+/g).map(Number)
  for(let seed=0;seed<100;seed++){
    const [lobby,panels,grid,income,,,,sources]=generate(seed)
    const [,,zero,d,x,l,r,,h,dx,dy]=numbers(lobby.turns[0])
    assert.equal(zero,0)
    const valid=[]
    for(const [,id,a,b] of lobby.turns[0].matchAll(/([A-I])\((-?\d+),(-?\d+)\)/g)){
      const u=Number(a),v=Number(b)
      const overlapX=Math.max(0,Math.min(u+dx,r)-Math.max(u,l))
      const overlapY=Math.max(0,Math.min(v+dy,h)-Math.max(v,0))
      if(u>=0&&u+dx<=x&&v>=0&&v+dy<=d&&overlapX*overlapY===0)valid.push(id)
    }
    assert.ok(grade(lobby,JSON.stringify(valid)))
    const [wall,margin,panel,gap]=numbers(panels.turns[0])
    const [revised]=numbers(panels.turns[1])
    for(const [i,g] of [gap,revised].entries()){
      let free=wall-panel,count=1
      while(free-panel-g>=2*margin){free-=panel+g;count++}
      assert.ok(gradeTurn(panels,i,JSON.stringify({count,free})))
    }
    const [pad,breakpoint,sidebar,card,spacing,...widths]=numbers(grid.turns[0])
    const capacities=widths.map(width=>{
      let widthUsed=2*pad+(width>=breakpoint?sidebar+spacing:0),n=0
      while(widthUsed+card<=width){widthUsed+=card+spacing;n++}
      return n
    })
    assert.ok(grade(grid,JSON.stringify(capacities)))
    const seen=new Set()
    let duplicate,credited=0,net=0
    for(const [,id,status,amount] of income.turns[0].matchAll(/([A-Z]\d+), (\p{L}+), (\d+)/gu)){
      if(seen.has(id)){duplicate=id;continue}
      seen.add(id)
      if(status==='зачислен'){credited+=Number(amount);net+=Number(amount)}
      if(status==='возвращён')net-=Number(amount)
    }
    assert.ok(grade(income,JSON.stringify({credited,net,duplicate})))
    const all=JSON.parse(sources.turns[0].match(/\[\[.+?\]\]/)[0])
    const approved=all.filter(row=>row[1]==='утверждено').sort((a,b)=>b[2]-a[2])
    const used=approved.filter(row=>row[2]===approved[0][2])
    const common=i=>used.every(row=>row[i]===used[0][i])?used[0][i]:null
    assert.ok(grade(sources,JSON.stringify({width:common(3),floor:common(4),sources:used.map(row=>row[0]).sort()})))
  }
})

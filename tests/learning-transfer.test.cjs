'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const base='../package/project/.opencode/plugins/astra-auto/'
const {analyse,policy,inventory,select,refKey}=require(base+'core.ts')
const {verifiedFeedback,adaptiveRoute,statistics,learningScope}=require(base+'research.ts')
const p=policy({providers:['fixture','other'],maxRequests:4})
const model=(id,providerID='fixture',variant='low')=>({
  id,providerID,enabled:true,variants:[{id:variant}],capabilities:{input:['text'],output:['text']},
  limit:{context:64000,output:8192}
})
const pool=inventory([model('a'),model('b'),model('c'),model('x','other')],p)
const [a,b,c,x]=pool.map(v=>refKey(v.ref))
const task=text=>analyse([{text}])
const sample=task('Код заказа 42. Верни только целое число.')
const run=(id)=>({role:'worker',stage:'execution',actual:id,requested:id,requests:1,tokens:null})
const verdict=(ids)=>ids.map((ref,i)=>({ref,result:i===ids.length-1?'format-pass':'rejected'}))
function trial(t=sample,ids=[a,b],config=p,catalog=pool){
  return {accepted:true,feedback:verifiedFeedback(t,config,catalog,ids.map(run),verdict(ids),true)}
}
const train=n=>Array.from({length:n},()=>trial())
const choose=rows=>adaptiveRoute(sample,p,pool,rows)

test('paired corrections predict only the same output contract and never authorize a model',()=>{
  assert.equal(select(pool,sample,p).ranked[0].key,a)
  assert(!choose(train(2)))
  const rows=train(3)
  assert.equal(choose(rows).to,b)
  assert.equal(choose(rows).corrections,3)
  assert.equal(choose(rows).from,a)
  assert(!choose([...rows,trial(sample,[a])]))
  assert(!choose([...rows,trial(sample,[b,a])]))
  assert(!choose([...rows,trial(sample,[a,c])]))
  assert(!choose([...rows,...Array.from({length:200},()=>({accepted:false}))]))
  for(const other of ['Код заказа 42. Верни только число.','Назови столицу Италии. Только JSON-объект.',
    'Расскажи о Луне','Сколько букв в слове луна? Только целое число.']){
    assert(!adaptiveRoute(task(other),p,pool,rows),other)
  }
  for(const locked of [{choice:{required:true}},{risk:true},{tools:true},{historyOnly:true},
    {statusOnly:true},{modalities:['file']},{independent:true},{solo:true},{stopped:true},{complex:true}]){
    assert(!learningScope({...sample,...locked},p))
  }
  for(const config of [{...p,prefer:[a]},{...p,maxRequests:2},{...p,research:false}]){
    assert(!adaptiveRoute(sample,config,pool,rows))
  }
  for(const catalog of [pool.filter(v=>refKey(v.ref)!==b),pool.map((v,i)=>i===1?{...v,alias:'replaced'}:v),
    pool.map((v,i)=>i===1?{...v,context:5}:v),pool.map((v,i)=>i===1?{...v,price:999}:v),
    pool.map((v,i)=>({...v,price:i+1}))]){
    assert(!adaptiveRoute(sample,p,catalog,rows))
  }
})

test('a failed adapted call or reverse correction resets the evidence requirement',()=>{
  const rows=train(3),reverse=trial(sample,[b,a]),last=rows[0].feedback
  const revoked={accepted:false,adapted:true,feedback:{scope:last.scope,first:last.correctedBy,withdrawn:true}}
  assert.deepEqual(verifiedFeedback(sample,p,pool,[run(b)],[],false,true),revoked.feedback)
  for(const reset of [reverse,revoked]){
    assert(!choose([...rows,reset]))
    assert(!choose([...rows,reset,...train(2)]))
    assert.equal(choose([...rows,reset,...train(3)]).to,b)
  }
  assert(!adaptiveRoute(task('Когда был основан город? Верни только целое число.'),p,pool,rows))
})

test('no adaptation from mismatches, transport retries, reviews, provider changes or unverified turns',()=>{
  const trace=verdict([a,b])
  const pair=(attempts,steps=trace,accepted=true)=>verifiedFeedback(sample,p,pool,attempts,steps,accepted)
  for(const delta of [{actual:null},{actual:b},{stage:'review'},{role:'review'},{requests:2},{retries:1}]){
    assert(!pair([{...run(a),...delta},run(b)]))
  }
  for(const reason of ['failed','printed-tool','promise-only','incomplete','review-veto']){
    assert(!pair([run(a),run(b)],[{ref:a,result:reason},trace[1]]))
  }
  assert(!trial(sample,[a,x]).feedback)
  assert(!trial(sample,[a,a]).feedback)
  assert(!pair([run(a),run(b)],trace,false))
  assert(!pair([run(a)],trace))
  assert(!adaptiveRoute(sample,p,pool,train(3).map(row=>({...row,accepted:false}))))
  assert.doesNotMatch(JSON.stringify(train(3)),/fixture|Код|заказа|#low|message|prompt|answer/i)
  assert.equal(statistics(train(3).map(row=>({...row,requests:2,retries:1,reviews:0,tokens:null,
    uncached:null,kind:'text',ms:1,routes:[]}))).corrections,3)
})

test('held-out shapes and local arithmetic are separate even after many route changes',()=>{
  const arithmetic=task('Вычисли 2+2'),remote={...p,localExact:false}
  assert(!learningScope(arithmetic,p))
  const exact=Array.from({length:4},()=>trial(arithmetic,[a,b],remote))
  assert.equal(adaptiveRoute(task('Вычисли 123+84'),remote,pool,exact).to,b)
  assert(!adaptiveRoute(arithmetic,p,pool,exact))
  for(let n=1;n<=64;n++){
    const obj=task('Выбери цвет '+n+'. Только JSON-объект.')
    const arr=task('Выбери цвет '+n+'. Только JSON-массив.')
    const cases=Array.from({length:3},()=>trial(obj))
    assert.equal(adaptiveRoute(obj,p,pool,cases).to,b)
    assert(!adaptiveRoute(arr,p,pool,cases))
    assert(!adaptiveRoute(sample,p,pool,cases))
    assert.equal(adaptiveRoute(obj,p,pool,[...train(n),...cases]).to,b)
  }
})

test('all 4096 six-turn sequences obey the five-observation window and reset after an adverse result',()=>{
  // The oracle uses two queues of outcomes, independent of stored fingerprints.
  const examples=[trial(sample,[a]),trial(sample,[a,b]),trial(sample,[a,c]),trial(sample,[b,a])]
  for(let n=0;n<4096;n++){
    const records=[],bHistory=[],cHistory=[]
    for(let i=0;i<6;i++){
      const event=(n>>>(2*i))&3
      records.push(examples[event])
      if(event===3){bHistory.length=0;continue}
      for(const queue of [bHistory,cHistory]){
        queue.push(event)
        if(queue.length>5)queue.shift()
      }
    }
    const wins=(queue,id)=>queue.at(-1)===id&&queue.filter(x=>x===id).length>=3
    const expected=wins(bHistory,1)?b:wins(cHistory,2)?c:undefined
    assert.equal(choose(records)?.to,expected,'sequence '+n)
  }
})

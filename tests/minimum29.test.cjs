'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {linearMinimum}=require('../package/project/.opencode/plugins/astra-auto/deterministic.ts')
const {analyse,defaultPolicy,complexity,localOrder,strongerWriter}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const base={items:'DCBA',rules:[],weights:[['A','B',3]]}
test('bounded arrangement solver checks ordering, exact sum, ties and malformed inputs',()=>{
  assert.deepEqual(JSON.parse(linearMinimum(base).answer),{order:'ABCD',cost:3})
  for(const bad of [{items:'AABC'},{items:'ABCDEFGHIJ'},{code:'bad'},{weights:[['A','B',-1]]},
    {weights:[['A','Z',2]]},{weights:[['A','B',1e308]]},{weights:[]},{rules:[['in','A',[0]]]},
    {rules:[['minGap','A','A',1]]},{rules:[['before','D','B',0]]},{rules:[['x','B','C']]},
    {rules:[['before','A','D'],['before','D','A']]}])assert.equal(linearMinimum({...base,...bad}),undefined)
})
test('independent enumeration agrees on 60 weighted layouts including infeasible constraints',()=>{
  for(let i=1;i<=60;i++){
    const spec={items:'ABCDE',rules:[['before','A','D'],['in','B',[i%5+1,3]],['maxGap','E','A',i%3+1],
      ['minGap','B','C',i%4+1],['sumNot','D','C',i%8+2]],weights:[['D','B',i],['C','E',3],['A','D',2]]}
    const ok=[]
    for(let n=0;n<3125;n++){
      const digits=n.toString(5).padStart(5,'0')
      if(new Set(digits).size!==5)continue
      const [a,b,c,d,e]=[...digits].map(v=>Number(v)+1)
      if(a>=d||b!==i%5+1&&b!==3||Math.abs(e-a)>i%3+1||Math.abs(b-c)<i%4+1||d+c===i%8+2)continue
      ok.push({order:[...'12345'].map(p=>'ABCDE'[digits.indexOf(String(p-1))]).join(''),cost:i*Math.abs(d-b)+3*Math.abs(c-e)+2*(d-a)})
    }
    ok.sort((x,y)=>x.cost-y.cost||x.order.localeCompare(y.order))
    const result=linearMinimum(spec)
    assert.equal(result?.feasible??0,ok.length)
    assert.deepEqual(result&&JSON.parse(result.answer),ok[0])
  }
})
test('short corrections keep constrained math priority and respect local solver policy',()=>{
  const question='Рассчитай расстояния между 6 точками. Минимизируй сумму с ограничениями, при равенстве выбери лексикографически первую. Только JSON order cost.'
  const t=analyse([{text:question},{text:'Поправка: B после C. Остальные условия прежние.'}])
  assert(complexity(t)>=2)
  assert(localOrder(t,defaultPolicy))
  assert(!localOrder(t,{...defaultPolicy,localExact:false}))
  assert(!localOrder({...t,tools:true},defaultPolicy))
  assert(!localOrder({...t,strict:'number'},defaultPolicy))
  const model=(alias,variant,providerID='fixture')=>({ref:{providerID,id:alias,variant},alias,local:true,context:64000,maxInput:64000,output:8192,input:['text']})
  const weak=model('gpt-6.1-terra','medium'),strong=model('gpt-6.2-sol','high'),models=[weak,strong,model('gpt-6.3-astra','high','other')]
  assert.equal(strongerWriter(models,t,defaultPolicy,[weak],1024,2),strong)
  for(const task of [{choice:{required:true}},{risk:true},{tools:true},{historyOnly:true}]){
    assert(!strongerWriter(models,{...t,...task},defaultPolicy,[weak],1024,2))
  }
  assert(!strongerWriter(models,t,defaultPolicy,[weak,strong],1024,2))
  assert(!strongerWriter(models,t,defaultPolicy,[weak],1024,1))
})
test('a same-fit older writer is not an upgrade after a failed review',()=>{
  const task=analyse([{text:'Вычисли расстояние. Минимизируй сумму с ограничениями. Нужна независимая проверка. Только JSON order cost.'}])
  const candidate=(alias,variant='high')=>({ref:{providerID:'fixture',id:alias,variant},alias,local:true,context:64000,maxInput:64000,output:8192,input:['text']})
  const prior=candidate('gpt-6.2-sol'),older=candidate('gpt-6.1-sol'),next=candidate('gpt-6.3-astra')
  const pick=(...pool)=>strongerWriter(pool,task,defaultPolicy,[prior],4096,2)
  assert.equal(pick(prior,older,next),next)
  assert.equal(pick(prior,older),undefined)
  assert.equal(pick(older,candidate('gpt-6.3-astra','low')),undefined)
  assert.equal(pick(prior,older,candidate('gpt-6.3-terra')),undefined)
  const unprofiled=candidate('external-worker','low')
  assert.equal(strongerWriter([unprofiled,candidate('external-judge','high')],task,
    defaultPolicy,[unprofiled],4096,2),undefined)
})

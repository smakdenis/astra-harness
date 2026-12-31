'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tokenBill,tokenLine,receiptBill}=require('../package/project/.opencode/plugins/astra-auto/research.ts')
const attempt=(model,total,role='worker',requests=1,cache=0)=>({actual:model,requested:model,role,requests,
  tokens:{input:total,output:0,reasoning:0,cache:{read:cache,write:0}}})
const model='openai/gpt-6.3-astra',sol='openai/gpt-6.2-sol'
test('task tokens include reasoning once, sum parallel calls, group effort levels, separate cache and correctly apportion tenths',()=>{
  const a=attempt(model+'#max',36,'worker',9,10)
  Object.assign(a.tokens,{output:10,reasoning:4,cache:{read:10,write:20}})
  const sum=tokenBill([a,attempt(sol,60,'worker',2),attempt(model+'#xhigh',10,'review'),attempt('vercel/other',60,'review'),attempt('no/send',77,'review',0)])
  assert.equal(sum.rows.length,3)
  assert.equal(tokenLine(sum),'180 ток. без кэша · gpt-6.3-astra Max 60 (33,4%) · gpt-6.2-sol 60 (33,3%) · проверка other 60 (33,3%) · кэш +30')
  assert.match(tokenLine(sum,true),/вместе с кэшем 210$/)
  assert.equal(tokenLine(tokenBill([attempt(sol,23)])),'gpt-6.2-sol 23 ток. (100%)')
  assert.equal(tokenLine(tokenBill([])),'0 ток.')
  assert.doesNotMatch(tokenLine(tokenBill([attempt(sol,0,'worker',1,12)])),/%|Infinity|NaN/)
})
test('unverified or partial telemetry never fabricates full totals or percentages',()=>{
  for(const a of [{...attempt(sol,10),actual:null},{...attempt(sol,10),actual:model},{...attempt(sol,10),tokens:null},
      attempt(sol,0),attempt(sol,-1),attempt(sol,1.2),attempt(sol,Number.MAX_SAFE_INTEGER)]){
    const bill=tokenBill([attempt(model,12),a])
    assert.equal(bill.complete,false)
    assert.doesNotMatch(tokenLine(bill),/%|Infinity|NaN/)
  }
  assert.equal(receiptBill({usage:' · openai/x ×1, openai/y ×1 · токены: вход 4, выход 1, рассуждение 0, кэш чтение/запись 0/0'}).complete,false)
})
test('the legacy images receipt is counted exactly once and a linked review adds only the reviewer',()=>{
  const usage=' · '+Array(5).fill('openai/ChatGPT Images ×1').join(', ')+' · токены: вход 40663, выход 2322, рассуждение 0, кэш чтение/запись 146728/0'
  const original=receiptBill({usage})
  const review=attempt(sol+'#high',3279,'review')
  const complete=tokenBill([review],original)
  assert.equal(tokenLine(complete,true),'46 264 ток. без кэша · ChatGPT Images 42 985 (92,9%) · проверка gpt-6.2-sol 3 279 (7,1%) · кэш +146 728 · вместе с кэшем 192 992')
  assert.deepEqual(receiptBill({tokenBill:complete}),complete)
  assert.equal(original.rows.length,1)
  assert.equal(tokenBill([review]).rows[0].tokens,3279)
})

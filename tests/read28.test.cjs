'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {compactReadMessages,completeSource}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const task={tools:true,goal:'Проверь код проекта',last:'Продолжай'}
function fixture(first=1,count=80,sep='\n'){
  const lines=Array.from({length:count},(_,i)=>['    шаг 🎨  ','','\t\t','2: row',String(first+i)+': original'][i%5])
  const header='Read file folder/тест 1.ts, lines '+first+'-'+(first+count-1)+sep
  const text=header+lines.map((s,i)=>(first+i)+': '+s).join(sep)
  const source=lines.join(sep)
  return {header,text,source}
}
const result=(value,props={})=>({type:'tool-result',name:'read',id:'r',result:{type:'text',value},...props})
const history=(...content)=>[{role:'tool',content}]
test('only host line labels disappear, preserving range, source, metadata and original read evidence',()=>{
  for(const [first,sep] of [[1,'\n'],[990,'\r\n']]){
    const {header,text,source}=fixture(first,80,sep)
    const original=history(result(text),result(null,{cache:{type:'ephemeral'},result:{type:'content',value:[{type:'text',text}]}}))
    const copy=structuredClone(original)
    const out=compactReadMessages(original,task)
    assert.deepEqual(original,copy)
    assert.equal(out[0].content[0].result.value,header+source)
    assert.equal(out[0].content[1].result.value[0].text,header+source)
    assert.deepEqual(out[0].content[1].cache,copy[0].content[1].cache)
    assert.deepEqual(compactReadMessages(out,task),out)
    if(first===1)assert(completeSource({name:'read',state:{status:'completed',metadata:{truncated:false},
      content:original[0].content[1].result.value}},source))
  }
})
test('skip errors, mixed content, other tools, invalid ranges, missing lines and uncertain numbering',()=>{
  const {text}=fixture()
  const parts=[...[
    {running:true},{providerExecuted:true},{namespace:'other'},{type:'text'},{name:'shell'},
    {result:{type:'error',value:text}},{result:{type:'json',value:text}},
    {result:{type:'content',value:[{type:'text',text},{type:'file',uri:'file:///test'}]}}
  ].map(p=>result(text,p)),...[
    fixture(1,63).text,text.replace('1-80','1-81'),text.replace('1-80','2-81'),
    text.replace('40: ','41: '),text.replace('10: ','10:\t'),text+'\ntruncated',text.slice(text.indexOf('\n')+1),
    text.replace('Read file','Error reading file'),text.replace(/^(\d+: )/gm,'$1$1')
  ].map(t=>result(t))]
  const messages=[...history(...parts),{role:'assistant',content:[result(text)]},{role:'user',content:[result(text)]}]
  assert.deepEqual(compactReadMessages(messages,task),structuredClone(messages))
})
test('full logs, high-risk tasks and line references keep numbered reads',()=>{
  const messages=history(result(fixture().text))
  for(const flags of [{tools:false},{fullLog:true},{risk:true},{strict:'json'},{last:'Укажи номера строк'},{goal:'Include line numbers'}])
    assert.equal(compactReadMessages(messages,{...task,...flags}),messages)
})

test('large fenced answers reach the reviewer byte-for-byte, with the full rubric and original user task',()=>{
  const {reviewPrompt,meritCriteria}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const ask='Верни один блок кода.\nУчитывай дубликаты.'
  const body=['~~~js',...Array.from({length:300},(_,i)=>'  const item'+i+' = "дождь 🌧";'), '~~~'].join('\r\n')
  const user={role:'user',text:ask}
  const out=reviewPrompt([user],body,undefined,[],'algorithm')
  for(const s of meritCriteria('algorithm'))assert.ok(out.includes(s))
  assert.ok(out.includes('"basis"'))
  assert.ok(out.endsWith(JSON.stringify({task:ask})+'\n===ASTRA_ANSWER===\n'+body+'\n===ASTRA_ANSWER==='))
  assert.equal(out.split(body).length,2)
  const collision='===ASTRA_ANSWER==='
  for(const [text,answer,extra] of [
    [ask,body.replace('дождь',collision)],[collision,body],[ask,body,{observedFiles:[]}],
    [ask,body.slice(0,-3)],[ask,body.replace('дождь','\u0000')],[ask,body.slice(0,20)]
  ]){
    const value=reviewPrompt([{role:'user',text}],answer,extra,[],'algorithm')
    assert.deepEqual(JSON.parse(value.split('\n').at(-1)),{task:text,answer,...extra})
  }
})
test('native range footer remains intact and only exact offset reads are compacted',()=>{
  const {header,text,source}=fixture(7,80)
  for(const next of [87,88]){
    const tail='\n[Output truncated. Continue reading with offset: '+next+']'
    const original=history(result(text+tail))
    const out=compactReadMessages(original,task)
    assert.equal(out[0].content[0].result.value,(next===87?header+source:text)+tail)
    assert.deepEqual(compactReadMessages(out,task),out)
  }
})

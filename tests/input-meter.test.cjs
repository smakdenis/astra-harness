'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const {measureSystem, measureWire} = require('./input-meter.cjs')

// A deterministic stand-in makes every boundary independently checkable.
const count = s => Array.from(s).length
const numeric = obj => Object.values(obj).every(n => Number.isSafeInteger(n) && n >= 0)
const tagged = tags => ({text:tags.map(t => t.text).join('\n\n'),
  metadata:{experimental:{instructions:tags}}})

test('isolated plugin functions attribute context without charging it twice', () => {
  const system = vm.runInNewContext('(' + measureSystem.toString() + ')')
  const wire = vm.runInNewContext('(' + measureWire.toString() + ')')
  const parts = [{text:'Astra'}, {text:'Sol'}, tagged([
    {key:'core/instructions',text:'rules'}, {key:'core/date',text:'now'},
    {key:'core/environment',text:'os'}, {key:'core/temp-dir',text:'tmp'},
    {key:'external private key',text:'🌸'}])]
  const encoded = parts.map(p => p.text).join('\n')
  const profile = system(parts,count)
  assert.deepEqual({...profile}, {context:count(encoded),untagged:8,coreInstructions:5,
    coreEnvironment:2,coreDate:3,coreTemp:3,otherInstructions:1,unknownParts:0})
  const request = {type:'response.create',model:'fixture',prompt_cache_key:'private',
    max_output_tokens:2048,store:false,text:{verbosity:'low'},include:['reasoning.encrypted_content'],
    reasoning:{effort:'low'},input:[
      {type:'message',role:'developer',content:encoded},
      {role:'user',content:[{type:'input_text',text:'задача'}]}]}
  const result = wire(request,count,profile)
  assert.equal(result.profiles,1)
  assert.equal(result.unknownFields,0)
  assert.equal(result.developer,count(encoded))
  assert.equal(result.user,6)
  assert.equal(result.visible,count(encoded)+6)
  assert.ok(numeric(result))
})

test('Responses instructions, replayed messages, tools and tool output stay separate', () => {
  const tools = [{type:'function',name:'read',parameters:{type:'object'}}]
  const request = {instructions:'plan',tools,input:[
    {role:'system',content:'sys'}, {role:'user',content:'a'},
    {role:'assistant',content:[{type:'output_text',text:'ok'}]},
    {type:'function_call',name:'read',arguments:'{}',call_id:'private'},
    {type:'function_call_output',output:[{type:'input_text',text:'abc'}]},
    {type:'reasoning',summary:[{type:'summary_text',text:'why'}],encrypted_content:'private'},
    {role:'user',content:[{type:'input_text',text:'b'},{type:'input_text',text:'c'}]}]}
  const result = measureWire(request,count)
  assert.equal(result.profiles,0)
  assert.equal(result.instructions,4)
  assert.equal(result.system,3)
  assert.equal(result.user,3)
  assert.equal(result.assistant,2)
  assert.equal(result.tools,count(JSON.stringify(tools)))
  assert.equal(result.other,12)
  assert.equal(result.visible,24+result.tools)
  assert.equal(result.unknownFields,1)
})

test('string input and chat messages exclude controls and count structured schemas', () => {
  const simple = measureWire({input:'hello',tools:[],user:'account-id'},count)
  assert.equal(simple.visible,5)
  assert.equal(simple.user,5)
  const format = {type:'json_schema',json_schema:{name:'shape'}}
  const result = measureWire({messages:[{role:'system',content:'a'}, {role:'user',content:'bc'},
    {role:'assistant',content:'d'}, {role:'tool',content:'e'}],response_format:format},count)
  assert.equal(result.visible,5+count(JSON.stringify(format)))
  assert.equal(result.user,2)
  assert.equal(result.unknownFields,0)
})

test('unrecognized data, paths and spoofed keys are never emitted', () => {
  const secret = '/private/project/token-marker'
  const parts = [null, tagged([{key:secret,text:secret}]),{...tagged([
    {key:'core/instructions',text:secret}]),text:'replaced'}]
  const profile = measureSystem(parts,count)
  assert.equal(profile.unknownParts,2)
  assert.equal(profile.coreInstructions,0)
  assert.equal(profile.untagged,8)
  const payload = {[secret]:secret,previous_response_id:secret,input:[
    {role:'__proto__',content:'hi'}, {role:'user',content:[{type:'input_image',image_url:secret}]},
    {type:'item_reference',id:secret}]}
  const result = measureWire(payload,count,{...profile,[secret]:123,user:123})
  assert.equal(result.other,2)
  assert.equal(result.user,0)
  assert.equal(result.unknownFields,5)
  assert.ok(numeric(result) && numeric(profile))
  assert.ok(!JSON.stringify([result,profile]).includes('private'))
  assert.equal(measureWire(payload,count,{...profile,context:secret}).profiles,0)
})

test('unavailable measurements are flagged and tokenizer errors are sanitized', () => {
  assert.equal(measureWire(null,count).unknownFields,1)
  assert.equal(measureSystem(null,count).unknownParts,1)
  for (const encoder of [() => { throw Error('private data') }, () => -1, () => NaN]) {
    assert.throws(() => measureWire({input:'hello'},encoder),/^Error: Wire token measurement failed$/)
    assert.throws(() => measureSystem([{text:'hello'}],encoder),/^Error: System token measurement failed$/)
  }
})

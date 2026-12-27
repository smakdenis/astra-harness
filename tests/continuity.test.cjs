const test=require('node:test'),assert=require('node:assert/strict')
const path=require('node:path')
const {guard}=require('../tools/safe-update.cjs')
const {requirements,analyse,reviewPrompt,reviewVerdict,nextBudget,transientFailure}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('an explicit user checklist cannot pass with a generic, duplicate or incomplete verdict',()=>{
  const text='Сделай два шага.\n1. Опиши вход\n2. Проверь выход'
  const material=[{role:'user',text},{role:'assistant',text:'- ложное условие\n- второе ложное условие'},{role:'user',text:'Продолжай'}]
  assert.deepEqual(requirements(material),['Опиши вход','Проверь выход'])
  assert(analyse([{text}]).independent)
  assert(reviewPrompt(material,'готово').includes('"checks"'))
  const pass=checks=>JSON.stringify({verdict:'pass',defects:[],checks})
  const a={id:1,ok:true,evidence:'Список полей'},b={id:2,ok:true,evidence:'Таблица полученных значений'}
  for(const rows of [undefined,[],[a],[a,a],[b,a],[a,{...b,evidence:''}],[a,{...b,ok:false}],[a,b,b]])assert(!reviewVerdict(pass(rows),2))
  assert(!reviewVerdict(pass([a,b]).replace('"ok":true','"ok":false,"ok":true'),2))
  assert(reviewVerdict(pass([a,b]),2))
  assert(reviewVerdict(pass()))
  assert(!reviewVerdict(pass([a,b])))
  assert.deepEqual(requirements([{role:'user',text:'Пример\n'+String.fromCharCode(96).repeat(3)+'\n1. a\n2. b\n'+String.fromCharCode(96).repeat(3)}]),[])
})
test('new work controls the next window, with a hard ceiling and no reduction of existing budget',()=>{
  assert.equal(nextBudget(24,22,24,120,0),28)
  assert.equal(nextBudget(24,22,24,120,1),34)
  assert.equal(nextBudget(24,22,24,120,3),46)
  assert.equal(nextBudget(24,2,24,120,1),24)
  assert.equal(nextBudget(24,22,24,25,9),25)
  for(const n of [408,502,503,504])assert(transientFailure(n))
  for(const n of [400,401,403,409,429,500])assert(!transientFailure(n,'ECONNRESET'))
  assert(transientFailure(undefined,'connection reset'))
  assert(!transientFailure(undefined,'aborted'))
})
test('reload checks all agents, every loaded location and both snapshots, failing closed',async()=>{
  const dirs=['a','b'].map(x=>path.resolve(x))
  for(const kind of ['busy','later','newLocation','form','permission','unknown','wrongLocation','ok']){
    let reloads=0,later=false
    const api=(endpoint,directory)=>{
      if(endpoint==='/api/session/active')return {data:kind==='busy'||kind==='later'&&later?{build:{}}:{}}
      if(endpoint==='/api/debug/location')return kind==='unknown'?{}:dirs.slice(0,kind==='newLocation'&&!later?1:2).map(directory=>({directory}))
      return {location:{directory:kind==='wrongLocation'?dirs[0]:directory},data:directory===dirs[1]&&endpoint.includes(kind)?[{}]:[]}
    }
    const p=guard(api,()=>{reloads++},0,async()=>{later=true})
    if(kind==='ok')await p
    else await assert.rejects(p,/deferred/)
    assert.equal(reloads,kind==='ok'?1:0,kind)
  }
})
test('a provider length cutoff before shell dispatch can continue but is never evidence of execution',()=>{
  const {workerActivity,toolFailure,workbookDecodeError}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const cut={type:'assistant',finish:'length',content:[{type:'tool',name:'shell',state:{status:'error',input:{},error:{type:'tool.input-incomplete',message:'The tool call was not executed because the output token limit (stop reason: length) was reached'}}}]}
  const ok={type:'assistant',content:[{type:'tool',name:'shell',state:{status:'completed',metadata:{exit:0}}}]}
  const a=workerActivity([ok,cut])
  assert.equal(a.unfinished,1)
  assert.equal(a.parts.length,1)
  assert(toolFailure(a.final))
  assert(!toolFailure(workerActivity([ok,cut,ok]).final))
  for(const field of [{metadata:{exit:0}},{metadata:{shellID:'active'}},{input:{command:'started'}},{error:{type:'aborted'}}]){
    const bad=structuredClone(cut)
    Object.assign(bad.content[0].state,field)
    assert(toolFailure(workerActivity([bad,ok]).parts))
  }
  const decode={name:'shell',state:{status:'completed',metadata:{exit:1},content:[{text:"Traceback (most recent call last):\nUnicodeDecodeError: 'utf-8' codec can't decode byte 0x8b in position 1: invalid start byte"}]}}
  assert(workbookDecodeError(decode))
  decode.state.metadata.exit=2
  assert(!workbookDecodeError(decode))
})
test('follow-up about the same site or a named sheet keeps the old task without granting writes',()=>{
  const t=analyse([{text:'Собери сайт завода. Только чтение.'},{text:'На том же сайте назови заголовок'}])
  assert.equal(t.startIndex,0)
  assert(t.noWrite)
  const book=analyse([{text:'Проверь Excel\nAttached file: '+String.fromCharCode(96)+'book.xlsx'+String.fromCharCode(96)},{text:'В той же книге назови первый лист. Только чтение.'}])
  assert(book.sheetIndex&&book.noWrite)
})

'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,allowedTool,inventory,policy,refKey,resources}=require(root+'core.ts')
const {compoundSource,findingsValid,joinFindings,planTeam,teamPreview,teamReviewer}=require(root+'parallel.ts')
const p=policy({providers:['fixture'],maxRequests:24,maxParallel:4})
const pool=inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-luna'].map(id=>({
  id,providerID:'fixture',enabled:true,limit:{context:96000,output:8192},
  capabilities:{tools:true,input:['text'],output:['text']},
  variants:['low','medium','high','xhigh','max'].map(id=>({id}))
})),p)
const task=text=>analyse([{text}])
const plan=(text,settings={})=>planTeam(pool,task(text),{...p,...settings})

test('one parser controls read admission, specialists, synthesis and the advertised budget',()=>{
  for(const text of [
    'Параллельно: прочитай файл a.ts и прочитай файл b.ts',
    'Параллельно: изучи файл a.ts; изучи файл b.ts',
    'In parallel: inspect file a.ts and inspect file b.ts',
    'In parallel: inspect file a.ts; review file b.ts',
    'Параллельно: изучи файл a.ts и опиши интерфейс; изучи файл b.ts и сравни настройки'
  ]){
    const r=plan(text)
    assert(r.enabled&&r.task.tools&&r.task.noWrite,text)
    assert.equal(r.minimum,9)
    assert.equal(r.lanes.length,2)
    for(const [i,lane] of r.lanes.entries()){
      assert.equal(lane.requests,3)
      assert(allowedTool(lane.task,'read')&&lane.task.noNetwork)
      assert(!allowedTool(lane.task,'write')&&!allowedTool(lane.task,'shell'))
      assert(!lane.prompt.includes(i?'a.ts':'b.ts'))
    }
    const fallback=plan(text,{maxRequests:8})
    assert(!fallback.enabled&&fallback.reason==='budget'&&fallback.serial.tools&&fallback.serial.noWrite)
    assert.equal(teamPreview(pool,task(text),p).parallel.minimum,9)
  }
  for(const [open,close] of [['«','»'],['“','”'],['„','“'],["'","'"],['‘','’']]){
    const text='Параллельно: опиши '+open+'текст и прочитай файл server.ts'+close
    assert(!compoundSource(task(text)).tools&&!plan(text).enabled,text)
  }
  const denied='Параллельно: прочитай файл a.ts и прочитай файл b.ts. Без инструментов.'
  assert(!compoundSource(task(denied)).tools&&!plan(denied).enabled)
  const automatic=plan('Придумай концепцию фасада и прочитай файл home.ts')
  assert(automatic.enabled&&automatic.automatic&&automatic.task.noWrite)
  assert(!automatic.lanes[0].task.tools&&automatic.lanes[1].task.tools)
  assert.equal(automatic.minimum,7)
  assert(!compoundSource(task('Придумай слоган и запусти сборку')).tools)
  const withConclusion='Параллельно: прочитай файл a.ts; прочитай файл b.ts; сделай выводы'
  assert(!plan(withConclusion).enabled)
  assert(compoundSource(task(withConclusion)).noWrite&&compoundSource(task(withConclusion)).tools)
})

test('conjunctions inside single actions and dependencies never become separate branches',()=>{
  for(const text of [
    'Параллельно: сравни доступность и производительность',
    'In parallel: assess size and performance',
    'Параллельно: Напиши API; Напиши тесты к нему',
    'Параллельно: Создай файл a.ts; Проверь файл a.ts',
    'Параллельно: Исправь файл src/a.ts; Обнови файл ./src/a.ts',
    'Параллельно: Составь план релиза; Объедини результаты в отчёт',
    'Параллельно: Прочитай файл a.ts; Проверь файл b.ts; Напиши итог одной строкой',
    'In parallel: draft a plan; evaluate the result of step 1'
  ])assert(!plan(text).enabled,text)
  const r=plan('Параллельно: сравни HTML и CSS и оцени архитектуру API')
  assert(r.enabled)
  assert.deepEqual(r.lanes.map(l=>l.task.last),['сравни HTML и CSS','оцени архитектуру API'])
  assert(plan('Параллельно: исправь файл a.ts; обнови файл data.ts').enabled)
})

test('a progress message or a printed invocation is not a specialist finding',()=>{
  const lane=plan('Параллельно: прочитай файл a.ts; прочитай файл b.ts').lanes[0]
  const creative=plan('Параллельно: Придумай концепцию фасада; Придумай название жилому комплексу').lanes[0]
  for(const text of [
    'Подготовлю отчёт и пришлю его.','I will look into this.',
    '[ASTRA_CONTINUE] Начало готово. Осталось проверить ошибки.',
    '{"name":"Bash","arguments":{"command":"ls"}}'
  ])for(const item of [lane,creative])assert(!findingsValid(item.task,text),text)
  const valid='Ошибка в a.ts на строке 10. Условие исключает нулевое значение.'
  assert(findingsValid(lane.task,valid))
  const payload=[valid,'См. b.ts, вызов на строке 25.']
  assert.deepEqual(JSON.parse(joinFindings(payload,true).split('\n').at(-1)),payload.map((result,i)=>({part:i+1,result})))
})

test('four independent read lanes reserve synthesis and separate review across the entire budget range',()=>{
  const text='Параллельно:\n'+['alpha','beta','gamma','delta'].map((name,i)=>(i+1)+'. Проверь файл src/'+name+'.ts').join('\n')
  for(let n=1;n<=24;n++){
    const settings={...p,maxRequests:n},r=planTeam(pool,task(text),settings)
    if(n<15){
      assert(!r.enabled&&r.reason==='budget'&&r.serial.last===text)
      continue
    }
    assert(r.enabled)
    assert.equal(r.minimum,15)
    assert.equal(r.lanes.length,4)
    assert(r.lanes.reduce((total,x)=>total+x.requests,0)+2<=resources(r.task,settings).worker)
    const view=teamPreview(pool,task(text),settings)
    assert.deepEqual(view.stages.map(x=>x.stage),['parallel','parallel','parallel','parallel','synthesis','review'])
    const writer=pool.find(x=>refKey(x.ref)===view.stages[4].route)
    const judge=teamReviewer(pool,r.task,settings,[],writer,0,1,r.lanes).reviewer
    assert(judge.alias!==writer.alias&&!r.lanes.some(l=>l.candidate.alias===judge.alias))
    assert.equal(refKey(judge.ref),view.stages[5].route)
    assert.equal(teamReviewer(pool,r.task,settings,[],writer,0,0,r.lanes).reviewer,undefined)
  }
})

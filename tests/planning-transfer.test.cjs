'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const base='../package/project/.opencode/plugins/astra-auto/'
const {analyse,allowedTool,inventory,policy}=require(base+'core.ts')
const {compoundSource,readChecklist,planTeam,teamPreview}=require(base+'parallel.ts')
const settings=policy({providers:['fixture'],maxRequests:24,maxParallel:4})
const pool=inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra'].map(id=>({
  id,providerID:'fixture',enabled:true,limit:{context:96000,output:8192},
  capabilities:{tools:true,input:['text'],output:['text']},
  variants:['low','medium','high','xhigh','max'].map(id=>({id}))
})),settings)
const task=text=>analyse([{text}])
const plan=(text,n=24)=>planTeam(pool,task(text),{...settings,maxRequests:n})
function readOnly(t){
  assert(allowedTool(t,'read'),t.last)
  for(const name of ['edit','write','patch','shell','apply_patch','subagent','webfetch'])
    assert(!allowedTool(t,name),name+' / '+t.last)
}

test('a trailing global constraint is not a third specialist or a reason to drop either source',()=>{
  const ru='Параллельно: Прочитай файл a.ts; Прочитай файл b.ts; '
  const en='In parallel: read a.ts; read b.ts; '
  for(const q of [ru+'Только чтение.',ru+'Не меняй файлы.',en+'Read only.',en+'Do not write files.']){
    const source=compoundSource(task(q))
    readOnly(source)
    assert.deepEqual(readChecklist(q),['a.ts','b.ts'],q)
    for(let n=1;n<=12;n++){
      const team=plan(q,n)
      assert.equal(team.enabled,n>=9,q+' / '+n)
      const actual=team.enabled?team.task:team.serial
      assert.equal(actual.goal,q)
      readOnly(actual)
      if(team.enabled){
        assert.equal(team.lanes.length,2)
        assert.equal(team.minimum,9)
        team.lanes.forEach(l=>readOnly(l.task))
        assert.equal(teamPreview(pool,task(q),{...settings,maxRequests:n}).stages.length,4)
      }
    }
  }
})

test('an explicit merge retains all read obligations in a single task',()=>{
  for(const q of [
    'Параллельно: прочитай a.ts; прочитай b.ts; сделай выводы',
    'Параллельно: изучи файл a.ts; проверь файл b.ts; собери в один отчёт',
    'In parallel: read a.ts; read b.ts; combine the results.',
    'In parallel: inspect file a.ts; review file b.ts; summarize findings.',
    'In parallel: read a.ts; read b.ts; write a summary.',
    'In parallel: read a.ts and read b.ts; combine the results.',
    'In parallel: audit file a.ts; audit file b.ts; summarize findings.',
    'Параллельно: проведи аудит файла a.ts; изучи файл b.ts; обобщи результаты.'
  ]){
    assert(!plan(q).enabled,q)
    readOnly(compoundSource(task(q)))
    assert.deepEqual(readChecklist(q),['a.ts','b.ts'],q)
  }
})

test('dependencies by numbered, anaphoric or normalized target references stay together',()=>{
  for(const q of [
    'Параллельно: Рассчитай минимальную доставку; Проверь расчёт из шага 1',
    'Параллельно: Составь план релиза; Оцени риски этого плана.',
    'Параллельно: Предложи три концепции; Оцени каждый вариант.',
    'Параллельно: Подготовь отчёт; Проверь результат шага 1.',
    'In parallel: draft a plan; rank the proposals from part 1',
    'In parallel: design a schema; create an API for this schema',
    'Параллельно: Исправь файл ./src/foo.ts; Проверь файл src/./foo.ts',
    'Параллельно: Создай файл a.ts; Прочитай файл src/../a.ts'
  ])assert(!plan(q).enabled,q)
  for(const q of [
    'Параллельно: Исправь файл src/a.ts; Проверь файл ui/a.ts',
    'In parallel: draft a packing list; compare two payment methods',
    'Параллельно: Проверь скорость API; Опиши каждый алгоритм сортировки из учебника'
  ])assert(plan(q).enabled,q)
})

test('an audit does not make the integrator a writer or grant shell access',()=>{
  for(const q of ['Параллельно: проведи аудит файла a.ts; проведи аудит файла b.ts',
    'In parallel: audit file a.ts; audit file b.ts']){
    const team=plan(q)
    assert(team.enabled,q)
    readOnly(team.task)
    assert.deepEqual(readChecklist(q),['a.ts','b.ts'])
  }
  const fix=compoundSource(task('Параллельно: проведи аудит файла a.ts; исправь файл b.ts'))
  assert(allowedTool(fix,'edit'))
})

test('unseen phrasing, separators and negative controls preserve scope',()=>{
  for(const q of [
    'Параллельно:\n1) Изучи файл a.ts\n2) Прочитай файл b.ts\nБез сети.\nБез правок.',
    'In parallel:\n- Inspect file a.ts\n- Review file b.ts\nNo network.\nNo changes.',
    '1. Прочитай файл a.ts\n2. Прочитай файл b.ts\nТолько чтение.'
  ]){
    readOnly(compoundSource(task(q)))
    assert.deepEqual(readChecklist(q),['a.ts','b.ts'])
    if(q.startsWith('1.'))continue
    const team=plan(q)
    assert(team.enabled&&team.task.noNetwork&&team.lanes.length===2,q)
  }
  for(const q of [
    'In parallel: draft two options; compare both options',
    'In parallel: draft a plan; revise the output of the first task',
    'Параллельно: Напиши требования; Проверь результаты пункта №1.',
    'Параллельно: Подготовь два слогана; Оцени оба предложения.',
    'Параллельно: исправь файл src/API.ts; проверь файл src/api.ts',
    'Параллельно: прочитай a.ts; прочитай b.ts; не открывай b.ts.'
  ])assert(!plan(q).enabled,q)
  for(const q of [
    'Параллельно: прочитай a.ts; прочитай b.ts; без инструментов.',
    'In parallel: inspect file a.ts; inspect file b.ts; no tools.',
    'Переведи: «Параллельно: прочитай a.ts; прочитай b.ts; только чтение.»'
  ]){
    assert(!allowedTool(compoundSource(task(q)),'read'),q)
    assert(!plan(q).enabled,q)
  }
})

test('held-out combinations of two languages, non-Latin paths and two to four branches',()=>{
  let count=0
  for(const [lead,verb,guards] of [
    ['Параллельно:', 'Прочитай', ['Только для чтения.', 'Без правок.', 'Без сети.', 'Не изменяй файлы проекта.']],
    ['In parallel:', 'Read', ['Do not edit files.', 'No internet.', 'No writes.', 'Read-only.']]
  ])for(const guard of guards)for(const sep of ['; ', '\n','\r\n'])for(const n of [2,3,4]){
    const files=['docs/порядок.md','условия.txt','ввод.json','сроки.csv'].slice(0,n)
    const q=lead+'\n'+files.map((f,i)=>(i+1)+') '+verb+' '+f).join(sep)+sep+guard
    const team=plan(q)
    assert(team.enabled,q)
    assert.deepEqual(readChecklist(q),files,q)
    assert.equal(team.lanes.length,n)
    readOnly(team.task)
    for(const [i,lane] of team.lanes.entries()){
      readOnly(lane.task)
      assert.equal(lane.task.last,verb+' '+files[i])
    }
    count++
  }
  assert.equal(count,72)
})

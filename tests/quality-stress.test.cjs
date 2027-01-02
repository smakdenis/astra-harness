'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const base='../package/project/.opencode/plugins/astra-auto/'
const {analyse,validate,allowedTool,calculationTarget,confirmsResult,needsCalculation,wantsReview,resources,policy}=require(base+'core.ts')
const {readChecklist}=require(base+'parallel.ts')
const blind=require('./blind-suite.cjs'),challenge=require('./review-challenge.cjs')
const task=(...texts)=>analyse(texts.map(text=>({text})))

test('immutable function arguments do not forbid an explicit source edit, file restrictions still win',()=>{
  const edit='Исправь функцию plan в файле plan.cjs. '
  for(const arg of ['Не меняй вход.', 'Не изменяй входной массив.', 'Не трогай аргументы функции.']){
    const t=task(edit+arg)
    assert(t.tools&&!t.noWrite,arg)
    assert(t.goal.includes(arg))
    assert(task(edit+arg+' Не меняй файлы.').noWrite)
  }
  for(const q of ['Не меняй входной файл.', 'Не меняй входные файлы.', 'Не меняй вход и выход.', 'Только чтение. Не меняй вход.']){
    assert(task(edit+q).noWrite,q)
  }
  assert(task('Проанализируй файл plan.cjs. Не меняй вход.').noWrite)
  assert(task('Исправь функцию доступа в файле settings.txt. Не меняй вход.').noWrite)
})

test('64 seeds × 46 independent tasks retain scope, valid gold formats and least privilege',()=>{
  // This suite tests the controller. An answer provided by a test is not a
  // live model success. Exact local results are graded against the oracle.
  let total=0,local=0
  for(let seed=1;seed<=64;seed++){
    for(const example of [...blind.generate(seed),...challenge.generate(seed)]){
      total++
      const t=task(...example.turns),label=seed+' '+example.id
      assert.equal(t.startIndex,0,label)
      assert(!t.tools&&!t.stopped,label)
      assert.equal(t.strict,typeof example.expected==='number'?'number':'json',label)
      assert(validate(t,JSON.stringify(example.expected)).ok,label)
      if(example.requireReview)assert(wantsReview(t),label)
      if(t.expected!==undefined){
        assert(blind.grade(example,t.expected),label)
        local++
      }
    }
  }
  assert.equal(total,2944)
  assert(local>=64)
})

test('384 local calculations with independent arithmetic, order of operations and discount rounding',()=>{
  for(let i=1;i<=128;i++){
    const qty=i+1,unit=100*i+19,discount=i%37,fee=49+i
    const raw=qty*unit*(100-discount)
    const order=JSON.stringify({items:[{qty,price:unit}],discountPct:discount,delivery:fee})
    for(const [text,expected] of [
      ['Округли вверх: Итого сметы: '+order,Math.ceil(raw/100)+fee],
      ['Округли вниз: Итого сметы: '+order,Math.floor(raw/100)+fee],
      ['Вычисли ('+qty+' × '+unit+' + '+fee+') − '+discount,qty*unit+fee-discount]
    ]){
      const t=task(text)
      assert.equal(t.expected,String(expected),text)
      assert(!t.tools&&!wantsReview(t),text)
      assert(!validate(t,String(expected+1)).ok)
    }
  }
})

test('constrained number requires a separate calculation, with exact decimal comparison',()=>{
  const q='Рассчитай минимальную стоимость. Нужно 37 единиц. A — коробки по 4 за 490, B — по 7 за 790. Если заказ у A, добавь за доставку 160, у B 190. Можно смешивать и брать лишнее. Только целое число.'
  const t=task(q),p=policy({maxRequests:3})
  assert(needsCalculation(t)&&wantsReview(t)&&t.independent&&!t.tools)
  assert.equal(resources(t,p).worker,2)
  let best=Infinity
  for(let a=0;a<=10;a++)for(let b=0;b<=6;b++)
    if(a*4+b*7>=37)best=Math.min(best,490*a+790*b+(a?160:0)+(b?190:0))
  assert.equal(best,4680)
  const result=calculationTarget(t,String(best))
  assert(confirmsResult('{"result":4680}',result))
  for(const wrong of ['{"result":4790}','{"result":"4680"}','{"result":1,"result":4680}','{"verdict":"pass","defects":[]}','{"result":4680,"extra":1}'])
    assert(!confirmsResult(wrong,result),wrong)
  assert(!confirmsResult('{"result":9007199254740993}',{number:'9007199254740992'}))
  assert(confirmsResult('{"result":-12.5}',{number:'-012.500'}))
  assert(!needsCalculation(task('Не делегируй. '+q)))
  assert(!needsCalculation(task('Вычисли (4 + 7) × 5. Только целое число.')))
  assert(!needsCalculation(task('Сколько будет 4% от 200? Только число.')))
})

test('only explicit read sets create file obligations and omissions cannot be authorized by examples',()=>{
  assert.deepEqual(readChecklist('Прочитай файлы «итоги 2026.csv», ./b.csv и c.csv. Только чтение.'),['итоги 2026.csv','b.csv','c.csv'])
  assert.deepEqual(readChecklist('Read both files a.ts and b.ts. Do not open c.ts.'),['a.ts','b.ts'])
  assert.deepEqual(readChecklist('Параллельно: прочитай файл a.ts и прочитай файл b.ts'),['a.ts','b.ts'])
  for(const q of ['Прочитай a.ts или b.ts','Read ../a.txt and b.txt','Переведи: Прочитай a.ts и b.ts','Не читай a.ts и b.ts','Read /etc/a.txt and b.txt'])
    assert.deepEqual(readChecklist(q),[],q)
})

test('paper, restrictions, delegation and workbook edits do not share permissions',()=>{
  for(const q of ['Нужно 124 страницы, не более 8 на листе. Добавь два отдельных листа. Сколько листов? Только целое число.',
    'Для печати альбома добавь отдельный лист. Сколько листов надо на 120 страниц?']){
    const t=task(q)
    assert(!t.tools&&t.kind!=='spreadsheet',q)
  }
  const spreadsheet=task('Excel. Добавь новый лист c ценами бумаги.')
  assert.equal(spreadsheet.kind,'spreadsheet')
  assert(allowedTool(spreadsheet,'patch'))
  for(const suffix of ['Ничего не исправляй.','Не вноси изменения.','Без правок.','Без изменения файлов.','Do not change any files.',"Don't edit files."]){
    const t=task('Проведи аудит проекта. '+suffix)
    assert(allowedTool(t,'read')&&!allowedTool(t,'patch')&&!allowedTool(t,'shell'),suffix)
  }
  assert(task('Не делегируй. Объясни отличие двух методов.').solo)
})

test('a translated request for input is distinct from a missing file',()=>{
  const {answerStatus}=require(base+'core.ts')
  assert.equal(answerStatus(task('Переведи на русский: Please upload a file.'),'Пришлите файл.'),undefined)
  assert.equal(answerStatus(task('Translate: Пришлите файл.'),'Please upload the file.'),undefined)
  assert.equal(answerStatus(task('Translate: Добрый день.'),'Please upload the file.'),'требуется уточнение')
  assert.equal(answerStatus(task('Проверь данные в файле.'),'Пришлите файл.'),'требуется уточнение')
})

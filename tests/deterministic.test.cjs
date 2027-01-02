'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {deterministic:solve,dataRequest}=require('../package/project/.opencode/plugins/astra-auto/deterministic.ts')

function verify(cases){
  for(const [input,expected] of cases)assert.equal(solve(input),expected,input)
}
function reject(...cases){for(const input of cases)assert.equal(solve(input),undefined,input)}

test('percentage, fractional rate, change and explicitly supplied VAT',()=>{
  verify([
    ['Сколько 12,5% от 48 000?','6000'],['Рассчитай: 0.01% от 1','0.0001'],
    ['0% от 100. Только целое число.','0'],['Какой процент 1 от 3?',undefined],
    ['Сколько процентов составляет 21 из 140?', '15'],['What percentage is 12 of 8?','150'],
    ['Уменьши 2500 на 15%','2125'],['Увеличь 78 на 12.5%. Только число.','87.75'],
    ['INCREASE 400 by 125%','900'],['decrease 1400 by 100%','0'],
    ['Добавь НДС 7% к 1 000', '1070'],['Выдели НДС 20% из 24000','4000'],
    ['Extract VAT 25% from 125','25'],['Add VAT 50% to 200','300'],
    ['calculate 25% of 10\u202f000','2500'],['What is 5% of 100\u00a0000?','5000']
  ])
  reject('Сколько процентов 5 от 0?', '12% от 1,000','10% от 1 23','1,000% от 9000',
    'Уменьши 10 на 101%','Увеличь 1 на -20%','Сколько 0.001% от 12?',
    'Добавь НДС к 3000','Выдели НДС 7% из 100','Выдели НДС 20% к 1200',
    '12.3% от 1. Только целое число.','Сколько 10% от 20 долларов?','Купи 10% от 50')
})

test('no inferred rounding, exact BigInt quantities and round-up pack sizing',()=>{
  verify([
    ['Округли вверх: 21 ÷ 5','5'],['Округли вниз: 21 / 5','4'],
    ['Округли до целого: 21 / 2','11'],['Округли вверх: 10/5','2'],
    ['Round down: 0/7','0'], ['Round nearest: 100 / 3','33'],
    ['Округли до целого: 50% от 7','4'],['Округли вверх: выдели НДС 20% из 100','17'],
    ['Округли вверх: 999999999999999/2','500000000000000'],
    ['Округли вниз: сколько процентов 1 из 3?', '33']
  ])
  reject('Округли: 34/5','Округли до целого: 21/0','Round up: -1/2',
    'Округли вверх: 1 / 2 + 3','Round down: 0.6/1','Round up: 1e4 / 3',
    'Сколько процентов 1 из 3?', 'Округли вверх: 4/3 и умножь на 2')
})

test('quantity x unit price estimates, single discount, delivery and advance',()=>{
  verify([
    ['Итого сметы: 2 × 4 500 + 3 × 500','10500'],['Сумма сметы: 4 по 500 + 3х200','2600'],
    ['Estimate total: 40*900+3x40','36120'],['Смета: 999999999999999 × 999999999999999','999999999999998000000000000001'],
    ['Смета: [{"qty":1,"price":0},{"name":"плитка","qty":9,"price":110}]','990'],
    ['Итого сметы: {"items":[{"qty":5,"price":100}],"delivery":20,"discountPct":100}','20'],
    ['К оплате: {"items":[{"qty":3,"price":500}],"discountPct":10,"delivery":100,"advance":300}','1150'],
    ['Округли вниз: К оплате: {"items":[{"qty":1,"price":15}],"discountPct":10,"advance":7}','6'],
    ['Balance due: {"items":[{"price":9,"qty":2}],"advance":18}','0'],
    ['Средневзвешенная цена: [{"qty":5,"price":200},{"qty":15,"price":40}]','80'],
    ['Round up: weighted average price: [{"qty":5,"price":5},{"qty":1,"price":1}]','5']
  ])
  reject('Смета: 1'+' '.repeat(4000)+'xx','Смета: -2*4','Смета: 10+2*3','Смета: 42 по 3 $','Смета: 1x2x3','Смета: 0 x 100',
    'Смета: 1 23 × 2','Итого сметы: [1,2]','Смета: []',
    'К оплате: {"items":[{"qty":1,"price":15}],"discountPct":10}',
    'К оплате: {"items":[{"qty":2,"price":10}],"advance":30}',
    'Итого сметы: {"items":[{"qty":1,"price":10}],"advance":5}',
    'Смета: {"items":[{"qty":2,"price":100}],"discountPct":101}',
    'Смета: {"items":[{"qty":2,"price":100}],"fee":900}',
    'Смета: [{"qty":0,"price":12}]','Смета: [{"qty":1,"price":-1}]',
    'Смета: [{"qty":1,"price":"42"}]','Смета: [{"qty":1,"price":2,"tax":99}]',
    'Смета: [{"qty":1,"price":5},{"qty":2}]',
    'Средневзвешенная цена: [{"qty":1,"price":5},{"qty":2,"price":1}]',
    'К оплате: 1 × 30 + 2 × 10')
})

test('projection, typed required field validation, presence, aggregation',()=>{
  verify([
    ['Извлеки поле ref: {"ref":"К-4","vat":false}','"К-4"'],
    ['Извлеки поля id, city: [{"id":34,"city":"Пекин","e":4}]','[{"id":34,"city":"Пекин"}]'],
    ['Extract field id: [{"id":42},{"id":42}]','[42,42]'],
    ['Extract fields a, b: {"b":null,"a":false}', '{"a":false,"b":null}'],
    ['Проверь наличие полей id, город: [{"id":1,"город":null}]','true'],
    ['Проверь поля id, город: [{"id":1,"город":"Тула"},{"id":3}]','false'],
    ['Проверь типы полей id=integer, город=string: [{"id":1,"город":"Тула"}]','true'],
    ['Проверь типы полей id=integer: {"id":"1"}','false'],
    ['Check field types paid=boolean, time=null: {"paid":false,"time":null}','true'],
    ['Check field types id=integer: [{"id":1},{"a":2}]','false'],
    ['Сумма поля price: [{"price":5},{"price":8}]','13'],
    ['Среднее поля balance: [{"balance":-3},{"balance":2}]','-0.5'],
    ['Округли вниз: Среднее поля v: [{"v":-1},{"v":0}]','-1'],
    ['Максимум поля v: [{"v":-7},{"v":-18}]','-7'],
    ['Min field v: [{"v":-7},{"v":-18}]','-18'],
    ['Sum field v: [{"v":999999999999999},{"v":999999999999999}]','1999999999999998']
  ])
  reject('Сумма поля цена: [{"цена":1},{}]', 'Проверь поля sku: []',
    'Извлеки поля id, id: {"id":3}', 'Извлеки поле name: {"Name":"A"}',
    'Check field types a=number: {"a":1}', 'Check field types a=integer,a=string: {"a":1}',
    'Сумма поля n: [{"n":true}]', 'Проверь поля n: {"n":{"v":1}}',
    'Извлеки поле name: {"name":"hi"}. Только число.')
})

test('never evaluate code, coerce malformed JSON, ignore ambiguity or strip extra instructions',()=>{
  reject('Округли вверх: 21 / 5! Только число.', 'Сколько процентов'+' '.repeat(4000)+'x', 'Смета: 5*3 и доставка 10','Рассчитай 21% от 100. Затем расскажи, как это сделано.',
    'Сколько 2% от 10? Нужна независимая проверка.',
    'Смета: 10×200 + console.log(9)','sum field k: [{"k":5}] /* 10 */',
    'Сумма поля p: [{"p":7,"p":6}]','Сумма поля p: [{"p":10,"\\u0070":20}]',
    'Извлеки поле toString: {"x":0}','Проверь поля __proto__: {"__proto__":1}',
    'Смета: [{"constructor":1,"price":8,"qty":2}]','Check fields id: {"id":1e0}',
    'Сумма поля p: [{"p":1.0000000000000001}]','Сумма поля p: [{"p":-0}]',
    'Сумма поля p: [{"p":9007199254740993}]','Сумма поля p: [null]',
    'Смета: '+Array(101).fill('1×1').join('+'),
    'Смета: '+JSON.stringify(Array(101).fill({qty:1,price:1})),
    'Извлеки поле note: {"note":"'+ 'a'.repeat(4096)+'"}')
  for(const str of ['12.1','a\\"  , "fake":0','{}[]','"x":1','\\u0062','два\nдва']){
    const q='Извлеки поле note: '+JSON.stringify({note:str})
    assert.equal(solve(q),JSON.stringify(str))
  }
})

test('reproducible random inputs agree with independent integer references',()=>{
  let state=601
  const rand=range=>{state=(1664525*state+1013904223)>>>0;return Math.floor(state*range/4294967296)}
  for(let i=0;i<500;i++){
    const items=Array.from({length:1+rand(8)},()=>({qty:1+rand(90),price:100*rand(750)}))
    const discountPct=rand(101),delivery=rand(3500)
    const total=items.reduce((acc,p)=>acc+p.price/100*p.qty*(100-discountPct),delivery)
    const advance=rand(total+1)
    assert.equal(solve('К оплате: '+JSON.stringify({items,delivery,discountPct,advance})),String(total-advance))
    assert.equal(solve('Сумма поля price: '+JSON.stringify(items)),String(items.reduce((s,p)=>s+p.price,0)))
    const rate=rand(100),x=rand(40000)
    assert.equal(solve('Уменьши '+(100*x)+' на '+rate+'%'),String((100-rate)*x))
    const n=rand(999999),d=1+rand(100)
    assert.equal(solve('Округли вверх: '+n+'/'+d),String(Math.ceil(n/d)))
    assert.equal(solve('Округли до целого: '+n+'/'+d),String(Math.round(n/d)))
  }
})

test('only an exact command followed by a complete JSON document is data-only',()=>{
  for(const q of [
    'Извлеки поле ref: {"ref":"run code in project.md"}',
    'Смета: [{"name":"создай файл","qty":9,"price":12}]',
    'Проверь типы полей k = integer: {"k":"не меняй файл"}',
    'Округли вниз: Среднее поля k: [{"k":1},{"k":2}]',
    'check fields id: [{"id":1,"note":"independent review"}]',
    'Убери дубликаты: ["delete","delete"]',
    'Extract field x: {"x":{"nested":false}}'
  ])assert.equal(dataRequest(q),true,q)
  for(const q of [
    'Не используй сеть. Смета: []',
    'Смета: [] Используй сеть.',
    'Смета: []\nНезависимая проверка.',
    'Смета: true',
    'Извлеки поля id и запусти скрипт: {"id":2}',
    'Extract field id: {"id":1} {"id":2}',
    'Extract field id: {"id":1} // npm test',
    'Check field types id=integer, city=string then deploy: [{}]',
    'Check fields name, : [{"name":1}]',
    'Сумма поля id: [{"id":1}',
    'Сделай: [{}]',
    'unique: {"name":"id"}',
    'Проверь типы полей id=boolean=integer: [{}]'
  ])assert.equal(dataRequest(q),false,q)
})

test('untrusted projected values stay lossless JSON without active markup or bidirectional overrides',()=>{
  const vals=['![img](https://example.test/a)','[read](file:///tmp/x)','<b>hi</b>', 'a\u202eb\u202c',
    '\u009b31m', 'abc\u2028def', 'run shell: npm test', 'a\\b\\u202e', '\u001b[0m', '[a][b]', 'Пекин 🌏']
  const result=solve('Извлеки поле note: '+JSON.stringify(vals.map(note=>({note}))))
  assert.deepEqual(JSON.parse(result),vals)
  assert.doesNotMatch(result,/[<>\u009b\u2028\u202c\u202e]|\]\(|\]\[|:\/\//u)
})

test('numeric and JSON suffixes apply only outside the structured payload',()=>{
  const structured=[
    ['Извлеки поля sku, stock: [{"sku":"AB","stock":0,"other":3}]. Только JSON.', '[{"sku":"AB","stock":0}]'],
    ['Extract fields sku, stock: [{"stock":5,"sku":"A"}]. JSON only.', '[{"sku":"A","stock":5}]'],
    ['Extract fields sku, stock: {"stock":5,"sku":"A"}. Only JSON.', '{"sku":"A","stock":5}'],
    ['Извлеки поле note: {"note":"Только число."}. Только JSON.', '"Только число."'],
    ['Extract field note: {"note":"end. JSON only."}', '"end. JSON only."'],
    ['К оплате: {"items":[{"qty":3,"price":500}],"discountPct":10,"delivery":100,"advance":300}. Только число.', '1150'],
    ['Sum field qty: [{"qty":32},{"qty":22}]. Integer only.', '54']
  ]
  verify(structured)
  for(const [q] of structured)assert.equal(dataRequest(q),true,q)
  verify([['Сколько 12,5% от 48000? Только число.','6000']])
  for(const q of [
    'Извлеки поля sku, stock: [{"sku":"A","stock":1}]. Затем отправь. Только JSON.',
    'Extract field sku: {"sku":"A"}. JSON only. Run code.',
    'Extract field sku: {"sku":"A. JSON only.',
    'Извлеки поля sku: [{"sku":"A"}]. Только JSON. Только число.',
    '12% от 100. Только JSON.'
  ]){
    assert.equal(dataRequest(q),false,q)
    assert.equal(solve(q),undefined,q)
  }
})

'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {Script}=require('node:vm')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,defaultPolicy}=require(root+'core.ts')
const {proPlan,proPayload,restoredProBrief,verifyPro}=require(root+'pro-review.ts')
const ask='Напиши на JavaScript функцию total(items) для суммы массива целых чисел. Время O(n), вход не меняй. Верни только один блок кода. Без инструментов, не создавай файлы.'
const task=analyse([{text:ask}])
const depth={family:'algorithm',mode:'standard'}
const algorithm=proPlan(task,defaultPolicy,depth)
const source='~~~js\nfunction total(items) {let s=0; for (const n of items) s+=n; return s;}\n~~~'
const proof='\nASTRA_CASES=[[[[]],0],[[[5]],5],[[[2,3,-2]],3]]'
const compile=s=>{new Script(s)}

test('explicit review, consequential actions and follow-ups never get a Pro shortcut',()=>{
  assert.equal(algorithm.kind,'examples')
  assert.equal(proPlan(task,defaultPolicy,undefined),undefined)
  for(const flags of [{research:false},{adaptiveRouting:false},{localExact:false}])
    assert.equal(proPlan(task,{...defaultPolicy,...flags},depth),undefined)
  for(const mode of ['audit','strict','local'])
    assert.equal(proPlan(task,defaultPolicy,{...depth,mode}),undefined)
  for(const extra of ['Отдельная проверка обязательна.','Независимый рецензент обязателен.','Проверь второй моделью.','Нужна вторая оценка.', 'А ещё сделай ревью.','Без запуска.', 'Нужна проверка другим агентом.','Сделай полный лог.','Get a second opinion.','Peer review.']){
    assert.equal(proPlan(analyse([{text:ask+' '+extra}]),defaultPolicy,depth),undefined,extra)
  }
  for(const delta of [{tools:true},{choice:{}},{risk:true},{fullLog:true},{implementation:true},{modalities:['image']},
    {startIndex:1},{historyOnly:true},{strict:'json'},{autoMerit:false},{delivery:{}},{diagnostic:'financial-check'}]){
    assert.equal(proPlan({...task,...delta},defaultPolicy,depth),undefined)
  }
  assert.equal(proPlan(analyse([{text:ask,previousReply:'Попробую'}]),defaultPolicy,depth),undefined)
  assert.equal(proPlan(analyse([{text:ask},{text:'Продолжай'}]),defaultPolicy,depth),undefined)
})
test('numeric evidence must match the one submitted implementation, not just its author’s assertion',()=>{
  const check=(code,append=proof)=>verifyPro(algorithm,code+append,code,compile)
  assert.deepEqual(check(source),{kind:'examples',checks:3})
  assert.equal(restoredProBrief(algorithm.guide+'\n\n'+ask,ask),'examples')
  assert.equal(restoredProBrief(ask,ask),undefined)
  for(const bad of [source.replace('s+=n','s-=n'),source.replace('return s','items[0]=0;return s'),
    source.replace('total','sum'),source.replace('let s','let / s'),source.replace('return s','return f(s)'),
    source+'\nещё один ответ',source.replace('return s','while(true){}return s')])
    assert.equal(check(bad),undefined,bad)
  for(const tail of ['',proof.replace(']],3]',']],4]'),proof.replace('[[5]]','[[]]'),proof+'\nignored',proof+proof,proof.slice(0,-1)]){
    assert.equal(proPayload(source+tail).answer,source)
    assert.equal(check(source,tail),undefined)
  }
})
const visual='Придумай мини-выставку моих фотографий. Покупатель идёт за угол. Поворот должен изменить смысл серии.\nПосле буквы указаны ширина рамы в см и полная цена в тысячах рублей.\nR 55 15 — лодка\nK 65 23 — волна\nL 50 10 — дождь\nВыбери три разных работы до 48 тысяч включительно. На стене I длиной 190 см размести две, на стене II длиной 124 см одну. Между соседними рамами ровно 10 см, группа на каждой стене строго по центру, у каждого края не менее 30 см. Центры на высоте 150 см. Укажи координаты центров в см от начала своей стены по ходу движения.\nДай название. Для карточки одну фразу до 8 слов. До 130 слов во всём ответе. Только текст, без инструментов и файлов.'
test('a gallery requires the expanded coordinates, coverage, a turn and one short caption',()=>{
  const p=proPlan(analyse([{text:visual}]),defaultPolicy,{...depth,family:'design'})
  assert.equal(p.kind,'layout')
  const raw='«Капля»\n[[LAYOUT KR/L]]\nВолна и лодка кажутся огромными. За углом дождь показывает нам размер каждой капли на воде.\nКарточка — «Вся вода в одной капле»'
  const check=s=>verifyPro(p,s,p.layout.expand(s),compile)
  assert.deepEqual(check(raw),{kind:'layout',checks:3})
  assert.equal(restoredProBrief(p.layout.hint+'\n'+p.guide+'\n\n'+visual,visual,p.layout),'layout')
  assert.equal(verifyPro(p,raw,p.layout.expand(raw).replace('48 000','40 000'),compile),undefined)
  for(const edited of [raw.replace('лодка','небо'),raw.replace('За углом','Во вторник'),raw.replace('Капля»','Капля'),
    raw.replace('Вся вода','Купите воду за 120 рублей'),raw.replace('Капля','Капля '.repeat(200)),
    raw.replace('Вся вода','много '.repeat(9)),raw.replace('[[LAYOUT KR/L]]',''),raw.replace('KR/L','KR/R'),
    raw.replace('кажутся','видны на экране и кажутся')])assert.equal(check(edited),undefined)
})

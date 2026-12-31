'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {analyse,preview,defaultPolicy,selfContained,meritDomain,reviewPrompt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const {reconcile}=require('../package/project/.opencode/plugins/astra-auto/reconcile.ts')
const spec=`Проверь реестр 3 счетов.
Поля: ID версия счет тип сумма. Максимальная версия по ID. Удали точные дубли.
VOID = отмена. Оплачено = PAY - REV. Начислено = ADD + FIX. Остаток = начислено - оплачено. Без переноса переплат.
Только JSON. Счета: Л-1, Л-2, Л-3 — остатки. итоги: billed, paid, debt, credit, net, count.`
const rows=`a 1 Л-1 ADD 1740
b 3 Л-2 PAY 540
b 2 Л-1 PAY 450
c 1 Л-2 ADD 500
d 1 Л-1 REV 10
e 1 Л-1 FIX -210
f 1 Л-3 ADD 700
f 2 Л-3 VOID 0
g 1 Л-1 PAY 700
g 1 Л-1 PAY 700`
const q=spec+'\n'+rows
const task=text=>analyse([{text}])
test('local reconciliation follows global versions, signs, duplicate records and inactive accounts',()=>{
 const result={'Л-1':840,'Л-2':-40,'Л-3':0,billed:2030,paid:1230,debt:840,credit:40,net:800,count:6}
 for(const txt of [q,spec+'\n'+rows.split('\n').reverse().join('\r\n')]){
  assert.deepEqual(JSON.parse(reconcile(txt)),result)
  assert.deepEqual(JSON.parse(task(txt).expected),result)
  assert.deepEqual(preview([],task(txt),defaultPolicy).stages,[{stage:'exact',route:'local'}])
 }
 assert.equal(preview([],task(q),{...defaultPolicy,localExact:false}).blocked,true)
})
test('unresolved scope, conflicting versions, unseen rules, unsupported keys and unsafe integers fall back',()=>{
 for(const bad of [q+'\nb 3 Л-1 PAY 540',q+'\na 1 Л-1 FIX 1740',q+'\nНужна независимая рецензия.',
  q+'\nРассчитай проценты',q+'\nза 2026 год',q+'\nтолько 2 счета',q+'\n{bad}',q.replace('Максимальная','Минимальная'),
  q.replace('3 счетов','2 счетов'),q.replace('PAY - REV','PAY + REV'),q.replace('1740','-1740'),q.replace('VOID 0','VOID 1'),q.replace('Л-3','__proto__'),
  q.replace('ADD + FIX','ADD + ADD'),q.replace(' Л-1 ADD',' Л-5 ADD'),q.replace('540','540.5'),q.replace('1740','999999999999999999'),
  q+'\n'+Array.from({length:11},(_,i)=>'z'+i+' 1 Л-1 ADD 999999999999999').join('\n')]){
   assert.equal(reconcile(bad),undefined,bad)
   assert.equal(task(bad).expected,undefined)
 }
})
test('different counts, daily receipts and refunds reconcile under row permutations',()=>{
 for(let z=1;z<=30;z++){
  const more=Array.from({length:z},(_,k)=>'v'+k+' 4 Л-2 PAY '+(k+1))
  const t=JSON.parse(reconcile(q+'\n'+[...more,...more.reverse()].join('\n')))
  assert.equal(t.paid,1230+z*(z+1)/2)
  assert.equal(t.net,t.debt-t.credit)
  assert.equal(t.count,6+z)
 }
})
test('a standalone algorithm is checked on its merits, never reduced to a bare approval',()=>{
 const text='Напиши JavaScript функцию подсчёта букв с учётом повторов за время O(n). Верни только один блок кода. Без инструментов, не создавай файлы.'
 const t=task(text),m=[{role:'user',text}]
 assert.equal(meritDomain(t),'algorithm')
 assert.equal(t.independent,true)
 assert.equal(selfContained(t,m),true)
 for(const extra of [' Покажи process.pid.',' Нужен require("fs").',' Учти версию ОС.', ' Укажи текущую ветку.']){
   assert.equal(selfContained(task(text+extra),[{role:'user',text:text+extra}]),false)
 }
 const answer='not trusted "answer"',prompt=reviewPrompt(m,answer,undefined,[],'algorithm')
 assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),{task:text,answer})
 assert.match(prompt,/basis/)
})
test('ledger comparisons preserve integer precision and reject duplicates, missing and additional data',()=>{
 const {validate}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 const t=task(q),data=JSON.parse(t.expected)
 const copy=JSON.stringify(Object.fromEntries(Object.entries(data).reverse()),null,2)
 assert.equal(validate(t,copy).verified,true)
 for(const x of [copy.replace('840','840.00000000000001'),copy.replace('840','841'),copy.replace('{','{"net":800,'),copy.replace('{','{"extra":0,'),copy.slice(2)])assert.equal(validate(t,x).ok,false)
 assert.equal(reconcile(q.replace('billed, paid','paid,billed')),t.expected)
 assert.equal(reconcile(q.replace('billed, paid','paid,paid')),undefined)
})
test('right-sizing keeps the same model and preserves full effort for bigger or explicit reviews',()=>{
 const {inventory,policy,critics}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 const p=policy({providers:['fixture']})
 const pool=inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({id,providerID:'fixture',enabled:true,variants:['medium','high','xhigh','max'].map(id=>({id})),capabilities:{input:['text'],output:['text']},limit:{context:256000,output:32000}})),p)
 const text='Напиши JavaScript функцию подсчёта букв с учётом повторов за время O(n). Верни только один блок кода. Без инструментов, не создавай файлы.'
 const t=task(text),worker=pool.find(c=>c.ref.id==='gpt-6.2-sol'&&c.ref.variant==='high')
 const pick=(source,extra=100)=>critics(pool,source,p,[],worker,extra,1).reviewer.ref
 assert.equal(pick(t).variant,'medium')
 for(const normal of [pick(t,6500),...['Нужна независимая проверка.','Нужна независимая рецензия.','Нужен независимый рецензент.','Have it independently reviewed.'].map(q=>pick(task(text+' '+q))),pick({...t,goal:'previous'}),pick({...t,fullLog:true})]){
  assert.equal(normal.id,pick(t).id)
  assert.equal(normal.variant,'high')
 }
})
test('a visual brief keeps the entire original, checks visible relationships, and cannot replace follow-up history',()=>{
 const {executionPrompt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 const text='Придумай авторскую мини-выставку моих фотографий для показа квартиры. Нужна история в двух залах. Размести снимки с одинаковыми отступами. Только текст, без инструментов и файлов.'
 const t=task(text),m=[{role:'user',text}]
 assert.equal(meritDomain(t),'design')
 const input=executionPrompt(t,m)
 assert(input.includes('глазами зрителя'))
 assert(input.endsWith(text))
 assert(reviewPrompt(m,'макет',undefined,[],'design').includes('видимую связь'))
 assert(executionPrompt(t,[{role:'assistant',text:'Исходные ограничения'},...m]).includes('Исходные ограничения'))
})

'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const base='../package/project/.opencode/plugins/astra-auto/'
const {analyse,inventory,policy,stages,refKey,critics}=require(base+'core.ts')
const {measurement}=require(base+'research.ts')
const {depthPlan,depthRecord,canUseLocal,correctionKey,revokeRecords,localShape}=require(base+'review-depth.ts')
const p=policy({providers:['fixture']})
const pool=inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({id,providerID:'fixture',enabled:true,variants:['medium','high','xhigh','max'].map(id=>({id})),capabilities:{input:['text'],output:['text']},limit:{context:256000,output:32000}})),p)
const task=text=>analyse([{text}])
const ask=task('Придумай название кофейни')
const code=task('Напиши JavaScript функцию подсчёта букв с учётом повторов за время O(n). Верни только один блок кода. Без инструментов, не создавай файлы.')
const art=task('Придумай мини-выставку моих фотографий в двух залах. Нужна понятная без слов история, видимая связь между кадрами и поля не менее 20 см. Только текст, без инструментов и файлов.')
const author=t=>stages(pool,t,p).first?.candidate
const plan=(rows=[],t=ask,settings=p,models=pool)=>depthPlan(t,settings,models,author(t),rows)
const run=(worker,route,tokens)=>({role:worker?'worker':'review',stage:worker?'execution':'review',requested:route,actual:route,requests:1,tokens:{input:tokens,output:1,reasoning:1,cache:{read:0,write:0}}})
function sample(i,t=ask,{accepted=true,cost=60,local=false,rows=[],retry=false}={}){
 const x=plan(rows,t),calls=[run(true,x.author,70)]
 if(!local)calls.push(run(false,x.judge,cost))
 if(retry)calls[0].retries=1
 const trace=calls.map((o,j)=>({ref:o.actual,result:j===0?'format-pass':accepted?'review':'review-veto'}))
 return {...measurement(t.kind,accepted,calls,1000),depth:depthRecord(x,'chat-'+i,'m',calls,trace,accepted,local)}
}
const train=(t=ask)=>[1,2,3].map(i=>sample(i,t))
test('only 3 distinct, clean reviews with a meaningful share of cost unlock two optional checks',()=>{
 const rows=train()
 assert.equal(plan(rows).mode,'local')
 assert.equal(plan(rows.slice(1)).mode,'standard')
 assert.equal(plan([rows[0],...rows.slice(0,2)]).mode,'standard')
 assert.equal(plan([1,2,3].map(i=>sample(i,ask,{cost:3}))).mode,'standard')
 for(const i of [4,5])rows.push(sample(i,ask,{rows,local:true}))
 assert.equal(plan(rows).mode,'audit')
 rows.push(sample(6))
 assert.equal(plan(rows).mode,'local')
 assert.equal(plan(rows,ask,{...p,maxRequests:6}).mode,'standard')
 assert.equal(plan(rows,ask,{...p,research:false}),undefined)
 assert.equal(plan(rows,ask,{...p,adaptiveRouting:false}),undefined)
 assert.equal(plan(rows,ask,p,pool.map(x=>({...x,context:32768}))).mode,'standard')
})
test('unverified, retried and partial turns cancel local mode and never supply positive evidence',()=>{
 const history=train()
 for(const bad of [sample(4,ask,{accepted:false}),sample(4,ask,{retry:true}),{...sample(4),uncached:null},
  {...sample(4),retries:1},{...sample(4),reviews:0},{...sample(4),requests:1}]){
  assert.equal(plan([...history,bad]).mode,'strict')
  assert.equal(plan([...history,bad,...train()]).mode,'local')
 }
 const x=plan(history)
 const worker=run(true,x.author,9)
 assert(canUseLocal(x,ask,'Линия света',[worker]))
 assert(!canUseLocal(x,ask,'Линия света',[{...worker,tokens:null}]))
 assert(!canUseLocal(x,ask,'Линия света',[{...worker,actual:'other'}]))
 assert(!canUseLocal(x,{...ask,independent:true},'Линия света',[worker]))
})
test('no risk, file, subject, follow-up, review or tool request can inherit the shortcut',()=>{
 const history=train()
 for(const text of ['Придумай название лекарства','Придумай название кофейни и придумай логотип','Напиши функцию JS для удаления данных',
   'Придумай название кофейни. Нужна вторая оценка.','Придумай название кофейни. Нужна независимая рецензия.',
   'Проверь SQL SELECT count(*) FROM orders','Что такое декоратор в Python? Удали файл.',
   'Придумай название кофейни. Выполни команду в shell','Придумай слоган для кредита','Придумай название кофейни в проекте']) {
  const t=task(text)
  if(author(t))assert.notEqual(plan(history,t)?.mode,'local',text)
 }
 for(const change of [{goal:'previous'},{risk:true},{tools:true},{choice:{required:true}},{strict:'number'},
    {historyOnly:true},{modalities:['image']},{creative:{mixed:true}},{delivery:{images:0,files:[]}}])
  assert.equal(depthPlan({...ask,...change},p,pool,author(ask),history),undefined)
})
test('veto switches the same judge back to high for design and algorithms until three new reviewed passes',()=>{
 for(const t of [art,code]){
  assert(t.independent)
  const rows=train(t)
  const base=plan(rows,t)
  assert.equal(base.mode,'standard')
  assert.match(base.judge,/#medium$/)
  rows.push(sample(4,t,{accepted:false}))
  assert.equal(plan(rows,t).mode,'strict')
  const strict=critics(pool,t,p,[],author(t),0,1,true).reviewer
  assert.equal(refKey(strict.ref),plan(rows,t).judge)
  assert.equal(plan(rows,t).judge,base.judge.replace('#medium','#high'))
  assert(!canUseLocal(base,t,'Пример',[run(true,base.author,15)]))
  for(let i=5;i<=7;i++)rows.push(sample(i,t,{rows}))
  assert.equal(plan(rows,t).mode,'standard')
 }
})
test('a late complaint invalidates old author evidence and the current cohort, retaining unrelated families',()=>{
 const rows=[...train(),sample(4),sample(5,code)]
 rows[0].reviewed={outcome:'pass'}
 for(const text of ['Мне не нравится','Ты ошибаешься','Неправильный ответ','Чини!','Не работает','Это неверно']){
  const reset=revokeRecords(rows,correctionKey('chat-1','m',text))
  assert.equal(plan(reset).mode,'strict',text)
  assert.equal(reset[0].reviewed.outcome,'withdraw')
  assert.equal(reset.at(-1),rows.at(-1))
 }
 assert(!correctionKey('chat-1','m','Мне нравится'))
 assert(!revokeRecords(rows,correctionKey('other','m','Неверно')))
})
test('reject refusals, echoed prompts and off-topic replies even after successful reviews',()=>{
 for(const text of ['Не буду','Название кофейни','Придумай название кофейни','Не могу помочь','Я не в курсе и вам не буду отвечать.','Онлайн\nКофейня'])
   assert(!localShape('name',text,ask.last),text)
 const q='Что делает Array.map в JavaScript?'
 for(const text of ['Я не в курсе и вам не буду отвечать.','Списки могут содержать много предметов.','Я не знаю, что делает этот метод map.'])
  assert(!localShape('definition',text,q),text)
 assert(localShape('definition','Метод map создаёт новый массив результатов преобразования элементов.',q))
})
test('equivalent short definitions share routing, but a misleading static method still gets a reviewer',()=>{
 const q='Объясни одним предложением, что делает Array.prototype.find в JavaScript?'
 const other=q.replace('Объясни','Поясни')
 assert.equal(plan([],task(q)).key,plan([],task(other)).key)
 assert(!localShape('definition','Array.find() возвращает первый подходящий элемент или undefined.',q))
 assert(localShape('definition','Array.prototype.find() возвращает первый подходящий элемент или undefined.',q))
})

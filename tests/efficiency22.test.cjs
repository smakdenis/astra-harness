'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {Script}=require('node:vm')
const root='../package/project/.opencode/plugins/astra-auto/'
const c=require(root+'core.ts')
const {vetoRoute,reviewSample,reviewedRoute,measurement,efficiency}=require(root+'research.ts')
const {correctionKey,revokeRecords}=require(root+'review-depth.ts')
const {notes,changeNotes,noteCommand,noteReferences}=require(root+'project-notes.ts')
const {stockCounter}=require(root+'reconcile.ts')
const p=c.policy({providers:['fixture'],maxRequests:24,creativeMaxOutput:8192,localSiteMaxOutput:12288})
const pool=c.inventory(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol'].map(id=>({id,providerID:'fixture',enabled:true,
  variants:['medium','high','xhigh','max'].map(id=>({id})),capabilities:{tools:true,input:['text'],output:['text']},
  limit:{context:64000,output:16384}})),p)
const read=text=>c.analyse([{text}])
test('local notes bound capacity, keys, controls, paths, credentials and explicit reference syntax',()=>{
  const write=(s,a=[])=>changeNotes(noteCommand('Astra: запомни '+s),a)
  const saved=write('МУЗЕЙ = Зал А').save
  assert.deepEqual(notes(saved),[{name:'музей',value:'Зал А'}])
  assert.deepEqual(noteReferences('Заголовок\n@память(МУЗЕЙ,зал,зал)'),['музей','зал'])
  for(const s of ['в строке @память(ключ)','> @память(ключ)','@память(ключ)\nвопрос'])assert.deepEqual(noteReferences(s),[])
  for(const s of ['a = пароль 5','a = https://example.invalid','a = /etc/data','__proto__ = x','b = a\nz','C = x\u202e','d = '+'а'.repeat(513)])assert(!write(s).save,s)
  assert.throws(()=>notes(saved.concat(saved)))
  assert.throws(()=>noteReferences('@память(a,b,c,d,e)'))
  const full=Array.from({length:24},(_,i)=>({name:'k'+i,value:'x'}))
  assert(!write('new = one',full).save)
  assert.equal(write('k4 = two',full).save.length,24)
})
test('creative author has room to finish, review, tool and explicit limits are separate',()=>{
  const t=read('Придумай законченную историю-комикс из 12 кадров. Это сложная задача, нужна детальная разработка сюжета и конфликт героев. Подробно опиши 12 кадров. Без инструментов и файлов.')
  const art={...t,complex:true}
  assert(c.editorialPair(art))
  assert.match(c.preview(pool,art,p).stages[0].route,/-astra#max$/)
  assert(c.preview(pool,art,p).stages.some(x=>x.stage==='review'))
  assert.equal(c.outputCap(art,p),8192)
  assert.equal(c.outputCap(c.reviewTask(art),p),4096)
  assert.equal(c.resources(art,{...p,maxChildSeconds:10}).timeoutMs,10000)
  for(const changes of [{risk:true},{tools:true},{choice:{required:true}},{modalities:['image']}]){
    assert.equal(c.outputCap({...art,...changes},p),4096)
    assert(!c.editorialPair({...art,...changes}))
  }
  assert.throws(()=>c.policy({creativeMaxOutput:99999}))
  assert.equal(c.outputCap(art,c.policy({maxOutput:768})),768)
})
test('large inline page retains full source in review and original message, only exact completed writer receipt compacts',()=>{
  const goal='Создай премиальный сайт. Один новый demo.html с кодом внутри. Без shell и сети.'
  assert.equal(c.singlePageBrief(goal),'demo.html')
  assert(!c.singlePageBrief(goal+' Добавь app.js.'))
  const body='<html><style>body{color:black}</style><body><main id="box">'+'Фотография'.repeat(500)+'</main><script>const item=1;</script></body></html>'
  const proof=text=>c.localSiteChecks({observedFiles:[{path:'demo.html',text,sha256:'sha'}]},code=>new Script(code))
  const check=proof(body)
  assert(check?.inline)
  assert(!proof(body.replace('item=1','item=(')))
  assert(!proof(body.replace('<main','<p id="box"></p><main')))
  assert(!proof(body.replace('<script>','<script type="module">')))
  assert(c.siteReviewText([{role:'user',text:goal}],'saved',{observedFiles:[{path:'demo.html',text:body,sha256:'sha'}]},[],check).includes(body))
  const input={path:'demo.html',content:body}
  const call={id:'a',name:'write',type:'tool-call',input}
  const result={id:'a',name:'write',type:'tool-result',result:{type:'text',value:'saved'}}
  const messages=[{role:'user',content:goal},{role:'assistant',content:[call]},{role:'tool',content:[result]}]
  const ticket={id:'a',tool:'write',file:'demo.html',hash:'sha',inputHash:JSON.stringify(input),bytes:body.length}
  const slim=c.compactPageReceipt(messages,ticket,JSON.stringify)
  assert(slim[1].content[0].input.content.length<500)
  assert.equal(messages[1].content[0].input.content,body)
  for(const delta of [{id:'b'},{inputHash:'changed'},{tool:'patch'}])
    assert.equal(c.compactPageReceipt(messages,{...ticket,...delta},JSON.stringify),messages)
  result.running=true
  assert.equal(c.compactPageReceipt(messages,ticket,JSON.stringify),messages)
})
test('review packets reuse exact bullet positions without dropping any instruction',()=>{
  const text='Ограничения\n- Вход оставить неизменным.\n- Вернуть последовательность в исходном порядке.\nИсключение в последней строке.'
  const packet=c.reviewPrompt([{role:'user',text}],'Ok',undefined,text.split('\n').slice(1,3).map(x=>x.slice(2)))
  assert.equal(JSON.parse(packet.split('\n').at(-1)).task,text)
  assert.equal(packet.split('последовательность').length,2)
  assert(!c.reviewVerdict('{"verdict":"pass","defects":[]}',2))
})
const intro='Подготовь синтетические данные для Excel за март 2025. Для ID бери максимальную ревизию, при равенстве последнюю. Затем отбрось VOID и другие месяцы. SALE увеличивает, REF уменьшает оборот. Используй цену операции. Возврат не делает остаток отрицательным. По дате и затем ID. Причины QTY, PRICE, SKU, OVER. Остатки до начала месяца T=2, R=0.'
const end='Только JSON с ключами sku, totals и rejected. Поля inc, dec, units, net. Без инструментов.'
const doc=rows=>intro+'\n\nID;rev;date;type;sku;qty;price\n'+rows.join('\n')+'\n\n'+end
test('independent inventory counter handles reordered dates, ties, wrong price, priority, empty months and rollover',()=>{
  const q=doc(['W;1;2025-03-01;SALE;R;2;3','Z;1;2025-03-02;REF;T;9;2','A;1;2025-03-02;SALE;T;3;3',
    'A;1;2025-03-02;SALE;T;7;3','W;2;2025-04-01;SALE;R;5;4','P;1;2025-03-04;REF;X;0;-1',
    'Q;1;2025-03-03;SALE;A;1;-7','R;1;2025-03-05;REF;R;1;6'])
  const expected={inc:7,dec:9,units:0,net:3}
  assert.deepEqual(stockCounter(q),{sku:{T:expected,R:{inc:0,dec:0,units:0,net:0}},totals:expected,rejected:[['Q','PRICE'],['P','QTY'],['R','OVER']]})
  const t=read(q)
  assert.deepEqual(c.stockProof(t,p),stockCounter(q))
  for(const delta of [{risk:true},{tools:true},{textOnly:false},{choice:{}},{strict:undefined},{startIndex:1},{fullLog:true},{modalities:['image']}]){
    assert(!c.stockProof({...t,...delta},p))
  }
  assert(!c.stockProof(t,{...p,localExact:false}))
  for(const changed of [q.replace('03-05','02-30'),q.replace('синтетические','рабочие'),q+' Нужна независимая рецензия.',
    q.replace('синтетические','не синтетические'),q+' Передай другой модели для проверки.',q+' Требуется ревью.',q+' Real data.',
    q.replace('REF;T;9','BAD;T;9'),q.replace('7;3','1000000000;1000000000')])assert(!stockCounter(changed))
  for(let n=1;n<80;n++){
    const variation=doc(['A;1;2025-03-02;SALE;R;'+n+';10','B;1;2025-03-02;REF;R;4;4'])
    assert.equal(stockCounter(variation).totals.net,n*10-(n<4?0:16))
  }
})
const code=read('Напиши JavaScript функцию группировки по ключу, учитывай отрицательные значения. Без инструментов и файлов.')
const first=c.stages(pool,code,p).first.candidate
const judge=c.critics(pool,code,p,[],first,0,4).reviewer
function sample(session,level,net,fail=false){
  const key=c.refKey({...first.ref,variant:level}),reviewer=c.refKey(judge.ref)
  const call=(role,stage,actual,input)=>({role,stage,requested:actual,actual,requests:1,tokens:{input,output:1,reasoning:0,cache:{read:0,write:0}}})
  const attempts=[call('worker','execution',key,net-12),call('review','review',reviewer,10)]
  const trace=[{ref:key,result:'format-pass'},{ref:reviewer,result:fail?'review-veto':'review'}]
  const reviewed=reviewSample(code,p,pool,attempts,trace,!fail,fail,session,false,'msg')
  assert(reviewed)
  return {...measurement('code',!fail,attempts,23),reviewed}
}
test('distinct independent vetoes increase effort, a single vote or unsafe scope never does',()=>{
  const rows=[sample('s','high',120,true),sample('b','high',130),sample('c','high',140,true)]
  const decision=(rows,t=code)=>vetoRoute(t,p,pool,rows)
  assert.equal(first.ref.variant,'high')
  assert.equal(decision(rows).to,c.refKey({...first.ref,variant:'xhigh'}))
  assert(!decision(rows.slice(1)))
  assert(!decision(rows.concat(sample('z','xhigh',180,true))))
  assert(!decision(rows.concat([1,2,3].map(i=>sample('up'+i,'xhigh',160)))))
  assert(!decision([rows[0],rows[1],rows[0]]))
  for(const param of [{tools:true},{choice:{required:true}},{risk:true},{goal:'old'}])assert(!decision(rows,{...code,...param}))
  assert(!vetoRoute(code,{...p,adaptiveRouting:false},pool,rows))
  assert(!decision(revokeRecords(rows,correctionKey('c','msg','Не работает'))))
})
test('cheaper same-model effort requires five proven pairs per level, no complaint, no missing bill',()=>{
  const rows=Array.from({length:10},(_,i)=>sample('chat'+i,i<5?'high':'medium',i<5?140:100))
  const plan=cases=>reviewedRoute(code,p,pool,cases)
  assert.equal(plan(rows).reason,'reviewed-effort')
  assert.equal(plan(rows).to,c.refKey({...first.ref,variant:'medium'}))
  assert(!plan(rows.slice(1)))
  assert(!plan(rows.concat(sample('veto','medium',100,true))))
  assert(!plan(revokeRecords(rows,correctionKey('chat6','msg','Неправильно'))))
  assert.equal(efficiency(rows).total.reviewNet,110)
  assert.equal(efficiency(rows).total.reviewPercent,9.2)
  assert.equal(efficiency([...rows,{...rows[0],tokens:null}]).total.reviewPercent,null)
  const local={...rows[0],accepted:true,kind:'spreadsheet',stockLocal:true,reviews:0}
  assert.equal(efficiency([local,{...local,accepted:false},{...local,reviews:1}]).total.stockLocal,1)
})
test('a later read keeps the same receipt and preserves the actual read response',()=>{
  const ticket={id:'a',tool:'patch',file:'one.html',bytes:7680,hash:'abc',inputHash:'hash'}
  const original=[{role:'assistant',content:[{type:'tool-call',name:'patch',id:'a',input:{patchText:'code'}}]},
    {role:'tool',content:[{type:'tool-result',name:'patch',id:'a',result:{type:'content',value:[{type:'text',text:'saved'}]}}]}]
  const first=c.compactPageReceipt(original,ticket,()=>'hash')
  const read=[{role:'assistant',content:[{type:'tool-call',name:'read',id:'b'}]},
    {role:'tool',content:[{type:'tool-result',name:'read',id:'b',result:{type:'text',value:'code'}}]}]
  assert.deepEqual(c.compactPageReceipt([...original,...read],ticket,()=>'hash'),[...first,...read])
  assert.match(first[1].content[0].result.value[1].text,/перечитал/)
})
test('story director, screenwriter and editor are different, with a fallback to Max author',()=>{
  const t=read('Придумай сложную историю-комикс из 12 кадров. Это сложная задача, нужна детальная разработка сюжета и конфликт героев. Подробно опиши 12 кадров для дизайн-выставки. Без инструментов и файлов.')
  assert.equal(c.meritDomain(t),'story')
  const worker=c.stages(pool,t,p).task
  assert.equal(c.outputCap(worker,p),8192)
  assert.equal(c.outputCap(c.reviewTask(worker),p),4096)
  assert.equal(c.outputCap({...worker,risk:true},p),4096)
  const stages=c.preview(pool,t,p).stages
  assert.deepEqual(stages.map(x=>x.stage),['concept','implementation','review'])
  assert.match(stages[0].route,/-astra#max$/)
  assert.equal(new Set(stages.map(x=>x.route.split('#')[0])).size,3)
  const short=read(t.last+' До 450 слов.')
  const compact=c.preview(pool,short,p).stages
  assert.equal(compact.length,3)
  assert.equal(compact[0].route,stages[0].route)
  assert.match(compact[1].route,/-sol#medium$/)
  assert.equal(compact[2].route,stages[2].route)
  assert(!c.shortScript(worker))
  assert(!c.shortScript({...c.stages(pool,short,p).task,startIndex:2}))
  assert(!c.shortScript(c.stages(pool,read(t.last+' До 800 слов.'),p).task))
  for(const [a,b,d] of [[pool,t,{...p,maxRequests:2}],[pool,t,{...p,creativeMaxOutput:undefined}],[pool.filter(x=>x.alias!=='gpt-6.1-sol'),t,p],[pool,{...t,strict:'json'},p],[pool,{...t,risk:true},p]])
    assert(!c.stages(a,b,d).concept)
})
test('strict single slide correction cannot replace the deck or accept an unchanged fragment',()=>{
  const t=read('Придумай сложную презентацию для музея фотографий. Разработай полный замысел и драматургию выставки, подробно раскрой тему. Ровно три слайда. Только JSON с ключами title и sections, heading до 24 символов и body до 32 символов. Без инструментов и файлов.')
  const task={...t,strict:'json',complex:true}
  const sections=[1,2,3].map(n=>({heading:'Номер '+n,body:'Образ '+n}))
  const deck=JSON.stringify({title:'Свет',sections})
  const element={heading:'Новый',body:'Новый образ'}
  const prompt=c.slideRepair(task,deck,'Слайд 2. Нет образа')
  assert(prompt)
  const fixed=c.assembleSlide(task,prompt,JSON.stringify(element))
  assert.deepEqual(JSON.parse(fixed),{title:'Свет',sections:[sections[0],element,sections[2]]})
  assert(!c.deckProblem(task,fixed))
  assert.match(c.deckProblem(task,deck.replace('Образ 3','ф'.repeat(33))),/Слайд 3/)
  assert.match(c.deckProblem(task,JSON.stringify({title:'Свет',sections:sections.slice(1)})),/3 слайдов/)
  for(const reason of ['Слайды 1 и 3','Слайд 0','Слайд 1, 2','Слайд 4','Исправить всё','Слайд 1. Слайд 2.'])assert(!c.slideRepair(task,deck,reason))
  for(const part of [deck,JSON.stringify(sections[1]),'{}','{"heading":"a","body":"b","body":"c"}'])
    assert(!c.assembleSlide(task,prompt,part))
  assert(!c.assembleSlide(task,prompt.replace('только','ещё'),JSON.stringify(element)))
})

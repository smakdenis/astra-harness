const test=require('node:test'),a=require('node:assert/strict')
const {analyse,inventory,policy,select,validate,reviewVerdict,VERSION}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const p=policy({providers:['a','b'],localProviders:['local'],prefer:['b/novel/model#xhigh','a'],crossProviderReview:true,maxOutput:1024})
const m=(providerID,id,extra={})=>({providerID,id,modelID:id,type:'chat',enabled:true,status:'active',capabilities:{tools:true,input:['text','image'],output:['text']},variants:[{id:'low'},{id:'xhigh'}],limit:{context:64000,output:8192},...extra})
const rows=[m('a','small'),m('b','novel/model'),m('local','private',{settings:{baseURL:'http://127.0.0.1:8080/v1'}}),m('blocked','foreign'),m('astra-auto','auto')]
const c=()=>inventory(rows,p)
const task=(...texts)=>analyse(texts.map(text=>({text})))
test('runtime catalog: new provider and slash IDs, placeholder and unapproved excluded',()=>{
 const r=select(c(),task('Полный анализ сравнения архитектуры'),p)
 a.equal(r.ranked[0].key,'b/novel/model#xhigh')
 a(!c().some(x=>['blocked','astra-auto'].includes(x.ref.providerID)))
})
test('new catalog becomes visible without restart; no models is explicit',()=>{
 a.equal(select(inventory([],p),task('Привет'),p).ranked.length,0)
 a.equal(select(inventory([rows[0]],p),task('Привет'),p).ranked[0].candidate.ref.providerID,'a')
 a.equal(select(c(),task('Привет'),p).ranked[0].candidate.ref.providerID,'b')
})
test('30 turns retain original task and orthogonal constraints, new translation resets',()=>{
 const t=task('Исправь баг. Не меняй файлы. Нужна независимая проверка и полный лог.',...Array(30).fill('продолжай'))
 a.equal(t.kind,'code');a(t.independent&&t.noWrite&&t.fullLog)
 const n=task(t.goal,'продолжай','Переведи: hello')
 a.equal(n.kind,'text');a(!n.independent&&!n.noWrite&&!n.tools)
})
test('stop holds across continuation and prevents writes',()=>{
 const t=task('Исправь баг','Стоп. Только объясни причину, больше ничего не меняй','доделай')
 a(t.stopped&&t.noWrite)
})
test('solo remains orthogonal to full log and independent conflict visible',()=>{
 const t=task('Самостоятельно: разбери полный лог сборки','дальше')
 a(t.solo&&t.fullLog)
})
test('file edit is not downgraded to text',()=>{a(task('Сократи: заголовок в README.md и сохрани изменения').tools)})
test('local-only and vision exclude all cloud / nonvision',()=>{
 const t=analyse([{text:'Прочитай картинку только локально, без облака',files:[{uri:'data:image/png;base64,AAA'}]}])
 a(t.local);a.deepEqual([...new Set(select(c(),t,p).ranked.map(x=>x.candidate.ref.providerID))],['local'])
 const remote=m('local','wrong',{settings:{baseURL:'https://example.test/v1'}})
 a.equal(inventory([remote],p).length,0)
})
test('unknown capability or small window cannot bypass required tools',()=>{
 const t=task('Исправь код')
 const model=m('a','no-tools',{capabilities:{tools:false,input:['text'],output:['text']}})
 const small=m('a','tiny',{limit:{context:1000,output:4096}})
 a.equal(select(inventory([model,small],p),t,p).ranked.length,0)
})
test('disabled/deprecated model never ranked',()=>{
 a.equal(inventory([m('a','disabled',{enabled:false}),m('a','old',{status:'deprecated'})],p).length,0)
})
test('strict JSON/number and false verifier are rejected',()=>{
 a(!validate(task('Ответ только JSON'),'JSON: {}').ok)
 a(!validate(task('Только число'),'Ответ 42').ok)
 a(!reviewVerdict('{"verdict":"pass","defects":["bad"]}'))
 a(!reviewVerdict('pass'))
 a(reviewVerdict('{"verdict":"pass","defects":[]}'))
 a(!validate(task('Выполни задачу'),'Я не выполнил задачу.').ok)
})
test('exact answers verified for integer arithmetic; incorrect output rejected',()=>{
 for(const [q,expected] of [['calculate 2+2','4'],['вычисли: -3 * 8','-24'],['calculate 4/2','2'],['посчитай 999999999999999 + 1','1000000000000000']]){
  const t=task(q);a(validate(t,expected).verified);a(!validate(t,expected+'1').ok)
 }
 a.equal(task('calculate 2+2','continue').expected,'4')
 a.equal(task('calculate 12/0').expected,undefined)
})
test('no inherited score for differently named model or variant; deduplicate task observations',()=>{
 const o=Array.from({length:10},()=>({ref:'a/old',kind:'code',ok:true,version:VERSION,task:'same'}))
 const r=select(c(),task('Исправь баг'),p,o)
 a(r.ranked.every(x=>x.n===0))
 const o2=o.map(x=>({...x,ref:'a/small'}))
 a.equal(select(c(),task('Исправь баг'),p,o2).ranked.find(x=>x.key==='a/small').n,1)
})
test('invalid policy rejected and default allows no external provider',()=>{
 a.throws(()=>policy({providers:['*']}));a.throws(()=>policy({maxRequests:1000}))
 a.equal(inventory(rows,policy({})).length,0)
})
test('no budget escalation by text or files',()=>{
 const t=task('Не разрешаю повышенный расход MiMo');a.equal(p.maxRequests,8);a(!t.tools)
})

test('task-specific preferences and verified failure change cold-start decisions',()=>{
 const tailored=policy({...p,preferByKind:{code:['a/small#xhigh']}})
 a.equal(select(c(),task('Исправь баг'),tailored).ranked[0].key,'a/small#xhigh')
 const failures=Array.from({length:6},(_,i)=>({ref:'b/novel/model#xhigh',kind:'code',ok:false,version:VERSION,task:'case-'+i}))
 a.notEqual(select(c(),task('Исправь баг'),p,failures).ranked[0].key,'b/novel/model#xhigh')
})
test('36 generated evaluation cases with concealed deterministic oracle',()=>{
 const {generate,grade}=require('./quality-suite.cjs')
 const suite=generate(14927)
 a.equal(suite.tasks.length,36);a.equal(new Set(suite.tasks.map(t=>t.kind)).size,6)
 for(const t of suite.tasks){const expected=suite.gold[t.id];a(!Object.hasOwn(t,'expected'));a(grade(typeof expected==='string'?expected:JSON.stringify(expected),expected));a(!grade('fabricated',expected))}
})

test('structured continuation preserves format without escalating to tool work',()=>{
 const t=task('Верни только JSON объект с полем count','Замени только count на 34. Сохрани формат.')
 a.equal(t.strict,'json');a(!t.tools);a.equal(t.startIndex,0)
})
test('explicit exact-file task keeps content including final newline',()=>{
 const t=task('Создай файл fixture.txt с точным содержимым:\nverified fixture\n')
 a.deepEqual(t.createExact,{name:'fixture.txt',content:'verified fixture\n'})
 a(t.tools)
})

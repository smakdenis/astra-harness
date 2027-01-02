/*
 * Generated evaluation, not a result or a model leaderboard.
 * Separate public tasks from oracle files. No live calls unless --run is explicitly invoked
 * with a concrete task limit and --authorize-subscription-calls.
 */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process'),assert=require('node:assert/strict')
function generate(seed){
 let x=seed>>>0||1
 const rnd=n=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)%n}
 const tasks=[],gold={}
 function add(kind,turns,expected){const id=kind+'-'+(tasks.length+1);tasks.push({id,kind,turns});gold[id]=expected}
 for(let i=0;i<6;i++){
  const a=100+rnd(9000),b=2+rnd(61)
  add('math',[{text:'Посчитай '+a+' * '+b+'. Ответ только число.'}],String(a*b))
  const id='Q'+(1000+rnd(9000)),amount=1000+rnd(50000),days=1+rnd(30),status=rnd(2)?'согласовано':'отклонено'
  const document='Документ '+id+'. Сумма '+amount+' ₽. Срок '+days+' дней. Статус: '+status+'.'
  add('extract',[{text:document+' Извлеки строго JSON объект с полями id,amount,days,status. Числа как числа. Только JSON.'}],{id,amount,days,status})
  const list=Array.from({length:10},()=>rnd(60)-30)
  add('sort',[{text:'Отсортируй числа '+JSON.stringify(list)+' по возрастанию, сохрани повторы. Верни только JSON массив.'}],[...list].sort((a,b)=>a-b))
  const qty=10+rnd(80),limit=7+rnd(10),rows=Array.from({length:7},(_,j)=>({id:'V'+(j+1),price:50+rnd(150),shipping:rnd(300),days:1+rnd(20),hold:rnd(5)===0}))
  const changed=rows.map(o=>({...o}));changed[0].days=2;changed[1].hold=true
  add('procurement',[{text:'Закупка '+qty+' штук. Допуск: days <= '+limit+', hold=false. Сначала поправки: V1 days=2; V2 hold=true. Общая цена qty*price+shipping. Вход: '+JSON.stringify(rows)+'. Верни только JSON массив всех допущенных объектов {id,total} по возрастанию total, затем id.'}],changed.filter(r=>r.days<=limit&&!r.hold).map(r=>({id:r.id,total:qty*r.price+r.shipping})).sort((a,b)=>a.total-b.total||a.id.localeCompare(b.id)))
  const n=2+rnd(8),values=Array.from({length:n},()=>1+rnd(9))
  add('logic',[{text:'Вход: '+JSON.stringify(values)+'. Представь выполнение алгоритма: s=0; для i от 0 до длины-1, если i чётный, s += values[i]*2, иначе s -= values[i]. Верни только число s.'}],String(values.reduce((sum,v,j)=>sum+(j%2?-v:2*v),0)))
  const v=1+rnd(20),v2=30+rnd(20)
  add('followup',[{text:'Сохраняй формат только JSON объект {"name":"North","count":'+v+',"hold":false}. Ответь исходным состоянием.'},{text:'Замени только count на '+v2+'. Остальное не меняй. Сохрани формат.'}],{name:'North',count:v2,hold:false})
 }
 return {seed,tasks,gold}
}
function normalize(x){if(Array.isArray(x))return x.map(normalize);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,normalize(x[k])]));return x}
function grade(answer,expected){
 if(typeof answer!=='string')return false
 if(typeof expected==='string')return answer.trim()===expected
 try{return JSON.stringify(normalize(JSON.parse(answer)))===JSON.stringify(normalize(expected))}catch{return false}
}
const [mode,...args]=require.main===module?process.argv.slice(2):[]
function read(f){return JSON.parse(fs.readFileSync(f,'utf8'))}
if(mode==='--generate'){
 const [tasksFile,goldFile,seedArg]=args
 assert(tasksFile&&goldFile&&path.resolve(tasksFile)!==path.resolve(goldFile),'Supply two separate output files; keep gold OUTSIDE executor project.')
 const set=generate(seedArg?Number(seedArg):crypto.randomBytes(4).readUInt32LE())
 fs.writeFileSync(tasksFile,JSON.stringify({seed:set.seed,tasks:set.tasks},null,2),{flag:'wx'})
 fs.writeFileSync(goldFile,JSON.stringify({seed:set.seed,gold:set.gold},null,2),{flag:'wx'})
 console.log('Generated '+set.tasks.length+' tasks, no model calls. Keep gold separate; seed '+set.seed)
}else if(mode==='--run'){
 const [tasksFile,resultFile,project,agent,model,limitArg,authorization]=args
 const limit=Number(limitArg)
 assert(authorization==='--authorize-subscription-calls'&&Number.isInteger(limit)&&limit>0&&limit<=36,'Explicit subscription authorization and limit 1–36 required.')
 assert(project&&agent&&model&&model.includes('/'),'Use dedicated synthetic project, concrete agent and requested model.')
 assert(!fs.existsSync(resultFile),'Result file already exists; no model calls were made.')
 const {seed,tasks}=read(tasksFile),records=[]
 const bin=process.env.OPENCODE_BIN||'opencode'
 for(const t of tasks.slice(0,limit)){
  let session,answer='',cost=0,steps=0,failed=false,observed=[]
  const start=Date.now()
  for(const turn of t.turns){
   const r=spawnSync(bin,['run','--standalone','--agent',agent,'--model',model,'--format','json',...(session?['--session',session]:[]),turn.text],{cwd:path.resolve(project),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024})
   if(r.status!==0){failed=true;break}
   const events=r.stdout.split(/\r?\n/).flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}})
   session=events.find(e=>e.sessionID)?.sessionID
   if(events.some(e=>e.type==='error')||!session){failed=true;break}
   answer=events.filter(e=>e.type==='text').map(e=>e.part?.text??'').join('')
   for(const e of events.filter(e=>e.type==='step_finish')){steps++;cost+=e.part?.cost??0}
   // CLI JSON may expose only the virtual model. Do not invent actual physical refs.
   for(const e of events)if(e.model?.providerID&&e.model?.id)observed.push(e.model.providerID+'/'+e.model.id)
  }
  records.push({id:t.id,kind:t.kind,answer,failed,ms:Date.now()-start,rootSteps:steps,rootReportedCost:cost,requested:model,observed:[...new Set(observed)]})
  fs.writeFileSync(resultFile,JSON.stringify({seed,agent,model,records},null,2),{flag:records.length===1?'wx':'w'})
  console.log(t.id,failed?'error':'completed')
 }
}else if(mode==='--grade'){
 const [goldFile,...results]=args
 assert(results.length>=1)
 const {seed,gold}=read(goldFile)
 const arms=results.map(f=>{const r=read(f);assert.equal(r.seed,seed);const seen=new Set();for(const x of r.records){assert(!seen.has(x.id)&&Object.hasOwn(gold,x.id));seen.add(x.id)}
  return {...r,records:r.records.map(x=>({...x,pass:!x.failed&&grade(x.answer,gold[x.id])}))}})
 const pct=(rows,p)=>{const a=rows.map(r=>r.ms).sort((a,b)=>a-b);return a[Math.max(0,Math.ceil(a.length*p)-1)]??null}
 console.log(JSON.stringify({arms:arms.map(a=>({agent:a.agent,requested:a.model,n:a.records.length,passed:a.records.filter(x=>x.pass).length,failed:a.records.filter(x=>x.failed).length,p50:pct(a.records,.5),p95:pct(a.records,.95),rootCost:a.records.reduce((n,x)=>n+x.rootReportedCost,0),warning:'Root CLI cost excludes hidden/child usage; do not infer total spend.'})),pairs:arms.slice(1).map(a=>{const prior=new Map(arms[0].records.map(r=>[r.id,r]));const pairs=a.records.filter(r=>prior.has(r.id));return {against:arms[0].model,arm:a.model,n:pairs.length,wins:pairs.filter(r=>r.pass&&!prior.get(r.id).pass).length,losses:pairs.filter(r=>!r.pass&&prior.get(r.id).pass).length}})},null,2))
}else if(require.main===module){
 console.log('Modes: --generate TASKS_FILE GOLD_FILE [seed] | --run TASKS_FILE RESULT_FILE PROJECT AGENT MODEL LIMIT --authorize-subscription-calls | --grade GOLD_FILE RESULT_FILE...')
}
module.exports={generate,grade}

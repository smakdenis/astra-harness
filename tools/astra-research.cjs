'use strict'
// Default: local fixtures only. A real trial needs a private pre-registration,
// an explicit call allowance and a separate invocation, never an install hook.
const fs=require('node:fs'),path=require('node:path')
const {parseArgs,isDeepStrictEqual}=require('node:util')
const {randomInt,randomUUID,createHash}=require('node:crypto')
const {benchmark}=require('../tests/paired-bench.cjs')
const {experiment}=require('../package/project/.opencode/plugins/astra-auto/research.ts')
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'})
const ensure=(ok,message)=>{if(!ok)throw Error(message)}
const briefs=[
  'Предложи две концепции входа в жилой дом у воды. Сохрани свет, избегай морских клише. До 120 слов.',
  'Придумай лобби с ощущением тихой гостиной. Сохрани стойку у двери и свободный путь к лифту. До 100 слов.',
  'Придумай пять разных названий велоклуба для ночных поездок. К каждому добавь одну короткую строку.',
  'Создай концепцию первого экрана сайта с девятью планировками. Опиши навигацию на телефоне. До 100 слов.'
]
const creative={
  generate:()=>briefs.map((text,i)=>({id:'c'+i,kind:'creative',turns:[text],requireReview:true})),
  // Eligibility for the ballot only. This check is never used as a quality score.
  grade:(_,answer)=>typeof answer==='string'&&!!answer.trim()
}
const defaults={fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.1-terra#medium',reviewer:'openai/gpt-6.1-sol#high'}
function options(mode,seed,refs){
  ensure(['quality','creative'].includes(mode),'Invalid trial type')
  for(const name of mode==='quality'?['fixed','secondFixed','reviewer']:['fixed','reviewer'])
    ensure(/^openai\/gpt-\d+(?:\.\d+)?(?:-(?:sol|terra|astra|luna))?#(?:none|low|medium|high|xhigh|max)$/.test(refs[name]),'Standard OAuth route with explicit effort required')
  const common={seed,chatgptOnly:true,equalReview:true,maxRequests:2,fixed:refs.fixed,reviewer:refs.reviewer}
  if(mode==='creative')return [{...common,limit:4,ceiling:16,suite:creative}]
  return [{challenge:true,ceiling:36},{operations:true,ceiling:24}].map(s=>({...common,...s,secondFixed:refs.secondFixed,limit:6}))
}
function fingerprint(){
  const plugin='../package/project/.opencode/plugins/astra-auto/'
  const files=['astra-research.cjs','../tests/paired-bench.cjs','../tests/input-meter.cjs',
    '../tests/review-challenge.cjs','../tests/operations.cjs',...['index','parallel','xlsx','catalog','research','creative','core','deterministic'].map(f=>plugin+f+'.ts')]
  return hash(files.map(f=>fs.readFileSync(path.resolve(__dirname,f),'utf8')))
}
async function plan(mode,seed,refs=defaults){
  const jobs=options(mode,seed,refs)
  const plans=await Promise.all(jobs.map(o=>benchmark(o)))
  const ceiling=plans.reduce((n,x)=>n+x.requestCeiling,0)
  ensure(ceiling===(mode==='creative'?16:60),'Unexpected experiment budget')
  return {mode,seed,refs,ceiling,plans,code:fingerprint(),suite:experiment().suite}
}
function ballot(answers){
  const key={},cards=[]
  for(const [i,prompt] of briefs.entries()){
    const pair=answers['c'+i],id=randomUUID(),side=randomInt(2)?'A':'B'
    const clean=text=>{
      ensure(typeof text==='string','Missing answer')
      const body=text.replace(/\n\nAstra Auto · (?:проверено|принято|выполнено|предварительно)[^\n]*\s*$/u,'').trim()
      ensure(body&&!/(?:\bgpt[- ]?\d|astra auto|openai\/|\b(?:astra|terra|sol|luna)\s+(?:high|low|max|xhigh|medium)\b)/iu.test(body),'Answer is not blind')
      return body
    }
    const a=clean(pair?.auto),b=clean(pair?.fixed)
    cards.push({id,prompt,A:side==='A'?a:b,B:side==='B'?a:b})
    key[id]=side
  }
  return {cards,key}
}
function tally(cards,key,votes){
  ensure(cards.length===briefs.length&&Object.keys(key).length===cards.length&&votes.length===cards.length,'Incomplete ballot')
  const seen=new Set()
  let wins=0,losses=0,ties=0,bothBad=0
  for(const {id,pick} of votes){
    ensure(cards.some(c=>c.id===id)&&!seen.has(id)&&['A','B'].includes(key[id])&&['A','B','tie','neither'].includes(pick),'Invalid vote')
    seen.add(id)
    if(pick==='neither')bothBad++
    else if(pick==='tie')ties++
    else if(key[id]===pick)wins++
    else losses++
  }
  return {wins,losses,ties,bothBad,scope:'sample-only',noObservedLoss:!losses&&!bothBad}
}
function outcome(reports){
  if(reports.length!==2||reports.some((r,i)=>!r.complete||r.suite!==['review-challenge','operations'][i]||
    r.pairs.length!==6||r.target20?.met==null||!r.chatgptOnly||!r.equalReview))return null
  return reports.every(r=>r.target20.met&&r.pairs.every(pair=>pair.auto.pass))
}
async function run(dir,authorized,meterRoot){
  ensure(authorized===true&&meterRoot,'Live runs need explicit authorization and a meter root')
  const spec=read(path.join(dir,'plan.json'))
  const {mode,seed,refs}=spec
  ensure(isDeepStrictEqual(spec,await plan(mode,seed,refs))&&experiment().verified,'Pinned trial changed or local checks failed')
  const jobs=options(mode,seed,refs)
  for(const job of jobs)await benchmark({...job,meterRoot}) // validate meter before starting
  const work=path.join(dir,'run')
  fs.mkdirSync(work,{mode:0o700}) // do not retry an interrupted run
  const answers={},reports=[]
  for(const [i,job] of jobs.entries()){
    const report=await benchmark({...job,run:true,authorize:true,meterRoot,out:path.join(work,'usage-'+i+'.json'),
      onSyntheticAnswer:mode==='creative'?(id,arm,answer)=>{(answers[id]??={})[arm]=answer}:undefined})
    ensure(report.complete&&report.suiteHash===spec.plans[i].suiteHash,'Incomplete or changed suite')
    reports.push(report)
  }
  const requests=reports.reduce((n,x)=>n+x.totalGenerationRequests,0)
  ensure(requests<=spec.ceiling,'Budget exceeded')
  const result={mode,requests,scope:'sample-only',quota:null,credits:null,tokenTarget20:outcome(reports)}
  if(mode==='creative'){
    ensure(reports[0].pairs.every(p=>[p.auto,p.fixed].every(a=>a.pass&&a.reviewObserved&&
      a.turns.every(t=>t.attempts.every(x=>!x.wireEffort.unverified)))),'Missing acceptance, reviewer or effort. No creative score.')
    const {cards,key}=ballot(answers)
    save(path.join(work,'key.json'),{key,digest:hash(cards)})
    save(path.join(work,'cards.json'),cards)
    save(path.join(work,'votes.json'),cards.map(({id})=>({id,pick:''})))
    result.humanReview='pending'
  }
  save(path.join(work,'result.json'),result)
  return result
}
async function cli(){
  const {values:v}=parseArgs({options:{
    prepare:{type:'string'},run:{type:'string'},score:{type:'string'},creative:{type:'boolean'},
    'authorize-subscription-calls':{type:'boolean'},'meter-root':{type:'string'},
    fixed:{type:'string'},'second-fixed':{type:'string'},reviewer:{type:'string'}
  }})
  if(!Object.keys(v).length)return experiment()
  ensure([v.prepare,v.run,v.score].filter(Boolean).length===1,'Choose exactly one mode')
  if(v.prepare){
    ensure(!v['authorize-subscription-calls']&&!v['meter-root'],'Preparation is local only')
    const refs={fixed:v.fixed??defaults.fixed,secondFixed:v['second-fixed']??defaults.secondFixed,reviewer:v.reviewer??defaults.reviewer}
    const spec=await plan(v.creative?'creative':'quality',randomInt(2**32),refs)
    const dir=path.resolve(v.prepare)
    fs.mkdirSync(dir,{mode:0o700})
    save(path.join(dir,'plan.json'),spec)
    return {requests:0,dir,...spec}
  }
  ensure(!v.creative&&!v.fixed&&!v['second-fixed']&&!v.reviewer,'Use locked plan')
  if(v.run)return run(path.resolve(v.run),v['authorize-subscription-calls'],v['meter-root'])
  const work=path.resolve(v.score,'run')
  const cards=read(path.join(work,'cards.json')),sealed=read(path.join(work,'key.json'))
  ensure(hash(cards)===sealed.digest,'Ballot changed')
  const result=tally(cards,sealed.key,read(path.join(work,'votes.json')))
  save(path.join(work,'verdict.json'),result)
  return result
}
module.exports={plan,ballot,tally,outcome,run}
if(require.main===module)cli().then(result=>{
  console.log(JSON.stringify(result,null,2))
  if(result.verified===false)process.exitCode=1
}).catch(e=>{console.error(e.message);process.exitCode=1})

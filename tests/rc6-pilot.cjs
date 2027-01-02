'use strict'
// Two distinct workloads. Never pool them, re-run a partial pilot, or infer
// subscription credits from the provider's raw token counts.
const fs=require('node:fs'),path=require('node:path')
const {parseArgs}=require('node:util')
const {benchmark}=require('./paired-bench.cjs')
const refs={fixed:'openai/gpt-6.3-astra#high',secondFixed:'openai/gpt-6.1-terra#medium',reviewer:'openai/gpt-6.1-sol#high'}
const jobs=[
  {challenge:true,ceiling:36,file:'rc6.json'},
  {operations:true,ceiling:24,file:'operations.json'}
]
function initialInputs(report){
  const first={}
  // First worker only: prior messages, reviewer envelopes and retries can't
  // masquerade as the service overhead of a single direct user message.
  for(const key of ['fixed','secondFixed','auto']){
    first[key]=report.pairs.map(pair=>{
      const attempt=pair[key].turns[0].attempts.find(a=>a.role==='worker'&&a.requests)
      if(!attempt)return {id:pair.id,model:null}
      return {id:pair.id,model:attempt.actual,...(attempt.requests===1?attempt.inputMeter:{})}
    })
  }
  return first
}
function decision(reports){
  if(reports.length!==2||reports[0].suite!=='review-challenge'||reports[1].suite!=='operations'||
    reports.some(r=>!r.complete||r.limit!==6||r.offset!==0||r.seed!==5179||!r.chatgptOnly||
      !r.equalReview||r.target20?.met==null||!r.meter))return null
  return reports.every(r=>r.target20.met&&r.summary.auto.passed===6)
}
async function pilot({run=false,authorize=false,meterRoot,outDir}={}){
  const options=jobs.map(({file,...job})=>({...refs,...job,meterRoot,seed:5179,limit:6,maxRequests:2,
    equalReview:true,chatgptOnly:true}))
  const plans=await Promise.all(options.map(opt=>benchmark(opt)))
  if(plans.some((p,i)=>p.requestCeiling!==jobs[i].ceiling||p.turns!==[8,6][i]||p.requiredReviewTasks!==[2,0][i]))
    throw Error('RC.6 plan has changed')
  const plan={plans,requestCeiling:plans.reduce((n,p)=>n+p.requestCeiling,0)}
  if(!run)return {dryRun:true,...plan}
  if(run!==true||authorize!==true||!meterRoot||!outDir||!path.isAbsolute(outDir))
    throw Error('Need explicit --authorize-subscription-calls, --meter-root and a new absolute --out-dir')
  fs.mkdirSync(outDir,{mode:0o700}) // exclusive: never overwrite or automatically resume
  const startedAt=new Date().toISOString()
  const reports=[]
  for(const [i,opt] of options.entries()){
    const report=await benchmark({...opt,run,authorize,out:path.join(outDir,jobs[i].file),
      progress:(n,total)=>console.error(plans[i].suite+' '+n+'/'+total)})
    if(!report.complete||report.suiteHash!==plans[i].suiteHash)throw Error('Pilot interrupted or changed')
    report.initialInputs=initialInputs(report)
    reports.push(report)
  }
  const result={startedAt,finishedAt:new Date().toISOString(),requestCeiling:plan.requestCeiling,
    totalGenerationRequests:reports.reduce((n,r)=>n+r.totalGenerationRequests,0),
    target20BothSuites:decision(reports),billing:{credits:null,subscriptionQuota:null},reports}
  fs.writeFileSync(path.join(outDir,'pilot-rc6-full.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
  return result
}
async function cli(){
  const {values:v}=parseArgs({options:{run:{type:'boolean'},'dry-run':{type:'boolean'},
    'authorize-subscription-calls':{type:'boolean'},'meter-root':{type:'string'},'out-dir':{type:'string'}}})
  if(v.run&&v['dry-run'])throw Error('Conflicting modes')
  const p=await pilot({run:v.run,authorize:v['authorize-subscription-calls'],meterRoot:v['meter-root'],outDir:v['out-dir']})
  console.log(JSON.stringify(p.dryRun?p:{target20BothSuites:p.target20BothSuites,totalGenerationRequests:p.totalGenerationRequests,
    suites:p.reports.map(r=>({name:r.suite,passed:r.summary.auto.passed,target20:r.target20,
      vsFixed:r.summary.savingPctPerPass,vsSecond:r.vsSecondFixed.savingPctPerPass}))},null,2))
}
module.exports={pilot,decision,initialInputs}
if(require.main===module)cli().catch(e=>{console.error(e.message);process.exitCode=1})

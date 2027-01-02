// Astra Harness 1.5.0 • c1ae9cd53edc48af1e416d6a3004cdf46b0c225a
// Node 24. Run from an unchanged repository root, or pass that root as the first argument.
// Offline characterization, not an OpenCode server or a live evaluation.
// Reads seven pinned files. No provider, installation, filesystem writes or dynamic dependencies.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import assert from 'node:assert/strict'
const dir=resolve(process.argv[2]||'.')
const base='package/project/.opencode/'
function pinned(file,sha){
  const source=readFileSync(resolve(dir,file),'utf8').replaceAll('\r\n','\n')
  assert.equal(createHash('sha256').update(source).digest('hex'),sha,
    'Expected unmodified v1.5.0 file (normalized LF): '+file)
  return source
}
const lead=pinned(base+'plugins/lead-context/index.ts','0c26f59c712b39a714f529eef96c8761ad12e66dc6362a97df4ef39dd68b4e11')
const memory=pinned(base+'plugins/team-memory/index.ts','f078f6e31ace7810b9d392558dc2959f3c22b0986fa7ab5dbf7f0d07238f8f13')
const vision=pinned(base+'plugins/astra-images/index.ts','69663af07a6af75d7c80b9e9394684dc84daf07c09d3a882439ac25ed439ea85')
const quota=pinned(base+'plugins/team-quota/policy.ts','4819de84ba190fa9ba1bf2e392ad3976883ca87c6ef47998b3a671950d75afe7')
const benchmark=pinned(base+'helpers/benchmark.cjs','3f9b5d2bb6dced24794089151a3c1d85e3651148a489a8ce13a6e9d00352ae59')
const merge=pinned('package/merge-team-config.js','9914f6d3c53d6d770b4f238480917067bd8e60b1d10d3c8b4f95851b4cd49d97')
const template=pinned('package/project/opencode.jsonc','a84f29a71665762fb43359e5a383938305414791090431dd93e6e47d9b3ec024')
const deny=()=>{throw Error('External call disabled')}
function build(source,out,env={}){
  const scope={Plugin:{define:p=>p},createHash,readFile:deny,fetch:deny,initial:[],...env}
  const code=source.replace(/^import .*$/gm,'').replace('export default Plugin.define','const plugin=Plugin.define').replace(/^export /gm,'')
  return Function(...Object.keys(scope),stripTypeScriptTypes(code)+'\nreturn {'+out+'}')( ...Object.values(scope) )
}
const results=[]
function record(id,seen,expected){
  assert.deepEqual(seen,expected,'Unexpected baseline for '+id)
  results.push({id,observed:seen})
}
const L=build(lead,'plugin')
const M=build(memory,'plugin,topic,guidance')
const V=build(vision,'plugin')
const Q=build(quota,'higherMimoBudget,explicitlyRequested,denyDelegation,emptyUsage')
const hooks={};let history=[]
const session={hook:(k,f)=>{hooks[k]=f},context:async()=>history}
let lookups=0
await L.plugin.setup({session,model:{list:async()=>{lookups++;return []}}})
const ref={providerID:'openai',id:'gpt-6.3-astra',variant:'high'}
const u=text=>({type:'user',text,files:[]})
async function run(text,model=ref,past=[]){
  history=[...past,u(text)]
  const ev={model:{...model},kind:'primary',agent:'team-lead',sessionID:'root',
    messages:[],system:[],tools:{read:{},shell:{},edit:{},subagent:{},question:{}}}
  await hooks['experimental.model.resolve'](ev)
  await hooks.context(ev)
  return {model:ev.model.id,tools:Object.keys(ev.tools)}
}
const simple=await run('Переведи: hello')
record('R01-no-catalog',{lookups,model:simple.model},{lookups:0,model:'gpt-6-luna-fast'})
record('R02-file-edit-routed-to-text',await run('Сократи: заголовок в README.md и сохрани изменения'),{model:'gpt-6-luna-fast',tools:[]})
record('R03-continuation-loses-delegation',(await run('продолжай',ref,[u('Проведи независимое ревью и исправь баг в Python')])).tools.includes('subagent'),false)
record('R04-full-log-undoes-solo',(await run('Самостоятельно: разбери полный лог сборки')).tools.includes('subagent'),true)
record('R05-sol-solo',(await run('Самостоятельно: исправь код',{...ref,id:'gpt-6.2-sol',variant:'xhigh'})).tools.includes('subagent'),true)
record('R06-five-followups',M.topic(['Исправь баг в Python','ок','да','дальше','ещё','продолжай'].map(u)),'прочее')
const old=Array.from({length:3},()=>({domain:'код',role:'team-dev',model:'old-provider/old',ok:true,tokens:100,ms:1000}))
record('R07-unbound-model',M.guidance(old,'код',false).includes('team-dev (71/100'),true)
const events={},saved=[]
const root=[{...u('Исправь баг в Python'),id:'u',time:{created:10}},
 {type:'assistant',agent:'team-lead',content:[{type:'tool',name:'subagent',state:{status:'completed',input:{agent:'team-dev'},metadata:{sessionID:'child'}}},
 {type:'text',text:'Приняты: team-dev\nОтклонены: —'}]}]
const child=[u('Исправь ошибку'),{type:'assistant',agent:'team-dev',model:{providerID:'fixture',id:'dev'},
  content:[{type:'text',text:'Я не выполнил задачу.'}],time:{completed:1200},tokens:{input:80,output:24,reasoning:0,cache:{read:0,write:0}}}]
await M.plugin.setup({location:{directory:'fixture'},tool:{hook:()=>{}},
  storage:{set:async(k,v)=>saved.push(...v)},session:{hook:(k,f)=>{events[k]=f},
  context:async({sessionID})=>sessionID==='root'?root:child,
  get:async()=>({agent:'team-dev',parentID:'root',time:{created:50}})}})
await events['experimental.idle']({sessionID:'root',background:[]})
record('R08-false-success',saved.map(s=>s.ok),[true])
const no='Не разрешаю повышенный расход MiMo.'
const low={id:'xiaomi-token-plan-sgp',status:'reported',percent:5}
record('R09-negation-ru',[Q.higherMimoBudget(no),Q.explicitlyRequested(no,'team-dev-pro'),!Q.denyDelegation('team-dev-pro',low,no,0,Q.emptyUsage())],[true,true,true])
record('R10-negation-en',Q.explicitlyRequested('Do not use team-dev-pro','team-dev-pro'),true)
const answers=['№4712, срок 14 мая 2026 г., статус согласовано. 184 000 — неверная сумма, правильная 900 000.',
  'На складе в Москве 2,4 млн долларов украдено, пострадавших нет.']
const stub=async()=>Response.json({choices:[{message:{content:answers.shift()??'irrelevant'},finish_reason:'stop'}]})
const {benchmark:bench}=Function('module','fetch','require',benchmark+'\nreturn module.exports')({exports:{}},stub,deny)
const {scores}=await bench({baseURL:'http://127.0.0.1:8081/v1',model:'fixture'})
record('R11-incorrect-amount',scores.extract,1)
record('R12-fictional-event',scores.summary,1)
let onPrompt
const attempts=[]
await V.plugin.setup({location:{directory:'fixture'},storage:{get:()=>undefined},session:{
  hook:(k,f)=>{if(k==='prompt')onPrompt=f},
  get:async()=>({agent:'team-lead',model:{providerID:'fixture-local',id:'vision'}}),
  create:async({model})=>{attempts.push(model.providerID);throw Error('fixture unavailable')}
}})
const prompt={text:'Прочитай надпись. Только локально, без облака.',files:[{uri:'data:image/png;base64,AAA'}]}
await onPrompt({sessionID:'root',prompt})
record('R13-vision-failure',{attempts,files:prompt.files.length},{attempts:['openai','openai'],files:0})
const {migrateTeamConfig,parseConfig}=Function('module','require',merge+'\nreturn module.exports')({exports:{}},deny)
const current={agents:{'team-lead':{model:'custom/lead'},'team-dev':{model:'custom/dev'}}}
const next=parseConfig(migrateTeamConfig(JSON.stringify(current),template).text).value
record('R14-upgrade-overwrite',next.agents['team-dev'].model,'xiaomi-token-plan-sgp/mimo-v2.6-flash')
console.log(JSON.stringify({version:'1.5.0',mode:'offline fixtures',reproduced:results.length,results},null,2))
console.log('Zero exit means these baseline behaviors reproduced. It does NOT certify correctness or v2.')

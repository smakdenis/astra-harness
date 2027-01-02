'use strict'
// Inspect a trusted installed project. A plugin RPC observes the catalog
// without creating a chat or asking any model to interpret a diagnostic.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {spawnSync}=require('node:child_process')
const {check,compareRuntime}=require('./check-astra-install.cjs')
const desktop='/Applications/OpenCode.app/Contents/Resources/opencode-cli'
const hints={
  'runtime:cli-path':'Укажите абсолютный путь к CLI того же OpenCode в OPENCODE_BIN.',
  'runtime:cli-unavailable':'Проверьте путь к CLI OpenCode и доступность сервера.',
  'runtime:rpc-unavailable':'Сервер не загрузил проверку Astra. Проверьте проект и профиль, после завершения активных задач выполните штатную перезагрузку OpenCode.',
  'runtime:timeout':'Сервер не ответил вовремя. Проверьте его состояние и повторите диагностику.',
  'runtime:unconfirmed':'Не удалось сверить ответ Astra. Проверьте версию CLI и подключение к серверу.',
  'runtime:version-mismatch':'Загруженная версия отличается от проверенной копии. Выполните штатную перезагрузку после завершения активных задач.',
  'runtime:project-mismatch':'На сервере открыт другой проект. Сверьте папку чата и путь к проекту.',
  'runtime:profile-mismatch':'Сервер использует другой профиль OpenCode. Сверьте XDG_CONFIG_HOME и CLI Desktop.',
  'runtime:policy-mismatch':'Отчёт сервера расходится с локальной политикой. Сверьте профиль и каталог настроек.',
  'runtime:routes-blocked':'Доступных маршрутов нет. Сверьте текущие подключения, включённые модели и политику проекта.'
}
async function doctor(project,config,run=spawnSync,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  const result=check(project,config)
  result.scope='server'
  if(result.issues.length){
    result.hint='Проверка файлов или политики не пройдена. Устраните указанные причины и повторите проверку.'
    return result
  }
  const failed=issue=>{
    if(issue)result.issues.push(issue)
    result.hint=result.access.hint||hints[result.issues.at(-1)]
    return result
  }
  const cli=process.env.OPENCODE_BIN||(process.platform==='darwin'&&fs.existsSync(desktop)?desktop:'opencode')
  if(process.env.OPENCODE_BIN&&!path.isAbsolute(cli))return failed('runtime:cli-path')
  const cwd=fs.realpathSync.native(project)
  const endpoint='/api/rpc/astra-health/check?location%5Bdirectory%5D='+encodeURIComponent(cwd)
  const args=['api','POST',endpoint,'--data','{"input":{}}']
  // A cold OpenCode location can acknowledge HTTP before the project
  // plugins are registered. Stay on one service and retry only this read.
  const deadline=Date.now()+45000
  const request=argv=>run(cli,argv,{cwd,encoding:'utf8',timeout:Math.max(1,deadline-Date.now()),maxBuffer:512*1024,windowsHide:true,
    stdio:['ignore','pipe','pipe']})
  let payload,emptySnapshots=0
  for(let i=0;i<8;i++){
    if(Date.now()>=deadline)return failed('runtime:timeout')
    const r=request(args)
    if(r.error)return failed(r.error.code==='ETIMEDOUT'?'runtime:timeout':'runtime:cli-unavailable')
    try{payload=JSON.parse(r.stdout)}catch{return failed('runtime:unconfirmed')}
    if(payload?.type==='rpc.unavailable'){
      if(i===7)return failed('runtime:rpc-unavailable')
      if(i===0)request(['api','GET','/api/model/default?location%5Bdirectory%5D='+encodeURIComponent(cwd)])
      await pause(Math.min(3000,500*(i+1)))
      continue
    }
    if(r.status!==0||typeof payload?.output?.report!=='string')return failed('runtime:unconfirmed')
    // RPC registration may finish before the model catalog. An entirely
    // empty snapshot at startup cannot establish that all routes are off.
    let snapshot
    try{snapshot=JSON.parse(payload.output.report)}catch{return failed('runtime:unconfirmed')}
    if(snapshot?.code==='NO_MODELS'&&snapshot.enabled===0&&snapshot.excluded&&
      !Object.keys(snapshot.excluded).length&&emptySnapshots++<2&&i<7){
      await pause(1500)
      continue
    }
    break
  }
  const raw=payload.output.report
  compareRuntime(result,cwd,config,raw)
  if(result.runtime){
    const report=JSON.parse(raw)
    if(['NO_MODELS','NO_COMPATIBLE_MODEL','POLICY_INVALID','POLICY_CLOSED','CATALOG_UNAVAILABLE'].includes(report.code))
      result.runtime.code=report.code
    const reasons=['provider-disabled','model-disabled','deprecated','policy-disabled','cooldown','outside-token-pass',
      'needs-auth','integration-mismatch','plan-not-allowed','not-connected','plan-unavailable','plan-cooldown',
      'plan-reserve','plan-disconnected','plan-unconfirmed','policy','nonstandard-oauth','unsupported']
    result.runtime.excluded=Object.fromEntries(reasons.filter(k=>Number.isSafeInteger(report.excluded?.[k])&&report.excluded[k]>0)
      .map(k=>[k,report.excluded[k]]))
    // Never echo provider names, host errors, paths, credentials or transcripts.
    for(const key of ['enabled','models','variants','issues','maxRequests','requests'])
      if(Number.isSafeInteger(report[key])&&report[key]>=0)result.runtime[key]=report[key]
  }
  return result.issues.length?failed():result
}
module.exports={doctor}
async function main(){
  const args=process.argv.slice(2)
  const [project=path.join(os.homedir(),'AI-Team-Lab'),config=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode')]=args
  try{
    if(args.length>2||project.startsWith('--')||config.startsWith('--'))throw Error()
    const result=await doctor(path.resolve(project),path.resolve(config))
    console.log(JSON.stringify(result))
    if(result.issues.length)process.exitCode=1
  }catch{
    console.log(JSON.stringify({issues:['doctor:check-failed'],hint:'Проверьте пути. Формат вызова — node tools/astra-doctor.cjs PROJECT CONFIG.'}))
    process.exitCode=1
  }
}
if(require.main===module)void main()

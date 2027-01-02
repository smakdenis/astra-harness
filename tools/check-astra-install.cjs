'use strict'
// Offline. Only bundled code is executed. Do not load plugins from the target.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {parseConfig}=require('../package/merge-team-config.js')
const globalPlugin=require('../package/global-plugin.cjs')
const root=path.resolve(__dirname,'..')
const source=path.join(root,'package/project/.opencode/plugins/astra-auto')
const read=file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
function check(project,config){
  const issues=[]
  const result={version:read(path.join(root,'VERSION')).trim(),issues}
  // The quota guard and the Token Pass transport hook are runtime dependencies.
  // Never import any module from the installation under inspection.
  const bundle=path.dirname(source)
  const plugins=['astra-auto','team-quota','vercel-token-pass']
  const files=plugins.flatMap(plugin=>fs.readdirSync(path.join(bundle,plugin))
    .filter(name=>/\.(?:ts|py)$/.test(name)).map(name=>({plugin,name})))
  result.checkedFiles=0
  for(const [scope,base,folder] of [['project',project,'.opencode/plugins'],['global',config,'plugins']]){
    for(const {plugin,name} of files){
      const text=read(path.join(bundle,plugin,name))
      const expected=scope==='global'?globalPlugin(plugin,text,name):text
      const label=plugin==='astra-auto'?name:plugin+'/'+name
      try{
        const file=path.join(base,folder,plugin,name)
        const dirs=[...folder.split('/'),plugin]
        for(let i=1;i<=dirs.length;i++)
          if(!fs.lstatSync(path.join(base,...dirs.slice(0,i))).isDirectory())throw Error('not a directory')
        if(!fs.lstatSync(file).isFile())throw Error('not a regular file')
        if(expected!==read(file))issues.push(scope+':outdated:'+label)
        else result.checkedFiles++
      }catch{issues.push(scope+':missing-or-unreadable:'+label)}
    }
    const configs=['opencode.json','opencode.jsonc'].map(n=>path.join(base,n)).filter(n=>fs.existsSync(n))
    if(configs.length!==1){issues.push(scope+':'+(configs.length?'multiple-configs':'missing-config'));continue}
    try{
      const data=parseConfig(read(configs[0])).value
      const auto=data.agents?.['astra-auto'],worker=data.agents?.['astra-worker']
      if(!auto||auto.disable||auto.hidden||auto.mode!=='primary'||auto.model!=='astra-auto/auto')issues.push(scope+':check-astra-auto-agent')
      const rules=Array.isArray(worker?.permissions)?worker.permissions:[]
      const deny=rules.findLastIndex(r=>r?.action==='subagent'&&r.resource==='*'&&r.effect==='deny')
      if(!worker||worker.disable||worker.hidden!==true||worker.mode!=='primary'||deny<0||
        rules.slice(deny+1).some(r=>['subagent','*'].includes(r?.action)&&r.effect!=='deny'))issues.push(scope+':check-astra-worker')
      const provider=data.providers?.['astra-auto']
      const model=provider?.models?.auto
      if(!model||provider.disable||provider.disabled||provider.enabled===false||model.disable||model.disabled||model.enabled===false||
        model.capabilities?.tools!==false||auto?.steps!==1)issues.push(scope+':check-controller-model')
      if(provider?.package!=='@opencode/ai/providers/openai-compatible'||
        provider?.settings?.baseURL!=='http://127.0.0.1:1/v1'||provider?.settings?.apiKey!=='local-placeholder'||
        model?.settings?.baseURL!==undefined)issues.push(scope+':check-controller-transport')
      if(scope==='project')result.autoDefault=data.default_agent==='astra-auto'&&data.model==='astra-auto/auto'
    }catch{issues.push(scope+':unreadable-config')}
  }
  const policyFile=path.join(config,'astra-auto-policy.json')
  result.access={status:'requires-catalog'}
  if(fs.existsSync(policyFile)){
    result.access={status:'unconfirmed'}
    let policy
    try{policy=require('../package/project/.opencode/plugins/astra-auto/core.ts').policy}
    catch{issues.push('runtime:use-node-24')}
    if(policy)try{
      const parsed=policy(JSON.parse(read(policyFile)),fs.realpathSync.native(project))
      result.localSiteMaxOutput=parsed.localSiteMaxOutput??parsed.maxOutput
      result.creativeMaxOutput=parsed.creativeMaxOutput??parsed.maxOutput
      result.storyDirection=parsed.creativeMaxOutput!==undefined&&parsed.maxRequests>=3
      // Absence of a policy permits discovery. A policy file containing just
      // a budget does not. Never enable new connections as part of a check.
      const routeSource=parsed.discover||parsed.connected||parsed.providers.length||parsed.localProviders.length||
        parsed.plans?.length||parsed.allowModels?.some(key=>!parsed.disabledModels?.includes(key))
      result.access=routeSource?{status:'requires-catalog'}:{
        status:'blocked-by-policy',code:'POLICY_CLOSED',
        hint:'В astra-auto-policy.json для проекта закрыты все модели. Проверьте discover и разрешённые подключения. Локальные расчёты могут по-прежнему работать.'
      }
    }catch{issues.push('global:invalid-policy-or-missing-project')}
  }else result.localSiteMaxOutput='default'
  return result
}
// Compare a fresh, independently supplied JSON reply from the intended
// Desktop/remote session. This never invokes a CLI, infers liveness from
// files, sends a model request, or prints any supplied paths or identifiers.
function compareRuntime(result,project,config,raw){
  let issue='unconfirmed'
  try{
    const report=JSON.parse(raw)
    if(report?.mode==='route-health'&&report.requests===0&&typeof report.version==='string'){
      if(report.version!==result.version)issue='version-mismatch'
      else if([report.projectShape,report.profileShape].every(v=>typeof v==='string'&&/^[0-9a-f]{24}$/.test(v))&&
        ['planned','limited','blocked'].includes(report.status)){
        // Match fs.promises.realpath in the controller, including Windows short paths.
        const shape=dir=>require('node:crypto').createHash('sha256').update(fs.realpathSync.native(dir)).digest('hex').slice(0,24)
        if(shape(project)!==report.projectShape)issue='project-mismatch'
        else if(shape(config)!==report.profileShape)issue='profile-mismatch'
        else{
          result.runtime={status:report.status}
          issue=report.status==='blocked'?'routes-blocked':result.access.status==='blocked-by-policy'?'policy-mismatch':null
        }
      }
    }
  }catch{}
  if(issue)result.issues.push('runtime:'+issue)
}
module.exports={check,compareRuntime}
if(require.main===module){
  const [project=path.join(os.homedir(),'AI-Team-Lab'),config=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode')]=process.argv.slice(2).filter(v=>v!=='--runtime')
  const result=check(path.resolve(project),path.resolve(config))
  if(process.argv.slice(2).includes('--runtime'))compareRuntime(result,project,config,fs.readFileSync(0,'utf8'))
  console.log(JSON.stringify(result))
  if(result.issues.length)process.exitCode=1
}

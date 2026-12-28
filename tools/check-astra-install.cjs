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
  const files=fs.readdirSync(source).filter(name=>/\.(?:ts|py)$/.test(name))
  for(const [scope,base,folder] of [['project',project,'.opencode/plugins/astra-auto'],['global',config,'plugins/astra-auto']]){
    for(const name of files){
      const text=read(path.join(source,name))
      const expected=scope==='global'?globalPlugin('astra-auto',text,name):text
      try{
        if(expected!==read(path.join(base,folder,name)))issues.push(scope+':outdated:'+name)
      }catch{issues.push(scope+':missing-or-unreadable:'+name)}
    }
    const configs=['opencode.json','opencode.jsonc'].map(n=>path.join(base,n)).filter(n=>fs.existsSync(n))
    if(configs.length!==1){issues.push(scope+':'+(configs.length?'multiple-configs':'missing-config'));continue}
    try{
      const data=parseConfig(read(configs[0])).value
      const auto=data.agents?.['astra-auto'],worker=data.agents?.['astra-worker']
      if(!auto||auto.disable||auto.hidden||auto.mode!=='primary'||auto.model!=='astra-auto/auto')issues.push(scope+':check-astra-auto-agent')
      if(!worker||worker.disable)issues.push(scope+':check-astra-worker')
      const provider=data.providers?.['astra-auto']
      if(!provider?.models?.auto||provider.disable)issues.push(scope+':check-controller-model')
      if(scope==='project')result.autoDefault=data.default_agent==='astra-auto'&&data.model==='astra-auto/auto'
    }catch{issues.push(scope+':unreadable-config')}
  }
  const policyFile=path.join(config,'astra-auto-policy.json')
  if(fs.existsSync(policyFile)){
    let policy
    try{policy=require('../package/project/.opencode/plugins/astra-auto/core.ts').policy}
    catch{issues.push('runtime:use-node-24')}
    if(policy)try{
      const parsed=policy(JSON.parse(read(policyFile)),fs.realpathSync(project))
      result.localSiteMaxOutput=parsed.localSiteMaxOutput??parsed.maxOutput
    }catch{issues.push('global:invalid-policy-or-missing-project')}
  }else result.localSiteMaxOutput='default'
  return result
}
module.exports={check}
if(require.main===module){
  const [project=path.join(os.homedir(),'AI-Team-Lab'),config=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode')]=process.argv.slice(2)
  const result=check(path.resolve(project),path.resolve(config))
  console.log(JSON.stringify(result))
  if(result.issues.length)process.exitCode=1
}

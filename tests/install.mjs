import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {parseConfig}=require('../package/merge-team-config.js')
const root=path.resolve(import.meta.dirname,'..')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'astra-install-test-'))
const project=path.join(temp,'Team With Spaces'),global=path.join(temp,'Global Config')
function run(target=project,ok=true,enableAuto=false){
  const windows=process.platform==='win32'&&!process.env.ASTRA_TEST_BASH
  const bashPath=p=>process.platform==='win32'?p.replaceAll('\\','/').replace(/^([A-Za-z]):/,(_,drive)=>'/'+drive.toLowerCase()):p
  const args=windows
    ? ['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'install.ps1'),'-ProjectDirectory',target,'-ConfigDirectory',global]
    : [bashPath(path.join(root,'install.sh')),'--project',bashPath(target),'--config-dir',bashPath(global)]
  const env={...process.env}
  delete env.ASTRA_ENABLE_AUTO
  delete env.OPENCODE_BIN // never contact the user’s OpenCode server for an isolated install
  if(enableAuto)env.ASTRA_ENABLE_AUTO='1'
  const key=Object.keys(env).find(k=>k.toLowerCase()==='path')||'PATH'
  env[key]=path.dirname(process.execPath)+path.delimiter+(env[key]||'')
  // Node does not perform PowerShell 7's PSModulePath cleanup for a 5.1 child.
  if(process.platform==='win32')for(const k of Object.keys(env))if(k.toLowerCase()==='psmodulepath')delete env[k]
  const engine=windows?'powershell.exe':(process.env.ASTRA_TEST_BASH||'bash')
  const p=spawnSync(engine,args,{encoding:'utf8',timeout:60000,env})
  if(p.error)throw p.error
  assert.equal(p.status===0,ok,(p.stdout||'')+(p.stderr||''))
  return p.stdout
}
try{
  const migratedPlugins=['project-notes.ts','creative.ts','research.ts','code-only.ts','reconcile.ts','map-cases.ts','bounded-review.ts','quality.ts','skills.ts','program.ts','latent.py','review-depth.ts','layout.ts','viewport.ts','pro-review.ts','js-cases.ts','parallel.ts','catalog.ts','selftest.ts','arena.ts','arena-plan.ts']
  const fresh=run()
  assert.match(fresh,/TEAM_PROJECT=/)
  assert.ok(fresh.includes('Astral Harness '+fs.readFileSync(path.join(root,'VERSION'),'utf8').trim()+' installed'))
  assert.match(fresh,/astra-auto\/auto/)
  const {check}=require('../tools/check-astra-install.cjs')
  assert.deepEqual(check(project,global).issues,[])
  const policyFile=path.join(global,'astra-auto-policy.json')
  assert(!fs.existsSync(policyFile))
  fs.writeFileSync(policyFile,'\uFEFF{"localSiteMaxOutput":12288,"creativeMaxOutput":8192}')
  const originalPolicy=fs.readFileSync(policyFile)
  assert.equal(check(project,global).localSiteMaxOutput,12288)
  assert.equal(check(project,global).creativeMaxOutput,8192)
  assert.equal(check(project,global).storyDirection,true)
  assert.deepEqual(fs.readFileSync(policyFile),originalPolicy)
  fs.writeFileSync(policyFile,'{"localSiteMaxOutput":"invalid"}')
  assert.deepEqual(check(project,global).issues,['global:invalid-policy-or-missing-project'])
  fs.unlinkSync(policyFile)
  const controller=path.join(project,'.opencode/plugins/astra-auto/core.ts')
  const good=fs.readFileSync(controller)
  fs.appendFileSync(controller,'// stale')
  assert.deepEqual(check(project,global).issues,['project:outdated:core.ts'])
  fs.writeFileSync(controller,good)
  const globalConfig=parseConfig(fs.readFileSync(path.join(global,'opencode.json'),'utf8')).value
  assert.equal(globalConfig.providers['astra-auto'].models.auto.name,'Astral Harness 2.5 RC.2')
  assert.equal(globalConfig.default_agent,undefined)
  assert.equal(globalConfig.model,undefined)
  assert.equal(globalConfig.compaction.background,false)
  const quota=fs.readFileSync(path.join(global,'plugins','team-quota','index.ts'),'utf8')
  assert.match(quota,/Rpc\.define\(\{\s*id:"team-quota"/)
  assert.match(quota,/Plugin\.define\(\{\s*id:"global-team-quota"/)
  assert.equal(Object.keys(globalConfig.agents).length,19)
  assert.ok(fs.existsSync(path.join(global,'plugins','team-focus','index.ts')))
  assert.ok(fs.existsSync(path.join(global,'skills','i-have-adhd','SKILL.md')))
  const configFile=path.join(project,'opencode.jsonc')
  const original=fs.readFileSync(configFile,'utf8')
  const config=parseConfig(original).value
  assert.equal(Object.keys(config.agents).length,19)
  assert.equal(config.default_agent,'astra-auto')
  assert.equal(config.model,'astra-auto/auto')
  assert.equal(config.agents['team-lead'].model,'openai/gpt-6.3-astra#high')
  config.providers['astra-auto'].name='Astra Auto (local controller)'
  config.providers['astra-auto'].models.auto.name='Astra Auto 2.1 RC.24 Pro'
  config.default_agent='team-lead'
  config.model=config.agents['team-lead'].model
  fs.writeFileSync(configFile,JSON.stringify(config,null,2))
  run()
  for(const d of [path.join(project,'.opencode'),global]){
    for(const file of migratedPlugins){
      const mod=path.join(d,'plugins','astra-auto',file)
      assert.equal(fs.readFileSync(mod,'utf8'),fs.readFileSync(path.join(root,'package/project/.opencode/plugins/astra-auto/'+file),'utf8'))
      fs.unlinkSync(mod) // simulate an upgrade from an older version
    }
  }
  const previous=parseConfig(fs.readFileSync(configFile,'utf8')).value
  assert.equal(previous.providers['astra-auto'].name,'Astral Harness (local controller)')
  assert.equal(previous.providers['astra-auto'].models.auto.name,'Astral Harness 2.5 RC.2')
  assert.equal(previous.default_agent,'team-lead')
  assert.equal(previous.model,config.model)
  const optIn=run(project,true,true)
  assert.match(optIn,/"switchedToAuto":true/)
  for(const d of [path.join(project,'.opencode'),global])for(const file of migratedPlugins)assert(fs.existsSync(path.join(d,'plugins','astra-auto',file)))
  const upgraded=parseConfig(fs.readFileSync(configFile,'utf8')).value
  assert.equal(upgraded.default_agent,'astra-auto')
  assert.equal(upgraded.model,'astra-auto/auto')
  config.agents['personal-role']={model:'local/custom'}
  config.agents['team-lead'].model='openai/previous-leader'
  delete config.agents['astra-auto'];delete config.agents['astra-worker'];delete config.providers['astra-auto']
  config.personal={keep:'local-example-setting'}
  const customized=JSON.stringify(config,null,2)
  fs.writeFileSync(configFile,customized)
  const note=path.join(project,'personal.txt')
  const memory=path.join(project,'.opencode','local-memory.txt')
  fs.writeFileSync(note,'keep personal file')
  fs.writeFileSync(memory,'keep local experience')
  const history=path.join(project,'.opencode','plugins','team-memory','history.ts')
  fs.appendFileSync(history,'\n// preserve local observations\n')
  fs.writeFileSync(path.join(global,'auth.json'),'local-placeholder')
  const globalFile=path.join(global,'opencode.json')
  const globalCustom=JSON.parse(fs.readFileSync(globalFile,'utf8'))
  globalCustom.default_agent='my-custom-role'
  globalCustom.model='custom/model'
  globalCustom.agents['team-dev'].model='local/my-code-model'
  fs.writeFileSync(globalFile,'// preserve global comment\n'+JSON.stringify(globalCustom,null,2))

  const output=run(project,true,true)
  assert.match(output,/"switchedToAuto":false/)
  let backup=output.match(/BACKUP=(.+)/)?.[1]?.trim()
  if(backup&&process.platform==='win32'&&process.env.ASTRA_TEST_BASH)backup=backup.replace(/^\/([a-z])\//,(_,drive)=>drive.toUpperCase()+':/')
  assert.ok(backup,'Replacement should create a backup')
  assert.equal(fs.readFileSync(path.join(backup,'project','opencode.jsonc'),'utf8'),customized)
  const updated=parseConfig(fs.readFileSync(configFile,'utf8')).value
  assert.equal(updated.default_agent,'team-lead')
  assert.equal(updated.model,config.model)
  assert.equal(updated.agents['personal-role'].model,'local/custom')
  assert.equal(updated.personal.keep,'local-example-setting')
  assert.equal(updated.agents['team-lead'].model,'openai/previous-leader')
  assert.ok(updated.providers['astra-auto'])
  assert.equal(fs.readFileSync(note,'utf8'),'keep personal file')
  assert.equal(fs.readFileSync(memory,'utf8'),'keep local experience')
  assert.match(fs.readFileSync(history,'utf8'),/preserve local observations/)
  assert.equal(fs.readFileSync(path.join(global,'auth.json'),'utf8'),'local-placeholder')
  assert.match(fs.readFileSync(globalFile,'utf8'),/preserve global comment/)
  const afterGlobal=parseConfig(fs.readFileSync(globalFile,'utf8')).value
  assert.equal(afterGlobal.default_agent,'my-custom-role')
  assert.equal(afterGlobal.model,'custom/model')
  assert.equal(afterGlobal.agents['team-dev'].model,'local/my-code-model')

  const before=fs.readFileSync(configFile,'utf8')
  run()
  assert.equal(fs.readFileSync(configFile,'utf8'),before)
  const unrelated=path.join(temp,'Other Project')
  fs.mkdirSync(unrelated)
  fs.writeFileSync(path.join(unrelated,'keep.txt'),'keep')
  run(unrelated,false)
  assert.deepEqual(fs.readdirSync(unrelated),['keep.txt'])
  fs.writeFileSync(path.join(unrelated,'opencode.json'),'{"agents":{"other":{}}}')
  run(unrelated,false)
  assert.equal(fs.readFileSync(path.join(unrelated,'opencode.json'),'utf8'),'{"agents":{"other":{}}}')
  const {roots,install,rollback}=require('../package/install-transaction.cjs')
  const locations=roots(project,global)
  assert.throws(()=>roots(project,project),/separate directories/)
  assert.throws(()=>roots(project,path.join(project,'.opencode')),/separate directories/)
  // RC.21 changed the project before discovering it could not save the global backup.
  const blocked=roots(path.join(temp,'Existing project'),path.join(temp,'Blocked profile'))
  fs.mkdirSync(blocked.project)
  fs.mkdirSync(blocked.global)
  fs.writeFileSync(path.join(blocked.global,'team-backups'),'occupied')
  const existing='{"agents":{"team-lead":{"model":"local/custom"}}}\n'
  fs.writeFileSync(path.join(blocked.project,'opencode.json'),existing)
  assert.throws(()=>install(blocked),/Invalid managed path/)
  assert.deepEqual(fs.readdirSync(blocked.project),['opencode.json'])
  assert.equal(fs.readFileSync(path.join(blocked.project,'opencode.json'),'utf8'),existing)
  const duplicate=path.join(project,'opencode.json')
  fs.writeFileSync(duplicate,'{}')
  run(project,false)
  assert.equal(fs.readFileSync(configFile,'utf8'),before)
  fs.unlinkSync(duplicate)
  const projectCore=path.join(locations.project,'.opencode/plugins/astra-auto/core.ts')
  const globalCore=path.join(locations.global,'plugins/astra-auto/core.ts')
  const missing=path.join(locations.project,'.opencode/plugins/astra-auto/selftest.ts')
  const obsolete=path.join(locations.project,'.opencode/plugins/zidos-compat/index.ts')
  fs.mkdirSync(path.dirname(obsolete),{recursive:true})
  fs.writeFileSync(obsolete,'legacy')
  fs.unlinkSync(missing)
  fs.writeFileSync(projectCore,'old project')
  fs.writeFileSync(globalCore,'old global')
  const rename=fs.renameSync
  let fault=false
  try{
    // Simulate a disk failure after updating the project, before committing the profile.
    fs.renameSync=(from,to)=>{
      if(to===globalCore){
        assert.deepEqual(fs.readFileSync(projectCore),good)
        fault=true
        throw Error('fixture write failure')
      }
      return rename(from,to)
    }
    assert.throws(()=>install(locations),/fixture write failure/)
  }finally{fs.renameSync=rename}
  assert(fault)
  const verifyRestored=()=>{
    assert.equal(fs.readFileSync(projectCore,'utf8'),'old project')
    assert.equal(fs.readFileSync(globalCore,'utf8'),'old global')
    assert(!fs.existsSync(missing))
    assert.equal(fs.readFileSync(obsolete,'utf8'),'legacy')
    assert.equal(fs.readFileSync(configFile,'utf8'),before)
    assert.equal(fs.readFileSync(note,'utf8'),'keep personal file')
    assert.equal(fs.readFileSync(memory,'utf8'),'keep local experience')
  }
  verifyRestored()
  const txn=install(locations)
  assert.deepEqual(fs.readFileSync(projectCore),good)
  assert.ok(fs.existsSync(missing))
  assert(!fs.existsSync(obsolete))
  const globalNew=fs.readFileSync(globalCore)
  fs.writeFileSync(globalCore,'later user edits')
  assert.throws(()=>rollback(locations,txn),/later edits/)
  assert.deepEqual(fs.readFileSync(projectCore),good)
  assert.equal(fs.readFileSync(globalCore,'utf8'),'later user edits')
  fs.writeFileSync(globalCore,globalNew)
  const saved=path.join(txn,'project/.opencode/plugins/astra-auto/core.ts')
  fs.writeFileSync(saved,'damaged')
  assert.throws(()=>rollback(locations,txn),/Backup verification/)
  assert.deepEqual(fs.readFileSync(globalCore),globalNew)
  fs.writeFileSync(saved,'old project')
  rollback(locations,txn)
  verifyRestored()
  rollback(locations,txn)
  verifyRestored()
  const freshRoots=roots(path.join(temp,'New $& Project'),path.join(temp,'New Global'))
  const journal=install(freshRoots)
  assert(fs.readFileSync(path.join(freshRoots.global,'plugins/team-dots/init.js'),'utf8').includes(JSON.stringify(freshRoots.project)))
  const revert=spawnSync(process.execPath,[path.join(root,'package/install-transaction.cjs'),'--rollback',freshRoots.project,freshRoots.global,journal],{env:{...process.env,OPENCODE_BIN:''},encoding:'utf8'})
  assert.equal(revert.status,0,revert.stderr)
  assert.deepEqual(fs.readdirSync(freshRoots.project),[])
  assert.deepEqual(fs.readdirSync(freshRoots.global),['team-backups'])
  console.log('PASS install, migration, rollback after failed global write, stale or damaged rollback refusal, repeated recovery')
}finally{
  // temp is a directory returned by mkdtemp in the OS temporary directory.
  assert.equal(fs.realpathSync(path.dirname(temp)),fs.realpathSync(os.tmpdir()))
  fs.rmSync(temp,{recursive:true,force:true})
}

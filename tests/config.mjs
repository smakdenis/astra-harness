import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
const require = createRequire(import.meta.url)
const {migrateTeamConfig,parseConfig} = require('../package/merge-team-config.js')
const latest = fs.readFileSync(new URL('../package/config-latest.jsonc',import.meta.url),'utf8')
const config = parseConfig(latest).value
assert.equal(Object.keys(config.agents).length,19)
const previousModel='openai/gpt-6.3-astra#high'
assert.equal(config.default_agent,'astra-auto')
assert.equal(config.model,'astra-auto/auto')
assert.equal(config.providers['astra-auto'].models.auto.name,'Astra Auto 2.1 RC.25 Pro')
for(const globalMode of [false,true]){
  const rc24=latest.replaceAll('Astra Auto 2.1 RC.25 Pro','Astra Auto 2.1 RC.24 Pro')
  const refreshed=parseConfig(migrateTeamConfig(rc24,latest,globalMode).text).value
  assert.equal(refreshed.providers['astra-auto'].models.auto.name,'Astra Auto 2.1 RC.25 Pro')
  const previous=latest.replaceAll('Astra Auto 2.1 RC.25 Pro','Astra Auto 2.1 RC')
  const current=parseConfig(migrateTeamConfig(previous,latest,globalMode).text).value
  assert.equal(current.providers['astra-auto'].models.auto.name,'Astra Auto 2.1 RC.25 Pro')
  const old=latest.replaceAll('Astra Auto 2.1 RC.25 Pro','Astra Auto 2.0 RC')
  const upgraded=parseConfig(migrateTeamConfig(old,latest,globalMode).text).value
  assert.equal(upgraded.providers['astra-auto'].models.auto.name,'Astra Auto 2.1 RC.25 Pro')
  assert.match(upgraded.agents['astra-auto'].description,/2\.1 RC/)
  const custom=old.replaceAll('Astra Auto 2.0 RC','Personal label')
  const personal=parseConfig(migrateTeamConfig(custom,latest,globalMode).text).value
  assert.equal(personal.providers['astra-auto'].models.auto.name,'Personal label')
  assert.match(personal.agents['astra-auto'].description,/Personal label/)
}
assert.equal(config.agents['team-lead'].hidden,true)
assert.equal(config.agents['astra-worker'].hidden,true)
assert.ok(!config.agents['astra-auto'].hidden)
assert.equal(config.agents['astra-auto'].model,config.model)
assert.equal(config.agents['team-lead'].model,previousModel)
assert.equal(latest,fs.readFileSync(new URL('../package/project/opencode.jsonc',import.meta.url),'utf8'))
const stock={default_agent:'team-lead',model:previousModel,agents:{'team-lead':{model:previousModel}}}
const presetText=JSON.stringify(stock).replace('"default_agent"', '/*keep*/"default_agent"')
const preserved=migrateTeamConfig(presetText,latest)
assert.equal(preserved.summary.switchedToAuto,false)
assert.ok(!parseConfig(preserved.text).value.agents['team-lead'].hidden)
assert.equal(parseConfig(preserved.text).value.default_agent,'team-lead')
assert.equal(parseConfig(preserved.text).value.model,previousModel)
const upgrade=migrateTeamConfig(presetText,latest,false,true)
assert.equal(upgrade.summary.switchedToAuto,true)
assert.ok(upgrade.text.includes('/*keep*/'))
const upgraded=parseConfig(upgrade.text).value
assert.equal(upgraded.default_agent,'astra-auto')
assert.equal(upgraded.agents['team-lead'].hidden,true)
assert.equal(upgraded.model,'astra-auto/auto')
assert.equal(upgraded.agents['team-lead'].model,previousModel)
assert.equal(migrateTeamConfig(upgrade.text,latest,false,true).text,upgrade.text)
for(const [input,globalMode] of [
  [{...stock,model:'other/manual'},false],
  [{...stock,default_agent:'my-agent'},false],
  [{...stock,agents:{'team-lead':{model:'other/lead'}}},false],
  [{...stock,agents:{'team-lead':{}}},false],
  [{...stock,agents:{...stock.agents,'astra-auto':{model:'custom/auto'}}},false],
  [{...stock,agents:{...stock.agents,'astra-auto':{disable:true}}},false],
  [{agents:stock.agents,default_agent:stock.default_agent},false],
  [{agents:stock.agents,model:stock.model},false],
  [{agents:stock.agents},false],
  [stock,true],
  [{},true],
  [{model:'other/global'},true],
  [{default_agent:'my-agent'},true]
]){
  const merged=migrateTeamConfig(JSON.stringify(input),latest,globalMode,true)
  assert.equal(merged.summary.switchedToAuto,false)
  const out=parseConfig(merged.text).value
  assert.equal(out.default_agent,input.default_agent)
  assert.equal(out.model,input.model)
  if(!globalMode)assert.equal(out.agents['team-lead'].model,input.agents['team-lead'].model)
  assert.equal(migrateTeamConfig(merged.text,latest,globalMode,true).text,merged.text)
}
const current = '// keep my comment\n'+JSON.stringify({agents:{'team-lead':{model:'old/model'},'my-role':{model:'local/custom'}},custom:{keep:true},providers:{custom:{options:{local:'local-setting'}}}})
const migrated=migrateTeamConfig(current,latest)
assert.ok(migrated.text.includes('// keep my comment'))
const result=parseConfig(migrated.text).value
assert.deepEqual(result.compaction,config.compaction)
const custom=migrateTeamConfig('{"agents":{"team-lead":{}},"compaction":{"auto":false}}',latest)
assert.deepEqual({...parseConfig(custom.text).value.compaction},{auto:false})
assert.equal(result.agents['my-role'].model,'local/custom')
assert.equal(result.custom.keep,true)
assert.equal(result.providers.custom.options.local,'local-setting')
assert.equal(result.agents['team-lead'].model,'old/model')
assert.equal(migrateTeamConfig(migrated.text,latest).text,migrated.text)
assert.equal(migrateTeamConfig('{"agents":{"other":{}}}',latest),null)
assert.throws(()=>parseConfig('{invalid'))
console.log('PASS config merge, roles, custom settings and idempotence')

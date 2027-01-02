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
const displayName='Astral Harness 2.5 RC.2'
assert.equal(config.providers['astra-auto'].models.auto.name,displayName)
assert.equal(config.providers['astra-auto'].name,'Astral Harness (local controller)')
assert.ok(config.agents['astra-auto'].description.startsWith(displayName))
for(const globalMode of [false,true]){
  for(const name of ['Astra Auto 2.0 RC','Astra Auto 2.1 RC','Astra Auto 2.1 RC.24 Pro','Astra Auto 2.1 RC.25 Pro','Astral Harness 2.1 RC.25','Astral Harness 2.1 RC.26','Astral Harness 2.1 RC.27','Astral Harness 2.1 RC.28','Astral Harness 2.1 RC.29 Pro','Astral Harness 2.3 RC.1','Astral Harness 2.3 RC.2','Astral Harness 2.4 RC.1','Astral Harness 2.4 RC.2','Astral Harness 2.4 RC.3','Astral Harness 2.5 RC.1']){
    const old=JSON.parse(latest)
    old.providers['astra-auto'].name='Astra Auto (local controller)'
    old.providers['astra-auto'].models.auto.name=name
    old.agents['astra-auto'].description=name+' — выбор подключённой модели и контролируемая проверка'
    old.agents['astra-auto'].system='Astra Auto: ввод сохранён, выполнение и проверка осуществляются контроллером.'
    old.agents['astra-worker'].description='Внутренний исполнитель Astra Auto; не выбирать вручную'
    const source='// keep settings\n'+JSON.stringify(old)
    const result=migrateTeamConfig(source,latest,globalMode).text
    const upgraded=parseConfig(result).value
    assert.deepEqual(upgraded.providers['astra-auto'],config.providers['astra-auto'])
    for(const key of ['description','system','model'])assert.equal(upgraded.agents['astra-auto'][key],config.agents['astra-auto'][key])
    assert.equal(upgraded.agents['astra-worker'].description,config.agents['astra-worker'].description)
    assert.ok(result.includes('// keep settings'))
    assert.equal(migrateTeamConfig(result,latest,globalMode).text,result)
    // User labels can start with an exact stock name and still be custom.
    for(const entry of [old.agents['astra-auto'],old.agents['astra-worker'],old.providers['astra-auto'],old.providers['astra-auto'].models.auto])
      for(const field of ['name','description','system'])
        if(entry[field])entry[field]+=' (custom)'
    const personal=parseConfig(migrateTeamConfig(JSON.stringify(old),latest,globalMode).text).value
    assert.deepEqual(personal.providers['astra-auto'],parseConfig(JSON.stringify(old)).value.providers['astra-auto'])
    for(const key of ['description','system'])assert.equal(personal.agents['astra-auto'][key],old.agents['astra-auto'][key])
    assert.equal(personal.agents['astra-worker'].description,old.agents['astra-worker'].description)
  }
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

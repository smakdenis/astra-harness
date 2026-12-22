import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
const require = createRequire(import.meta.url)
const {migrateTeamConfig,parseConfig} = require('../package/merge-team-config.js')
const latest = fs.readFileSync(new URL('../package/config-latest.jsonc',import.meta.url),'utf8')
const config = parseConfig(latest).value
assert.equal(Object.keys(config.agents).length,17)
assert.equal(config.default_agent,'team-lead')
assert.equal(config.agents['team-lead'].model,config.model)
assert.equal(latest,fs.readFileSync(new URL('../package/project/opencode.jsonc',import.meta.url),'utf8'))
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
assert.equal(result.agents['team-lead'].model,config.model)
assert.equal(migrateTeamConfig(migrated.text,latest).text,migrated.text)
assert.equal(migrateTeamConfig('{"agents":{"other":{}}}',latest),null)
assert.throws(()=>parseConfig('{invalid'))
console.log('PASS config merge, roles, custom settings and idempotence')

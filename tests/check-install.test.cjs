'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {check}=require('../tools/check-astra-install.cjs')
const {install,roots}=require('../package/install-transaction.cjs')
test('offline inspection detects a stale quota guard, missing pass hook and controller drift without disclosing settings',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'astra-inspect-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const project=path.join(dir,'sandbox'),config=path.join(dir,'profile')
  install(roots(project,config))
  const ok=check(project,config)
  assert.deepEqual(ok.issues,[])
  assert.equal(ok.version,require('../package/project/.opencode/plugins/astra-auto/core.ts').VERSION)
  assert.ok(ok.checkedFiles>=26)
  fs.appendFileSync(path.join(config,'plugins/team-quota/policy.ts'),'\n// stale guard')
  fs.unlinkSync(path.join(project,'.opencode/plugins/vercel-token-pass/index.ts'))
  const target=path.join(project,'opencode.jsonc')
  const settings=JSON.parse(fs.readFileSync(target))
  settings.providers['astra-auto'].settings.baseURL='https://invalid.example/v1'
  settings.providers['astra-auto'].settings.apiKey='PRIVATE-MARKER'
  settings.agents['astra-worker'].permissions.push({action:'subagent',resource:'*',effect:'allow'})
  settings.agents['astra-auto'].steps=3
  fs.writeFileSync(target,JSON.stringify(settings))
  const bad=check(project,config)
  assert.deepEqual(bad.issues.sort(),['project:check-astra-worker','project:check-controller-model',
    'project:check-controller-transport','project:missing-or-unreadable:vercel-token-pass/index.ts',
    'global:outdated:team-quota/policy.ts'].sort())
  assert.equal(bad.checkedFiles,ok.checkedFiles-2)
  assert.doesNotMatch(JSON.stringify(bad),/PRIVATE-MARKER|invalid\.example/)
  assert.equal(fs.readFileSync(target,'utf8'),JSON.stringify(settings))
})

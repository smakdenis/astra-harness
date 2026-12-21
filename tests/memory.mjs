import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {SharedHistory,batchForReview,batchForSeed,mergeExperience} from '../package/project/.opencode/plugins/team-memory/shared-history.ts'

const temp=await fs.mkdtemp(path.join(os.tmpdir(),'astra-experience-test-'))
const storeA=new SharedHistory(temp),storeB=new SharedHistory(temp)
const good={domain:'код',role:'team-dev',model:'vercel/zai/glm-5.3',ok:true,tokens:800,uncached:600,ms:1234}
const older={...good,ok:false,tokens:1500}
const key='reviews/v1/project-one/8200000000000/session-a/user-one'
const moved='reviews/v1/project-two/8200000000000/session-a/user-one'
const a=batchForReview(key,[{...good,privateText:'Do not persist this.'}])
const b=batchForReview(moved,[good])
const c=batchForReview('reviews/v1/project-two/8300000000000/session-b/user-two',[older])
const seed=batchForSeed([good])
assert.ok(a&&b&&c&&seed)
assert.equal(a.id,b.id,'A moved session must be counted only once')
assert.deepEqual(a.rows,[good],'Only numeric observations and model identifiers may remain')
assert.equal(batchForReview('reviews/v1/untrusted/8200000000000/a/b',[{...good,model:'text from a chat'}]),undefined)
try{
  await Promise.all([storeA.publish(a),storeB.publish(b),storeA.publish(c),storeA.publish(seed)])
  const shared=await storeB.read()
  assert.equal(shared.length,3,'Concurrent publishers must deduplicate identical review keys')
  assert.equal(shared[0].id,a.id,'Most recent reviewed turns come first')
  assert.deepEqual(mergeExperience([a],shared,seed),[good,older,good])
  const all=await fs.readdir(temp)
  assert.equal(all.length,3)
  for(const name of all)assert.ok(!(await fs.readFile(path.join(temp,name),'utf8')).includes('privateText'))
  await fs.writeFile(path.join(temp,'8100000000000-'+ 'a'.repeat(64)+'.json'),'bad json')
  assert.equal((await new SharedHistory(temp).read()).length,3,'Invalid records must be ignored')
  console.log('PASS cross-project numerical experience, migration deduplication, concurrent publishing and privacy')
}finally{
  assert.equal(path.dirname(await fs.realpath(temp)),await fs.realpath(os.tmpdir()))
  await fs.rm(temp,{recursive:true,force:true})
}

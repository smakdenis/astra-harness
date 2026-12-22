const test=require('node:test'),assert=require('node:assert/strict')
const {filter,lookup}=require('../package/project/.opencode/helpers/code-context.cjs')
test('only approved matching source lines survive graph output',async()=>{
  const files=new Map([['src/a.ts','function foo(){\n return 1\n}']])
  const raw='**`src/a.ts`**\n1\tfunction foo(){\n2\t return 1\n3\t}\n**`other.ts`**\n1\tfunction bar(){'
  assert.match(filter(raw,['foo'],files),/return 1/)
  assert.doesNotMatch(filter(raw,['foo'],files),/bar/)
  assert.throws(()=>filter(raw,['bar'],files))
  assert.throws(()=>filter(raw.replace('foo','bad'),['foo'],files))
  await assert.rejects(lookup('../something'))
  await assert.rejects(lookup('--help'))
})

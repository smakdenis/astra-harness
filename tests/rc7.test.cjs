const test=require('node:test'),assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {diagnose}=require('../tools/astra-diagnose.cjs')
const {policy,resources,promptFile,analyse}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
test('adaptive resources respect the explicit ceiling and reserve the last call for independent review',()=>{
  const text=analyse([{text:'Hello'}]),hard=analyse([{text:'Исправь баг в файле. Полный анализ и несколько шагов.'}])
  assert.deepEqual(resources(text,policy({maxRequests:24})),{requests:8,worker:8,timeoutMs:120000})
  assert.deepEqual(resources(hard,policy({maxRequests:24})),{requests:24,worker:23,timeoutMs:600000})
  assert.deepEqual(resources(hard,policy({maxRequests:3,maxChildSeconds:1})),{requests:3,worker:2,timeoutMs:1000})
  assert.throws(()=>policy({maxRequests:25}))
  assert.throws(()=>policy({maxChildSeconds:601}))
})
test('attachments survive a missing prompt hook and unsupported shapes fail closed',()=>{
  const f=promptFile({data:'YWJj',mime:'text/plain',source:{type:'inline'},name:'note.txt'})
  assert.equal(f.uri,'data:text/plain;base64,YWJj')
  assert.equal(promptFile({mime:'text/plain',data:'YWJj',source:{type:'uri',uri:'file:///old.txt'}}).uri,f.uri)
  assert.equal(promptFile({uri:'media:test'}).uri,'media:test')
  assert.equal(promptFile({mime:'text/plain'}).uri,'')
  assert.deepEqual(analyse([{text:'Анализ текста',files:[f]}]).modalities,['text'])
})
test('archived children resolve when parent messages, exact failure text and trace children are absent',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec(`CREATE TABLE kv(key,value,time_created,time_updated);
    CREATE TABLE session_v2(id,model,metadata,agent,time_created,time_archived,idle_outcome,title);
    CREATE TABLE session_message(session_id,id,type,seq,data);
    CREATE TABLE session_part(session_id,type,data,time_created,ordinal);`)
    const insert=db.prepare('INSERT INTO kv VALUES(?,?,?,?)')
    const parent='ses_parent',key='plugin:fixture:astra-auto/v2/%2Flab/turn/'+parent+'/'
    const v={version:'2.0.0-rc.6',selection:{budget:1},requests:1,state:'unverified',trace:[{result:'failed'}]}
    insert.run(key+'msg_task',JSON.stringify(v),1000,1800)
    insert.run(key+'msg_next',JSON.stringify({...v,state:'cancelled'}),2000,122032)
    const child=db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?)'),message=db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?)')
    for(const [id,time] of [['ses_one',1050],['ses_two',2100]]){
      child.run(id,'{"providerID":"fixture","id":"one","variant":"high"}',JSON.stringify({astraAuto:true,astraAutoParent:parent}),'astra-worker',time,time+100,'failed','Astra Auto · execution')
      message.run(id,'a','assistant',1,JSON.stringify({finish:'tool-calls'}))
    }
    message.run('ses_one','b','assistant',2,JSON.stringify({finish:'error',error:{status:403,message:'Astra Auto: denied route, cancellation, or request budget'}}))
    message.run('ses_two','b2','assistant',2,JSON.stringify({finish:'error',error:{type:'aborted'}}))
    const result=diagnose(db)
    assert.deepEqual(result.failures.map(x=>[x.code,x.parentMessagePresent,x.steps.length]),[['ASTRA_BUDGET',false,1],['INTERRUPTED_AT_RC6_DEADLINE',false,1]])
    assert.equal(diagnose(db,'/unrelated').matched,false)
  }finally{db.close()}
})

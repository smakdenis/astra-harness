'use strict'
// Real OpenCode catalog, gateway adapter and quota RPC. Use a disposable config,
// a simulated balance and a loopback-only gateway. Never use host credentials.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http')
const {spawn}=require('node:child_process'),assert=require('node:assert/strict')
const {once}=require('node:events')
const bin=process.env.OPENCODE_BIN
assert(bin&&path.isAbsolute(bin))
const source=path.resolve(__dirname,'../package/project')
const {passModels}=require(path.join(source,'.opencode/plugins/astra-auto/catalog.ts'))
const root=fs.mkdtempSync(path.join(os.tmpdir(),'rc10-host-'))
const dir=path.join(root,'config/opencode'),project=path.join(root,'example')
const env={HOME:root,USERPROFILE:root,XDG_CONFIG_HOME:path.join(root,'config'),XDG_CACHE_HOME:path.join(root,'cache'),
  XDG_STATE_HOME:path.join(root,'state'),XDG_DATA_HOME:path.join(root,'data'),PATH:process.env.PATH,
  OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',
  OPENCODE_MODELS_URL:'http://127.0.0.1:1',AI_GATEWAY_API_KEY:'synthetic-fixture'}
const calls=[]
const server=http.createServer(async(req,res)=>{
  let data=''
  for await(const chunk of req)data+=chunk
  const body=JSON.parse(data)
  calls.push({path:req.url,model:body.model,only:body.providerOptions?.gateway?.only,tools:body.tools?.length??0})
  const review=data.includes('Независимая проверка.')
  const content=review?'{"verdict":"pass","defects":[]}':'дом'
  if(req.url==='/v1/messages'){
    const events=[
      {type:'message_start',message:{id:'fixture',type:'message',role:'assistant',content:[],model:body.model,stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}},
      {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text:content}},
      {type:'content_block_stop',index:0},
      {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}},
      {type:'message_stop'}
    ]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''))
    return
  }
  const prefix={id:'fixture',object:'chat.completion.chunk',created:123,model:body.model}
  const rows=[{...prefix,choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
    {...prefix,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}}]
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.end(rows.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
})
async function run(message){
  const child=spawn(bin,['run','--standalone','--format','json','--agent','astra-auto','--model','astra-auto/auto',message],{env,cwd:project,stdio:['ignore','pipe','pipe']})
  let out='',err=''
  child.stdout.on('data',x=>out+=x)
  child.stderr.on('data',x=>err+=x)
  const timer=setTimeout(()=>child.kill('SIGKILL'),45000).unref()
  try{
    const [exit]=await once(child,'close')
    assert.equal(exit,0,err.slice(-500)+out.slice(-500))
    return out.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).filter(e=>e.type==='text').map(e=>e.part.text).join('')
  }finally{clearTimeout(timer)}
}
async function main(){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  fs.mkdirSync(dir,{recursive:true})
  const plugins=path.join(project,'.opencode/plugins')
  for(const name of ['astra-auto','vercel-token-pass','team-quota'])fs.cpSync(path.join(source,'.opencode/plugins',name),path.join(plugins,name),{recursive:true})
  const file=path.join(plugins,'team-quota/index.ts'),s=fs.readFileSync(file,'utf8')
  assert(s.includes('async function getJSON(')&&s.includes('type Cache='))
  fs.writeFileSync(file,s.slice(0,s.indexOf('async function getJSON('))+
    'async function getJSON(){return {code:200,body:{token_pass:{remaining:"18",window:{limit:"4",used:process.env.TEST_USED}}}}}\n'+s.slice(s.indexOf('type Cache=')))
  const guard=path.join(plugins,'astra-auto/catalog.ts')
  fs.writeFileSync(guard,fs.readFileSync(guard,'utf8').replace('https://ai-gateway.vercel.sh',url))
  const shipped=JSON.parse(fs.readFileSync(path.join(source,'opencode.jsonc')))
  const v=shipped.providers.vercel
  v.settings.baseURL=url+'/v1'
  const off='deepseek/deepseek-v4.1-flash',best=off+'-1214'
  v.models=Object.fromEntries([...passModels].map(id=>[id,{name:id,disabled:id===off,
    capabilities:{input:['text'],output:['text'],tools:true},limit:{context:64000,output:8192}}]))
  const save=()=>fs.writeFileSync(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
  save()
  require('../tools/enable-plan.cjs').enable({configDir:dir,project,plan:'vercel',apply:true})
  env.TEST_USED='1'
  const catalog=async()=>JSON.parse(await run('Astra: каталог vercel'))
  const first=await catalog()
  assert.equal(first.providers[0]?.eligible,8,JSON.stringify(first.providers))
  assert(!first.eligible.some(x=>x.split('#')[0]==='vercel/'+off))
  assert(first.eligible.some(x=>x.split('#')[0]==='vercel/zai/glm-5.4'))
  assert.equal(calls.length,0)
  const answer=await run('Переведи: house. Нужна независимая проверка.')
  assert.match(answer,/^дом/,JSON.stringify({answer,calls}))
  assert.equal(calls.length,2)
  assert.equal(calls[0].model,best)
  assert(!calls[1].model.includes('deepseek'),JSON.stringify(calls))
  assert(calls.every(c=>c.model!==off&&!c.tools&&JSON.stringify(c.only)==='["token-pass"]'))
  console.log('RC10_HOST_OK eight enabled, Flash off, two token-pass sends',calls.map(c=>c.model))
  v.models[best].disabled=true
  save()
  const next=await catalog()
  assert.equal(next.providers[0]?.eligible,7)
  assert(!next.eligible.some(x=>x.split('#')[0]==='vercel/'+best))
  const revised=await run('Переведи: house')
  assert.match(revised,/^дом/)
  assert.equal(calls.length,3)
  assert.notEqual(calls[2].model,best)
  const pinned=await run('Используй только GLM 5.4. Переведи слово house на русский.')
  assert.match(pinned,/^дом/)
  assert.equal(calls.length,4)
  assert.equal(calls[3].model,'zai/glm-5.4')
  assert.deepEqual(calls[3].only,['token-pass'])
  console.log('RC20_HOST_OK GLM 5.4 reached the local Token Pass adapter only')
  env.TEST_USED='4'
  const stopped=await catalog()
  assert.equal(stopped.eligible.length,0)
  assert.equal(stopped.providers[0].excluded['plan-reserve'],7)
  assert.match(await run('Переведи: house'),/Нет разрешённой/)
  assert.equal(calls.length,4)
  console.log('RC10_HOST_OK disabled route replaced and depleted plan excluded before inference')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true})})

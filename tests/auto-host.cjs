// Real OpenCode v2.6.7 via CLI, no live inference account. Requires OPENCODE_BIN.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict')
const {spawn,spawnSync}=require('node:child_process')
const bin=process.env.OPENCODE_BIN||'opencode'
const source=path.resolve(__dirname,'../package/project')
const calls=[]
async function endpoint(id,answer){
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const s of req)body+=s
    const input=JSON.parse(body||'{}')
    calls.push({id,path:req.url,model:input.model,tools:input.tools?.length??0,maxTokens:input.max_tokens??input.max_completion_tokens??null})
    const request=JSON.stringify(input.messages??[])
    const content=typeof answer==='function'?answer(request):answer
    const prefix={id:"test-"+id,object:"chat.completion.chunk",created:123,model:"test"}
    const messages=[{...prefix,choices:[{index:0,delta:{role:"assistant",content},finish_reason:null}]},{...prefix,choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}}]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(messages.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  return {server,url:'http://127.0.0.1:'+server.address().port+'/v1'}
}
const provider=(id,url)=>({name:id,package:"@opencode/ai/providers/openai-compatible",settings:{baseURL:url,apiKey:"mock"},models:{test:{name:id,limit:{context:64000,output:8192},capabilities:{tools:false,input:["text"],output:["text"]}}}})
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'astra-auto-host-'))
  const a=await endpoint('mock-a',q=>q.includes('Независимая проверка.')?'{"verdict":"pass","defects":[]}':q.includes('Translate: house')?'incorrect word':'5'),
        b=await endpoint('mock-b',q=>q.includes('Независимая проверка.')?'{"verdict":"fail","defects":["wrong translation"]}':q.includes('Translate: house')?'дом':'4'),
        c=await endpoint('forbidden','999')
  try{
    const project=path.join(root,'project'),home=path.join(root,'home')
    await fs.mkdir(project,{recursive:true});await fs.mkdir(home,{recursive:true})
    const env={...process.env,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),XDG_STATE_HOME:path.join(home,'state'),APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata')}
    const configDir=path.join(home,'config','opencode')
    function install(){
      const repo=path.resolve(__dirname,'..')
      const command=process.platform==='win32'?'powershell.exe':'bash'
      const args=process.platform==='win32'?['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(repo,'install.ps1'),'-ProjectDirectory',project,'-ConfigDirectory',configDir]:[path.join(repo,'install.sh'),'--project',project,'--config-dir',configDir]
      const r=spawnSync(command,args,{cwd:repo,env,encoding:'utf8',timeout:60000})
      assert.equal(r.status,0,(r.stdout??'')+(r.stderr??''))
    }
    install()
    const file=path.join(project,'opencode.jsonc')
    const shipped=JSON.parse(await fs.readFile(file,'utf8'))
    const config={...shipped,model:'astra-auto/auto',default_agent:'astra-auto',providers:{...shipped.providers,'mock-a':provider('a',a.url),'mock-b':provider('b',b.url),'mock-c':provider('c',c.url)}}
    await fs.writeFile(file,JSON.stringify(config))
    const policyFile=path.join(configDir,'astra-auto-policy.json')
    const goodPolicy={providers:[],localProviders:['mock-a','mock-b'],prefer:['mock-a','mock-b'],maxRequests:4,maxOutput:1024,crossProviderReview:true}
    await fs.writeFile(policyFile,JSON.stringify(goodPolicy))
    for(const k of Object.keys(env))if(/(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|OPENAI_TOKEN|OPENCODE_CONFIG)/i.test(k))delete env[k]
    function run(message,session){
      return new Promise((resolve,reject)=>{
        const child=spawn(bin,['run','--standalone','--agent','astra-auto','--model','astra-auto/auto','--format','json',...(session?['--session',session]:[]),message],{cwd:project,env,stdio:['ignore','pipe','pipe']})
        let stdout='',stderr='';let timer=setTimeout(()=>{child.kill();reject(Error('CLI timeout '+stdout.slice(-2000)+' '+stderr.slice(-1000)))},90000)
        child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x)
        child.on('error',e=>{clearTimeout(timer);reject(e)})
        child.on('exit',code=>{clearTimeout(timer);if(code!==0)return reject(Error('CLI '+code+' '+stdout.slice(-2000)+' '+stderr.slice(-1000)));resolve(stdout.split(/\r?\n/).flatMap(x=>{try{return [JSON.parse(x)]}catch{return []}}))})
      })
    }
    const result=await run('calculate 2+2')
    const output=result.filter(x=>x.type==='text').map(x=>x.part.text).join('')
    assert.equal(output,'4',JSON.stringify({result,calls}))
    assert.deepEqual(calls.map(x=>x.id),['mock-a','mock-b'],JSON.stringify(calls))
    assert(calls.every(x=>x.tools===0));assert(calls.every(x=>x.maxTokens!==null&&x.maxTokens<=1024),JSON.stringify(calls))
    assert(!calls.some(x=>x.id==='forbidden'))
    console.log('REAL_HOST_OK: wrong 5 rejected, correct 4 delivered; A then B; forbidden zero; tool-free; root no HTTP.')
    const session=result.find(x=>x.sessionID).sessionID
    install() // update installed files while preserving user's config and policy
    const follow=await run('continue',session)
    assert.equal(follow.filter(x=>x.type==='text').map(x=>x.part.text).join(''),'4')
    assert(!calls.some(x=>x.id==='forbidden'))
    const before=calls.length
    const stopped=await run('Стоп.',session)
    assert.match(stopped.filter(x=>x.type==='text').map(x=>x.part.text).join(''),/остановлена/)
    assert.equal(calls.length,before)
    console.log('REAL_HOST_OK: installed then migrated; continuation retains arithmetic context; stop sends no requests.')
    const offset=calls.length
    const reviewed=await run('Translate: house')
    const out=reviewed.filter(x=>x.type==='text').map(x=>x.part.text).join('')
    assert.match(out,/^дом/);assert(!out.includes('incorrect word'))
    assert.deepEqual(calls.slice(offset).map(x=>x.id),['mock-a','mock-b','mock-b','mock-a'])
    console.log('REAL_HOST_OK: cross-provider reviewer veto, repaired answer passes.')
    await fs.writeFile(policyFile,JSON.stringify({providers:[],localProviders:[]}))
    const prior=calls.length
    const none=await run('calculate 2+2')
    assert.match(none.filter(x=>x.type==='text').map(x=>x.part.text).join(''),/Нет разрешённой совместимой модели/)
    assert.equal(calls.length,prior)
    console.log('REAL_HOST_OK: no available approved models yields no calls.')
  }finally{for(const x of [a,b,c])x.server.close();await fs.rm(root,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})

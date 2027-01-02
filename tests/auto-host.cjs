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
    calls.push({id,path:req.url,model:input.model,effort:input.reasoning_effort,tools:input.tools?.length??0,maxTokens:input.max_tokens??input.max_completion_tokens??null})
    const request=JSON.stringify(input.messages??[])
    const content=typeof answer==='function'?answer(request,input):answer
    if(content?.status){
      const data=JSON.stringify({error:{message:content.message||'unavailable model'}})
      res.writeHead(content.status,{'content-type':'application/json','retry-after':'30','transfer-encoding':'chunked'})
      res.write(data.slice(0,25));return res.end(data.slice(25))
    }
    const prefix={id:"test-"+id,object:"chat.completion.chunk",created:123,model:input.model}
    const messages=typeof content==="object"?[{...prefix,choices:[{index:0,delta:{role:"assistant",tool_calls:[{index:0,id:"fixture-write",type:"function",function:content}]},finish_reason:null}]},{...prefix,choices:[{index:0,delta:{},finish_reason:"tool_calls"}],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}}]:[{...prefix,choices:[{index:0,delta:{role:"assistant",content},finish_reason:null}]},{...prefix,choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}}]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(messages.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  return {server,url:'http://127.0.0.1:'+server.address().port+'/v1'}
}
const provider=(id,url)=>({name:id,package:"@opencode/ai/providers/openai-compatible",settings:{baseURL:url,apiKey:"mock"},models:{[id]:{name:id,limit:{context:64000,output:8192},capabilities:{tools:false,input:["text"],output:["text"]}}}})
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'astra-auto-host-'))
  const a=await endpoint('mock-a',q=>q.includes('limit test')?{status:429}:q.includes('Независимая проверка.')?'{"verdict":"pass","defects":[]}':q.includes('Translate: house')?'incorrect word':'5'),
        b=await endpoint('mock-b',(q,input)=>q.includes('variant test')?(input.reasoning_effort==='low'?{status:400,message:'Unsupported reasoning_effort'}:'23'):q.includes('limit test')?'42':q.includes('Независимая проверка.')&&q.includes('Math.ceil(4.2)')?'{"verdict":"pass","defects":[]}':q.includes('strict test')?'{"city":"Милан"}':q.includes('Независимая проверка.')?'{"verdict":"fail","defects":["wrong translation"]}':q.includes('Translate: house')?'дом':'4'),
        c=await endpoint('forbidden','999'),
        w=await endpoint('mock-write',(q,input)=>{
          if((input.messages??[]).some(m=>m.role==='tool'))return 'Файл создан.'
          const t=input.tools?.find(t=>t.function?.name==='write')
          if(!t)return 'No write tool'
          const keys=t.function.parameters?.properties??{}
          const args={content:'verified fixture\n'}
          args[keys.filePath?'filePath':'path']=path.join(root,'project','fixture.txt')
          return {name:'write',arguments:JSON.stringify(args)}
        })
  try{
    const project=path.join(root,'project'),home=path.join(root,'home')
    await fs.mkdir(project,{recursive:true});await fs.mkdir(home,{recursive:true})
    const env={PATH:process.env.PATH,OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1',HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),XDG_STATE_HOME:path.join(home,'state'),APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata')}
    for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
    const configDir=path.join(home,'config','opencode')
    function install(){
      const repo=path.resolve(__dirname,'..')
      const command=process.platform==='win32'?'powershell.exe':'bash'
      const args=process.platform==='win32'?['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(repo,'install.ps1'),'-ProjectDirectory',project,'-ConfigDirectory',configDir]:[path.join(repo,'install.sh'),'--project',project,'--config-dir',configDir]
      // A standalone CLI has no background server. Install into the explicit
      // fixture profile without contacting the user's default service.
      const installEnv={...env}
      delete installEnv.XDG_CONFIG_HOME
      const r=spawnSync(command,args,{cwd:repo,env:installEnv,encoding:'utf8',timeout:60000})
      assert.equal(r.status,0,(r.stdout??'')+(r.stderr??''))
    }
    install()
    const file=path.join(project,'opencode.jsonc')
    const shipped=JSON.parse(await fs.readFile(file,'utf8'))
    const config={...shipped,providers:{...shipped.providers,'mock-a':provider('a',a.url),'mock-b':provider('b',b.url),'mock-c':provider('c',c.url),'mock-write':provider('w',w.url)}}
    config.providers['mock-write'].models.w.capabilities.tools=true
    config.agents['astra-auto'].permissions=[{action:'edit',resource:'*',effect:'allow'},{action:'write',resource:'*',effect:'allow'},{action:'read',resource:'*',effect:'allow'}]
    await fs.writeFile(file,JSON.stringify(config))
    const policyFile=path.join(configDir,'astra-auto-policy.json')
    const goodPolicy={localExact:false,crossProviderFallback:true,providers:[],localProviders:['mock-a','mock-b'],prefer:['mock-a','mock-b'],maxRequests:4,maxOutput:1024,crossProviderReview:true}
    await fs.writeFile(policyFile,JSON.stringify(goodPolicy))
    function run(message,session,useDefaults=false){
      return new Promise((resolve,reject)=>{
        const child=spawn(bin,['run','--standalone',...(useDefaults?[]:['--agent','astra-auto','--model','astra-auto/auto']),'--format','json',...(session?['--session',session]:[]),message],{cwd:project,env,stdio:['ignore','pipe','pipe']})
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
    const reviewed=await run('Translate: house. Нужна независимая проверка')
    const out=reviewed.filter(x=>x.type==='text').map(x=>x.part.text).join('')
    assert.match(out,/^дом/);assert(!out.includes('incorrect word'))
    assert.deepEqual(calls.slice(offset).map(x=>x.id),['mock-a','mock-b','mock-b','mock-a'])
    console.log('REAL_HOST_OK: cross-provider reviewer veto, repaired answer passes.')
    const read=items=>items.filter(x=>x.type==='text').map(x=>x.part.text).join('')
    const codeStart=calls.length
    const code=await run('Какой результат JavaScript Math.ceil(4.2)? Верни только целое число.')
    assert.equal(read(code),'5')
    assert.deepEqual(calls.slice(codeStart).map(x=>x.id),['mock-a','mock-b'])
    assert(calls.slice(codeStart).every(x=>x.tools===0))
    const ref=await run('Код заказа 5. Верни только число.')
    assert.equal(read(ref),'5')
    assert.deepEqual(calls.slice(codeStart).map(x=>x.id),['mock-a','mock-b','mock-a'])
    console.log('REAL_HOST_OK: inline JS received a distinct reviewer, an order identifier used one call, no tools.')
    const start=calls.length
    const limited=await run('limit test. Только число')
    assert.equal(read(limited),'42',JSON.stringify({text:read(limited),calls:calls.slice(start)}))
    assert.deepEqual(calls.slice(start).map(x=>x.id),['mock-a','mock-b'])
    await fs.writeFile(policyFile,JSON.stringify({...goodPolicy,crossProviderFallback:false}))
    const denied=await run('limit test. Только число')
    assert.match(read(denied),/НЕ ПРИНЯТО/)
    assert.deepEqual(calls.slice(start+2).map(x=>x.id),['mock-a'])
    console.log('REAL_HOST_OK: HTTP 429 switches once to authorized alternative, no replay or unauthorized provider.')
    const beforeSingle=calls.length
    await fs.writeFile(policyFile,JSON.stringify({localProviders:['missing-id','mock-b'],prefer:['missing-id','mock-b']}))
    const catalog=JSON.parse(read(await run('Astra: модели',undefined,true)))
    assert.equal(catalog.mode,'catalog-only')
    assert.deepEqual(catalog.eligible,['mock-b/b#high','mock-b/b#low','mock-b/b#medium'])
    assert.equal(calls.length,beforeSingle)
    const json=await run('strict test. Только JSON')
    assert.equal(read(json),'{"city":"Милан"}')
    assert.deepEqual(calls.slice(beforeSingle).map(x=>x.id),['mock-b'])
    const required=await run('strict test. Только JSON. Нужна независимая проверка')
    assert.match(read(required),/независимой проверки/)
    assert.equal(calls.length,beforeSingle+1)
    const variantStart=calls.length
    const repaired=await run('variant test. Только число')
    assert.equal(read(repaired),'23',JSON.stringify(calls.slice(variantStart)))
    assert.deepEqual(calls.slice(variantStart).map(x=>x.effort),['low','medium'])
    console.log('REAL_HOST_OK: unsupported reasoning_effort retried once on a compatible level of the only model.')
    console.log('REAL_HOST_OK: missing preferred provider ignored, one-model JSON intact, mandatory second opinion fails closed.')
    await fs.writeFile(policyFile,JSON.stringify({providers:[],localProviders:[]}))
    const prior=calls.length
    assert.equal(read(await run('Вычисли: 321 × 123')),'39483')
    assert.equal(read(await run('Посчитай (90 + 10) × 3 - 25. Только число.')),'275')
    assert.equal(read(await run('Отсортируй: 2, -15, 5, 2')),'-15, 2, 2, 5')
    assert.equal(read(await run('Сколько 12,5% от 48 000? Только число.')),'6000')
    assert.equal(read(await run('К оплате: {"items":[{"qty":3,"price":500}],"discountPct":10,"delivery":100,"advance":300}. Только число.')),'1150')
    assert.deepEqual(JSON.parse(read(await run('Извлеки поля id, city: [{"id":1,"city":"Тула","k":0}]. Только JSON.'))),[{id:1,city:'Тула'}])
    const none=await run('Переведи: house')
    assert.match(none.filter(x=>x.type==='text').map(x=>x.part.text).join(''),/Нет разрешённой совместимой модели/)
    assert.equal(calls.length,prior)
    console.log('REAL_HOST_OK: no available approved models yields no calls.')
    await fs.writeFile(policyFile,JSON.stringify({localProviders:['mock-write'],prefer:['mock-write'],maxRequests:3,maxOutput:1024}))
    const writeStart=calls.length
    const unsafe=await run('Очисти Excel-файл от дублей и проверь формулы')
    assert.match(read(unsafe),/независимой проверки/)
    assert.equal(calls.length,writeStart,'No model call or mutation without a second model')
    console.log('REAL_HOST_OK: mandatory spreadsheet review unavailable, zero worker calls')
    const wrote=await run('Создай файл fixture.txt с точным содержимым:\nverified fixture\n')
    const wout=wrote.filter(x=>x.type==='text').map(x=>x.part.text).join('')
    assert.match(wout,/содержимое проверено|Содержимое проверено/,JSON.stringify({wout,calls:calls.slice(writeStart)}))
    assert.equal(await fs.readFile(path.join(project,'fixture.txt'),'utf8'),'verified fixture\n',JSON.stringify({wout,calls:calls.slice(writeStart)}))
    assert.equal(calls.slice(writeStart).length,2,JSON.stringify(calls.slice(writeStart)))
    console.log('REAL_HOST_OK: native permitted write created exact artifact once; independent permission-checked readback.')
    const repeatStart=calls.length
    const repeated=await run('Создай файл fixture.txt с точным содержимым:\nverified fixture\n')
    assert.match(repeated.filter(x=>x.type==='text').map(x=>x.part.text).join(''),/уже существует/)
    assert.equal(calls.length,repeatStart)
    console.log('REAL_HOST_OK: existing exact artifact protected from duplicate write.')
  }finally{for(const x of [a,b,c,w])x.server.close();await fs.rm(root,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})

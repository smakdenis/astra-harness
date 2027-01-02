// Real OpenCode server and filesystem, deterministic loopback model responses.
const assert=require('node:assert/strict')
const http=require('node:http'),path=require('node:path'),os=require('node:os')
const fs=require('node:fs/promises'),{spawn}=require('node:child_process'),{once}=require('node:events')
const bin=process.env.OPENCODE_BIN
assert(bin&&path.isAbsolute(bin),'OPENCODE_BIN must identify the local test host')
const plugin='.opencode/plugins/astra-auto'
const rootSource=path.resolve(__dirname,'../package/project')
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const stampStages=['step 1','step 2'+'.'.repeat(65530),'step 26'] // 7 bytes, then one byte past the 64 KiB read boundary.
async function changeStamp(file,kind){
  const before=await fs.lstat(file,{bigint:true})
  assert(before.isFile())
  await delay(10)
  if(kind==='rewrite'||kind==='inode'){
    if(kind==='rewrite')await fs.writeFile(file,'step 9\n')
    else{
      await fs.copyFile(file,file+'.copy')
      await fs.rename(file+'.copy',file)
    }
    // Node's utimes loses sub-microsecond precision. Isolate byte and inode changes.
    require('node:child_process').execFileSync('python3',['-I','-c',
      'import os,sys; os.utime(sys.argv[1],ns=(int(sys.argv[2]),int(sys.argv[3])))',
      file,String(before.atimeNs),String(before.mtimeNs)])
  }else if(kind==='link'){
    await fs.rename(file,file+'.original')
    return fs.symlink(file+'.original',file)
  }else if(kind==='touch')return fs.utimes(file,before.atime,new Date(Date.now()+2000))
  else if(kind==='hardlink')await fs.link(file,file+'.link')
  else await fs.chmod(file,kind==='unreadable'?0o200:Number(before.mode&0o777n)^0o100)
  const after=await fs.lstat(file,{bigint:true})
  for(const field of ['dev','size','mtimeNs'])assert.equal(after[field],before[field],field)
  assert.equal(after.ino!==before.ino,kind==='inode')
  assert.notEqual(after.ctimeNs,before.ctimeNs,'ctime must change to exercise the regression')
}
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}
// A completed Responses function_call followed by a length cutoff reaches the native
// patch parser. Chat Completions would reject the arguments before tool execution.
function patchDeadlineReply(res,model,mode,index){
  const partial=mode==='round-framing-partial'
  const [a,b]=[mode+'-a.txt',mode+'-b.txt']
  const plan=[[a,0],[b,0],[a,1,true],[b,1,true],[a,1],[a,2],[a,3],[a,4],
    partial?[a,5]:[b,1],null,[a,partial?6:5]]
  if(plan[index]===null)return // stall after seven successful writes and two rejected patches
  const [file,from,cut]=plan[index]??[]
  const text=model==='judge'?'{"verdict":"pass","defects":[]}':'Счётчики обновлены.'
  const patchText='*** Begin Patch\n*** Update File: '+file+'\n@@\n-'+from+'\n+'+(from+1)+(cut?'':'\n*** End Patch')
  const item=file?{type:'function_call',name:'patch',id:'fc_'+index,call_id:'call_'+index,status:'completed',arguments:JSON.stringify({patchText})}:
    {type:'message',role:'assistant',id:'msg_'+index,status:'completed',content:[{type:'output_text',annotations:[],text}]}
  const response={id:'resp_'+index,object:'response',model,created_at:123,status:'in_progress',output:[]}
  const status=cut?'incomplete':'completed'
  const events=[
    {type:'response.created',response},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.'+status,response:{...response,status,output:[item],usage:{input_tokens:2,output_tokens:2,total_tokens:4},
      ...(cut?{incomplete_details:{reason:'max_output_tokens'}}:{})}}
  ]
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.end(events.map((e,sequence_number)=>'event: '+e.type+'\ndata: '+JSON.stringify({...e,sequence_number})+'\n\n').join(''))
}
function landingRepair(firstPage,deleteOnly){
  // Exceed the ordinary 16 KiB read limit, with the defective block near the end.
  const heading='<h1>Бумага</h1>'
  const scene='<svg viewBox="0 0 320 80" aria-hidden="true"><path d="M0 80L100 0L320 60Z"/></svg>'
  const draft='<h1>Бумага</h1><p>Как это работает</p>'
  const fixed='<h1>Персональная установка</h1><details><summary>Как это работает</summary>Настроим приложение на вашем устройстве.</details>'
  const seed=firstPage.replace('</style>','/*'+'x'.repeat(17000)+'*/</style>')
    .replace('<main>','<main id="poster">\n').replace('</main>','\n</main><script>void 0</script>')
  const nav='<nav><a href="#poster">Установка</a></nav>'
  const block=deleteOnly?nav+'\n</svg>\n'+fixed:draft
  const before=seed.replace(heading,scene+'\n'+block)+'\n'
  const after=deleteOnly?before.replace('\n</svg>\n','\n'):before.replace(draft,fixed)
  const defects=deleteOnly?['2. Сразу после </nav> стоит лишний закрывающий тег </svg>. Убери эту строку.']:
    ['1. В заголовке нет названия услуги, укажи персональную установку.',
    '2. Текст «Как это работает» не раскрывает сценарий, добавь details с описанием.']
  const hunk='*** Update File: index.html\n@@\n'
  const update=(from,to)=>hunk+'-'+from+'\n+'+to.replaceAll('\n','\n+')
  const patches={2:'*** Add File: index.html\n+'+seed.replaceAll('\n','\n+'),
    3:update(heading,scene+'\n'+heading),4:update(heading,block),
    7:deleteOnly?hunk+' '+nav+'\n-</svg>\n '+fixed:update(draft,fixed)}
  return {before,after,defects,patches}
}
async function main(){
  const firstPage='<!doctype html><html lang="ru"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Бумага</title><style>body{margin:0}h1{font-size:clamp(2rem,7vw,5rem)}</style></head><body><main><h1>Бумага</h1></main></body></html>'
  const readyPage=firstPage.replace('</main>','<details><summary>Сценарий</summary>Установка</details></main>')
  const landing=process.argv.find(s=>['--landing-continue','--landing-repair','--landing-repair-veto','--landing-repair-stale','--landing-repair-delete'].includes(s))?.slice(2)
  const deleteOnly=landing==='landing-repair-delete'
  const repair=landing?.startsWith('landing-repair')?landingRepair(firstPage,deleteOnly):undefined
  const bundle=process.argv.find(s=>s.startsWith('--restart-bundle='))?.split('=')[1]
  const siteData={'index.html':'<html><head><link rel="stylesheet" href="style.css"></head><body><h1>Маяк</h1><button id="count">0</button><script src="app.js"></script></body></html>','style.css':'button { color: #333; font-size: 2rem }','app.js':'document.querySelector("#count").onclick=e=>e.target.textContent="1";'}
  const writeCut=process.argv.find(s=>s.startsWith('--restart-writing='))?.split('=')[1]
  const secondWrite=writeCut?.startsWith('double')
  const secondReview=['judge-running','judge-saved','judge-stale','judge-short','judge-veto','judge-limit'].includes(writeCut)
  const reviewerFailed=['malformed','unavailable','outage-drift','judge-veto','judge-limit','veto'].includes(writeCut)
  const twoReviews=['judge-running','judge-limit','unavailable','transient'].includes(writeCut)
  const reportName='restart-report.'+(['csv','md','tsv','txt'].includes(writeCut)?writeCut:'json')
  const reportBody=writeCut==='patch'?'{"sum":7,"unit":"шт"}\n':reportName.endsWith('.json')?'{"sum":7}\n':'sum\n7\n'
  const cutOffset=writeCut==='full'?Buffer.byteLength(reportBody):writeCut==='patch'?Buffer.byteLength('{"sum":7,"unit":"')+1:writeCut==='empty'?0:5
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'astra-rc7-'))
  const project=path.join(await fs.realpath(root),'project'),home=path.join(root,'home')
  const config=path.join(home,'config','opencode')
  const password=require('node:crypto').randomUUID()
  const env={OPENCODE_SERVER_PASSWORD:password,PATH:process.env.PATH,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.dirname(config),XDG_CACHE_HOME:path.join(home,'cache'),XDG_STATE_HOME:path.join(home,'state'),XDG_DATA_HOME:path.join(home,'data'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_FREE_MODELS:'1',OPENCODE_MODELS_URL:'http://127.0.0.1:1'}
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name]
  let mode='',step=0,host,base,counter=0
  const calls=[]
  const reads=[]
  const endpoint=http.createServer(async(req,res)=>{
    if(req.method==='GET'){
      reads.push(req.url)
      res.writeHead(req.url==='/denied'?403:200)
      return res.end('source')
    }
    let body='';for await(const chunk of req)body+=chunk
    const input=JSON.parse(body),messages=JSON.stringify(input.messages??input.input)
    calls.push({mode,cap:input.max_completion_tokens??input.max_tokens??input.max_output_tokens,effort:input.reasoning_effort,model:input.model,tools:input.tools?.length??0,messages})
    if(mode.startsWith('round-framing-'))return patchDeadlineReply(res,input.model,mode,step++)
    const review=input.model==='judge'
    let answer='Выполнено.',tool
    if(mode==='interrupt')return
    if(bundle){
      if(bundle==='site-timeout'&&step===2){step++;return}
      if(bundle.startsWith("copy"))answer='{"verdict":"pass","defects":[]}'
      else if(messages.includes('Этап концепции.'))answer='Страница с заголовком Маяк и крупной контрастной кнопкой.'
      else if(bundle.startsWith('xlsx'))answer=step===0?'{"items":[{"names":["sales.xlsx"],"rows":[["ID","сумма"],["A",7],["B",8]]}]}':'{"verdict":"pass","defects":[]}'
      else if(messages.includes('Дополни только'))answer=JSON.stringify({contents:[siteData['app.js']]})
      else if(step===1&&bundle==='site-directory')tool={name:'read',arguments:JSON.stringify({path:'.'})}
      else if(step===1&&bundle==='site-probe')tool={name:'read',arguments:JSON.stringify({path:'app.js'})}
      else if(bundle==='site-prior'&&step<=2){
        const files=Object.entries(siteData).slice(step===1?0:1,step===1?1:3)
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n'+files.map(([name,text])=>'*** Add File: '+name+'\n+'+text+'\n').join('')+'*** End Patch'})}
      }
      else if(step===(['site-directory','site-probe'].includes(bundle)?2:1))tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n'+Object.entries(siteData).slice(0,['site-next','site-probe'].includes(bundle)?2:3).map(([name,text])=>'*** Add File: '+name+'\n+'+text+'\n').join('')+'*** End Patch'})}
      else answer=bundle==='site-veto'?'{"verdict":"fail","defects":["Ошибка"]}':JSON.stringify({verdict:'pass',defects:[],checks:[{id:1,ok:true,evidence:'Крупная кнопка контрастирует с белым фоном.'},{id:2,ok:true,evidence:'Обработчик onclick меняет содержимое кнопки на 1.'}]})
    }else if(mode==='peer-route'||mode==='peer-veto'){
      answer=input.model==='gpt-6.2-sol'?(mode==='peer-veto'?'{"verdict":"fail","defects":["Нет связи с брифом."]}':'{"verdict":"pass","defects":[]}'):'Белая линия'
    }else if(mode.startsWith('album-recovery-')){
      if(messages.includes('Этап концепции.'))answer='Альбом с раскрывающейся подписью.'
      else if(messages.includes('===ASTRA_FILE===')){
        answer=JSON.stringify({verdict:'pass',defects:[],checks:[
          {id:1,ok:true,evidence:'Работа обозначена заголовком h1. Стиль заголовка крупнее подписи.'},
          {id:2,ok:true,evidence:'Встроенное раскрытие details дополнено обработчиком события toggle.'}
        ]})
      }else if(step===1){
        const html='<html><head><link rel="stylesheet" href="'+mode+'.css"></head><body><h1 id="album">Серия</h1><details><summary>Подпись</summary>Утро</details><script src="'+mode+'.js"></script></body></html>'
        const sources={html,css:'h1 {font-size: 2rem}/*'+'x'.repeat(10100)+'END-CSS*/',js:'document.querySelector("details").addEventListener("toggle",()=>{});'}
        if(mode.endsWith('-hint'))sources.js+='const p=new Intl.PluralRules("ru"); const forms={one:"раз",few:"раза",other:"раз"}; const message=`6 ${forms[p.select(6)]}`;'
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n'+Object.entries(sources).map(([ext,text])=>'*** Add File: '+mode+'.'+ext+'\n+'+text+'\n').join('')+'*** End Patch'})}
      }else if(mode.endsWith('-hint')&&step===2&&messages.includes('нужна форма many')){
        const current=(await fs.readFile(path.join(project,mode+'.js'),'utf8')).trimEnd()
        const fixed=current.replace('few:"раза",other:', 'few:"раза",many:"раз",other:')
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: '+mode+'.js\n@@\n-'+current+'\n+'+fixed+'\n*** End Patch'})}
      }else if(mode.endsWith('-hint')&&step===3)answer='Сайт записан, формы счётчика исправлены.'
      else if(step===2){step++;return}
      else answer='Unexpected second worker call.'
    }else if(repair){
      calls.at(-1).offered=(input.tools??[]).map(t=>t.function.name)
      if(step===0)answer='Бумажный постер с заголовком услуги и раскрывающимся сценарием установки.'
      else if(step===1)tool={name:'glob',arguments:JSON.stringify({path:project,pattern:'*',hidden:true})}
      else if(repair.patches[step]){
        if(step===7&&mode==='landing-repair-stale')await fs.writeFile(path.join(project,'index.html'),'External change')
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n'+repair.patches[step]+'\n*** End Patch'})}}
      else if(step===5)answer='Сохранил index.html с иллюстрацией. В браузере не запускал.'
      else if(step===6)answer=JSON.stringify({verdict:'fail',defects:repair.defects})
      else if(step===8)answer=deleteOnly?'Убрал лишний закрывающий тег SVG в index.html.':'Исправил заголовок и раскрытие сценария в index.html.'
      else if(step===9&&(mode==='landing-repair'||deleteOnly))answer=JSON.stringify({verdict:'pass',defects:[],checks:[
        {id:1,ok:true,evidence:'Заголовок h1 называет услугу и масштабируется через clamp.'},
        {id:2,ok:true,evidence:deleteOnly?'Единственный SVG закрыт перед nav, после навигации сразу идёт h1.':'Элемент details с summary раскрывает и скрывает описание установки.'}
      ]})
      else answer=JSON.stringify({verdict:'fail',defects:['2. В сценарии нет шага проверки настройки.']})
    }else if(mode==='landing-continue'){
      if(step===0)answer='PAPER-STUDIO. Крупный заголовок и раскрывающийся сценарий установки.'
      else if(step===1)tool={name:'glob',arguments:JSON.stringify({path:project,pattern:'*',hidden:true})}
      else if(step===2)tool={name:'glob',arguments:JSON.stringify({path:path.join(home,'.agents','skills'),pattern:'**/paper-studio*/SKILL.md',hidden:true})}
      else if(step===3)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: index.html\n+'+firstPage+'\n*** End Patch'})}
      else if(step===4)answer='[ASTRA_CONTINUE] Страница записана. Осталось добавить раскрывающийся сценарий.'
      else if(step===5&&messages.includes('Продолжай исходную задачу в этой же сессии'))
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: index.html\n@@\n-'+firstPage+'\n+'+readyPage+'\n*** End Patch'})}
      else if(messages.includes('Независимая проверка.'))answer=JSON.stringify({verdict:'pass',defects:[],checks:[
        {id:1,ok:true,evidence:'Заголовок h1 масштабируется от 2rem до 5rem через clamp.'},
        {id:2,ok:true,evidence:'Элемент details с summary раскрывает сценарий установки без внешних ресурсов.'}
      ]})
      else answer='Сохранил index.html с раскрывающимся сценарием установки. В браузере не запускал.'
    }else if(mode==='photo-concept'){
      if(messages.includes('Этап концепции.'))answer='CONCEPT-ALBUM. Название серии крупно, подпись раскрывается по нажатию.'
      else if(messages.includes('Независимая проверка.'))answer=JSON.stringify({verdict:'pass',defects:[],checks:[
        {id:1,ok:true,evidence:'Заголовок h1 задаёт первый уровень, подпись скрыта под ним.'},
        {id:2,ok:true,evidence:'Элемент details с summary открывает и закрывает подпись без скриптов.'}
      ]})
      else if(step===1)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: album.html\n+<main><h1>Серия</h1><details><summary>Подпись</summary>Утро</details></main><!--'+'x'.repeat(42000)+'-->\n*** End Patch'})}
      else answer='Сохранил album.html с раскрывающейся подписью. В браузере не запускал.'
    }else if(mode.startsWith('photo-site-')){
      if(messages.includes('Этап концепции.')){
        answer='Крупный заголовок над счётчиком, акцент на фотографиях.'
        step-- // concept precedes the indexed implementation steps
      }else if(input.model!=='worker'){
        if(mode==='photo-site-stale')await fs.appendFile(path.join(project,mode+'.js'),'// changed')
        if(mode==='photo-site-script')await fs.appendFile(path.join(project,'existing.js'),'// changed')
        const facts=mode==='photo-site-points'?['В h1 указано «Фотографии».','Параграф #count расположен сразу после h1.']:[]
        facts.push('Заголовок h1 набран в 2rem, счётчик в 1rem. Так заголовок заметнее.')
        if(mode!=='photo-site-single')facts.push('photo-data.js загружается до скрипта счётчика. Он выводит длину window.DATA в #count.')
        answer=mode==='photo-site-separate'?'{"verdict":"pass","defects":[]}':
          JSON.stringify({verdict:'pass',defects:[],checks:facts.map((evidence,i)=>({id:i+1,ok:true,evidence}))})
      }else if(step<4)tool={name:'read',arguments:JSON.stringify({path:['photo-rules.md','photo-data.js','existing.js','unlinked.js'][step]})}
      else if(step<8){
        const files=['.html','.css','.js','.md']
        const content=[
          '<link rel="stylesheet" href="'+mode+'.css"><main><h1>Фотографии</h1><p id="count"></p></main>'+
            '<script src="./existing.js" defer></script><script src="./photo-data.js" defer></script><script src="./'+mode+'.js" defer></script>',
          'h1{font-size:2rem}#count{font-size:1rem}/*'+'.'.repeat(18400)+'*/',
          'document.getElementById("count").textContent=window.DATA.length;\n//'+'.'.repeat(26800)+'END-JS','# Art direction']
        tool={name:'write',arguments:JSON.stringify({path:path.join(project,mode+files[step-4]),content:content[step-4]})}
      }else{
        if(mode==='photo-site-input')await fs.writeFile(path.join(project,'photo-data.js'),'window.DATA = [1];')
        answer='Записал четыре файла. Проверку в браузере не выполнял.'
      }
    }else if(mode.startsWith('merit-')){
      const sample=require('./merit-architecture.cjs')[0]
      if(!review)answer=mode==='merit-revise'&&!step?sample.a:sample.b
      else if(mode==='merit-revise'&&step===1)answer=JSON.stringify({verdict:'fail',defects:['Устрани разрыв между записями. При сбое ID останется без начисления.']})
      else if(mode==='merit-missing'&&step===1)answer='{"verdict":"pass","defects":[]}'
      else answer=JSON.stringify({verdict:'pass',defects:[],basis:[
        {quote:mode==='merit-fake'?'Двойная очередь':'В одной транзакции',reason:'Откат снимает отметку вместе с начислением.'},
        {quote:'Подтвердим после фиксации',reason:'После фиксации повтор не изменит баланс из-за уникального ID.'}
      ]})
    }else if(mode==='learning'){
      answer=review||messages.includes('Цвет товара 6.')?'The code is a positive integer.':'42'
    }else if(mode.startsWith('quality-calc')){
      answer=input.model==='arbiter'?mode==='quality-calc-split'?'{"result":4810}':'{"result":4680}':
        review?(mode==='quality-calc-bare'?'{"verdict":"pass","defects":[]}':'{"result":4680}'):
        mode==='quality-calc-good'?'4680':'4790'
    }else if(mode.startsWith('quality-edit')){
      if(review)answer=mode==='quality-edit-veto'?'{"verdict":"fail","defects":["Измени коэффициент."]}':'{"verdict":"pass","defects":[]}'
      else if(step===0||step===2)tool={name:'read',arguments:JSON.stringify({path:'plan.cjs'})}
      else if(step===1)tool={name:'edit',arguments:JSON.stringify({path:'plan.cjs',oldString:'old',newString:'new'})}
      else if(step===3&&mode==='quality-edit-double')tool={name:'edit',arguments:JSON.stringify({path:'plan.cjs',oldString:'new',newString:'twice'})}
      else answer='Исправил функцию и перечитал файл. Тесты не запускал.'
    }else if(mode.startsWith('quality-read')){
      const count=mode==='quality-read-many'?6:2
      if(review)answer='{"verdict":"pass","defects":[]}'
      else if(step===0||count===6&&step<count||mode==='quality-read-recover'&&step===2&&messages.includes('item-2.txt'))
        tool={name:'read',arguments:JSON.stringify({path:'item-'+(count===6?step+1:step?2:1)+'.txt'})}
      else answer='Сумма '+(count===6?21:3)+'. Все файлы проверены.'
    }else if(mode.startsWith('delivery-')){
      const pass='{"verdict":"pass","defects":[]}'
      if(mode==='delivery-edit'){
        if(!step)answer='Черновик-753. Крыша из меди.'
        else if(step===1)answer='{"verdict":"fail","defects":["Раскрой срок службы."]}'
        else if(!review)answer='Медь долговечна, срок службы зависит от условий.'
        else answer=pass
      }else if(mode==='delivery-checks'){
        if(!review)answer='Одна дверь. Два окна.'
        else if(step===1)answer=pass
        else answer='{"verdict":"pass","defects":[],"checks":[{"id":1,"ok":true,"evidence":"Одна дверь."},{"id":2,"ok":true,"evidence":"Два окна."}]}'
      }else if(mode==='delivery-promise'||mode==='delivery-stall')
        answer=review?pass:step&&mode==='delivery-promise'?'Очередь FIFO выдаёт первый поступивший элемент.':'Подготовлю отчёт и пришлю его.'
      else if(mode==='delivery-bad')answer=review?'{"verdict":"pass","verdict":"fail","defects":["run"]}':'Ответ автора.'
      else if(mode==='delivery-split'){
        const overlap='Ключевые ограничения уже зафиксированы в середине ответа. '
        answer=review?pass:!step?'Старт-270. '+'А'.repeat(9100)+'\nЛОТ-567, итоговый документ ledger.csv уже сохранён.\n'+'Я'.repeat(8800)+'\n'+overlap:overlap+'Финиш-378.'
      }else if(mode==='delivery-follow')answer=review?pass:'Файл относится к рассматриваемому лоту.'
      else answer=review?pass:'Новая тема.'
    }else if(mode.startsWith('restart-report')){
      const writer=mode.startsWith('restart-report-writer')
      if(writer&&!review&&step>=2){step++;return}
      if(!writer&&review&&step===3){step++;return}
      if(review){
        if(writeCut==='judge-running'&&calls.length===3||writeCut==='judge-limit'&&calls.length<=4)return
        if(writeCut==='unavailable'||writeCut==='outage-drift'||writeCut==='transient'&&calls.length===3){
          if(writeCut==='outage-drift')await fs.writeFile(path.join(project,reportName),'{"sum":8}\n')
          res.writeHead(503,{'content-type':'application/json'})
          return res.end('{"error":{"message":"unavailable"}}')
        }
        if(writeCut==='drift')await fs.writeFile(path.join(project,reportName),'{"sum":8}\n')
        answer=writeCut==='malformed'?'{"verdict":"pass","verdict":"fail","defects":[]}':
          reviewerFailed?'{"verdict":"fail","defects":["Итог не подтверждён"]}':'{"verdict":"pass","defects":[]}'
      }
      else if(step===0)tool={name:'read',arguments:JSON.stringify({path:'restart-input.csv'})}
      else if(step===1){
        const output=path.join(project,reportName)
        // Matching bytes on disk cannot substitute for a successful worker receipt.
        if(mode==='restart-report-writer-failed')await fs.writeFile(output,'{"sum":7}\n',{flag:'wx'})
        tool=writeCut==='patch'?{name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: '+output+'\n+'+reportBody.trimEnd()+'\n*** End Patch\n'})}:
          {name:'write',arguments:JSON.stringify({path:output,content:reportBody})}
      }
      else answer='Отчёт сохранён. Итог 7.'
    }else if(mode.startsWith('round-')){
      const file=path.join(project,mode+'.txt')
      const next=messages.includes('Продолжай исходную задачу в этой же сессии')
      if(mode==='round-stale'&&step===1)await fs.writeFile(file,'external change')
      if(mode==='round-network'&&step===1){
        step++
        res.writeHead(503,{'content-type':'application/json'})
        return res.end('{"error":{"message":"temporary unavailability"}}')
      }
      if(mode.startsWith('round-stamp-')){
        const stage=step/2
        if(review)answer='{"verdict":"pass","defects":[]}'
        else if(step===5)answer='Готово. Значение 26.'
        else if(step%2){
          // The native write has completed and the controller has recorded its stamp.
          assert.equal(await fs.readFile(file,'utf8'),stampStages[(step-1)/2]+'\n')
          await changeStamp(file,mode.slice('round-stamp-'.length))
          answer='[ASTRA_CONTINUE] Начало готово. Осталось обновить счётчик.'
        }else if(mode==='round-stamp-patch'){
          const action=stage?'Update File: '+mode+'.txt\n@@\n-'+stampStages[stage-1]:'Add File: '+mode+'.txt'
          tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** '+action+'\n+'+stampStages[stage]+'\n*** End Patch'})}
        }else tool=stage?{name:'edit',arguments:JSON.stringify({path:file,oldString:stampStages[stage-1],newString:stampStages[stage]})}:
          {name:'write',arguments:JSON.stringify({path:file,content:stampStages[0]+'\n'})}
      }
      else if(mode.startsWith('round-fix')){
        if(step===0)tool={name:'write',arguments:JSON.stringify({path:file,content:'alpha\n'})}
        else if(review){
          if(step===2&&mode==='round-fix-stale')await fs.writeFile(file,'external change')
          answer=step===2||mode==='round-fix-veto'?'{"verdict":"fail","defects":["В файле alpha вместо beta"]}':
            '{"verdict":"pass","defects":[],"checks":[{"id":1,"ok":true,"evidence":"beta в файле"},{"id":2,"ok":true,"evidence":"в конце перевод строки"}]}'
        }else if(step===3)tool={name:'read',arguments:JSON.stringify({path:file})}
        else if(step===4)tool={name:'edit',arguments:JSON.stringify({path:mode==='round-fix-out'?path.join(project,'second.txt'):file,oldString:'alpha',newString:'beta'})}
        else answer='Файл сохранён.'
      }
      else if(mode==='round-network'&&!review){
        if(!step)tool={name:'write',arguments:JSON.stringify({path:file,content:'once\n'})}
        else answer='Сохранил файл.'
      }
      else if(mode==='round-printed'&&input.tools?.length)answer='Посмотрю проект.{"name":"Bash","arguments":{"command":"echo NEVER_EXECUTE > unapproved.txt"}}'
      else if(mode.startsWith('round-recheck')&&review&&(mode==='round-recheck-block'||!messages.includes('Охват уточнён')))
        answer='{"verdict":"fail","defects":["Уточни границы проверки"]}'
      else if(mode.startsWith('round-recheck')&&!review&&!input.tools?.length&&messages.includes('Уточни только отчёт'))
        answer='Охват уточнён. Проверена локальная сборка.'
      else if(mode.startsWith('round-proof-')){
        const timed=mode==='round-proof-timeout'
        if(review){
          if(timed)await delay(2400)
          if(mode==='round-proof-changed')await fs.writeFile(path.join(project,'named.txt'),'changed during review')
          answer='{"verdict":"pass","defects":[]}'
        }else if(mode==='round-proof-read'){
          if(step<2)tool={name:'read',arguments:JSON.stringify({path:step?'second.txt':'named.txt'})}
          else if(step===2){step++;return}
          else answer='BLUE RED'
        }else if(!step)tool={name:'glob',arguments:JSON.stringify({pattern:'**/*.txt'})}
        else if(timed&&step===1){step++;return}
        else if(step===(timed?2:1)){
          if(mode!=='round-proof-only')tool={name:'read',arguments:JSON.stringify({path:path.join(project,'named.txt'),...(mode==='round-proof-partial'?{limit:1}:{})})}
          else answer='BLUE'
        }else if(timed&&step===3)tool={name:'read',arguments:JSON.stringify({path:'second.txt'})}
        else{
          if(mode==='round-proof-stale')await fs.writeFile(path.join(project,'named.txt'),'never seen by the worker')
          answer=timed?'BLUE RED':'BLUE'
        }
      }
      else if(mode.startsWith('round-deadline')){
        const create={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: '+mode+'.txt\n+first\n*** End Patch'})}
        if(review){
          if(mode==='round-deadline-review'&&step===2){step++;return}
          answer='{"verdict":"pass","defects":[]}'
        }else if(!step)tool=create
        else if(mode==='round-deadline-review')answer='Файл сохранён.'
        else if(step===1){
          if(mode==='round-deadline-stale')await fs.writeFile(file,'external change')
          step++;return
        }else if(step===2)tool=mode==='round-deadline-replay'?create:
          {name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: '+mode+'.txt\n@@\n-first\n+second\n*** End Patch'})}
        else answer='Файл обновлён.'
      }
      else if(mode==='round-stall'){step++;return}
      else if(mode.startsWith('round-book-timeout')){
        if(review)answer='{"verdict":"pass","defects":[]}'
        else if(mode==='round-book-timeout-mid'&&step===0)
          tool={name:'shell',arguments:JSON.stringify({command:'python3 -I -c "print(42)"',workdir:project})}
        else if(step&&!(step===2&&mode==='round-book-timeout-mid')){
          if(mode==='round-book-timeout-offline')
            await fs.writeFile(path.join(config,'astra-auto-policy.json'),JSON.stringify({...policy,disabledModels:['fixture/judge'],maxChildSeconds:2,maxTaskRequests:72}))
          step++;return
        }
        else{
          const output=messages.match(/Результат-[a-f0-9]{8}\.xlsx/u)?.[0]
          assert(output)
          tool={name:'shell',arguments:JSON.stringify({command:'python3 -I make_copy.py '+output+' '+mode,workdir:project})}
        }
      }
      else if(mode.startsWith('round-book')){
        const output=messages.match(/Результат-[a-f0-9]{8}\.xlsx/u)?.[0]
        if(!output)answer='Нет задания для копии.'
        else if(review){
          if(mode==='round-book-stale')await fs.appendFile(path.join(project,output),'changed')
          answer='{"verdict":"pass","defects":[]}'
        }else if(!step)tool={name:'shell',arguments:JSON.stringify({command:'python3 -I make_copy.py '+output+' '+mode,workdir:project})}
        else answer='Сохранил копию '+output+'.'
      }
      else if(review&&mode==='round-static-veto')answer='{"verdict":"fail","defects":["check again"]}'
      else if(review||messages.includes('Независимая проверка.'))answer='{"verdict":"pass","defects":[]}'
      else if(mode==='round-source'){
        const port=endpoint.address().port
        if(!step)tool={name:'shell',arguments:JSON.stringify({command:"python3 - <<'PY'\nimport urllib.request\nu='http://127.0.0.1:"+port+"/denied'\nwith urllib.request.urlopen(u,timeout=5) as f:\n print(f.status)\nPY",workdir:project})}
        else if(step===1)tool={name:'shell',arguments:JSON.stringify({command:"curl --max-time 5 -LsS -o alternate.html -w '%{http_code} %{size_download}\\n' http://localhost:"+port+"/alt",workdir:project})}
        else if(step===2)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: round-source.txt\n+start\n*** End Patch'})}
        else if(!next)answer='[ASTRA_CONTINUE] Первый источник недоступен. Осталось проверить данные.'
        else if(step===4)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: round-source.txt\n@@\n-start\n+done\n*** End Patch'})}
        else answer='Второй источник рассмотрен. Первый источник недоступен.'
      }
      else if(mode.startsWith('round-ask-')&&step>0)answer='Счётчик сохранён.'
      else if(mode==='round-compact'){
        if(step===1)answer='## Objective\nCARRY_RECEIPT. Проверить файл.\n## Requirements\nNo network.\n## Decisions\nUse native edits.\n## Work State\n### Completed\n- Wrote alpha.\n### Active\n- Edit to beta.\n### Blocked\nNone.\n## Next Move\nFinish.\n## Relevant Files\nround-compact.txt\n## Important Context\nOnly the project.'
        else if(step===0)tool={name:'write',arguments:JSON.stringify({path:file,content:'alpha\n'})}
        else if(!next)answer='[ASTRA_CONTINUE] Начало готово. Осталось исправить файл.'
        else if(step<=3)tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'alpha',newString:'beta'})}
        else answer='Файл сохранён.'
      }
      else if(mode==='round-over'){
        if(!input.tools?.length)answer='[ASTRA_CONTINUE] Счётчик обновлён. Осталось довести до 73.'
        else if(counter===0)tool={name:'write',arguments:JSON.stringify({path:file,content:'step '+(++counter)+'\n'})}
        else if(counter<73)tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'step '+counter,newString:'step '+(++counter)})}
        else answer='Готово. Значение 73.'
      }
      else if(mode==='round-progress'){
        if(step===0)tool={name:'write',arguments:JSON.stringify({path:file,content:'checked-data\n'})}
        else {await delay(6000);answer='Файл сохранён.'}
      }
      else if(mode==='round-read'){
        if(step===0||step===2)tool={name:'read',arguments:JSON.stringify({path:step===0?'first.txt':'second.txt'})}
        else answer=next?'BLUE RED':'[ASTRA_CONTINUE] Первый файл прочитан.'
      }
      else if(mode==='round-plan'||mode==='round-permission'){
        if(step===0)tool={name:'read',arguments:JSON.stringify({path:'input.txt'})}
        else if(mode==='round-permission')answer='Подготовлена основа. Следующий этап — собрать сайт. Подтвердите изменения.'
        else if(step===1)tool={name:'shell',arguments:JSON.stringify({command:'cat fixture-output.txt',workdir:project})}
        else if(!next)answer='Подготовлена основа обновления сайта. **Следующий этап:** перерисовать эмблему и собрать адаптивный сайт.'
        else if(step===3)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: after-plan.html\n+<main>Working page</main>\n*** End Patch'})}
        else answer='Сохранил страницу after-plan.html.'
      }
      else if(mode.startsWith('round-recheck')){
        const command=()=>({name:'shell',arguments:JSON.stringify({command:'NODE_PATH="./node_modules" node check.cjs',workdir:project})})
        if(step===0)tool={name:'read',arguments:JSON.stringify({path:'check.cjs'})}
        else if(step===1)tool=command()
        else if(step===2)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: other/index.html\n+<html><title>Sample</title><body>Rebuilt</body></html>\n*** End Patch'})}
        else if(!next)answer='[ASTRA_CONTINUE] Страница изменена. Осталось проверить результат.'
        else if(step===4)tool=command()
        else if(step===5)tool={name:'shell',arguments:JSON.stringify({command:'node check.cjs --all',workdir:project})}
        else if(step===6)tool={name:'read',arguments:JSON.stringify({path:'other/index.html'})}
        else answer='Сайт собран локально.'
      }
      else if(mode.startsWith('round-rebuild')){
        if(step===0)tool={name:'shell',arguments:JSON.stringify({command:mode==='round-rebuild'?'NODE_PATH="./node_modules" node build.cjs':'node check.cjs',workdir:project})}
        else if(step===1)tool={name:'shell',arguments:JSON.stringify({command:'node check.cjs --all',workdir:project})}
        else if(step===2)tool={name:'read',arguments:JSON.stringify({path:'rebuilt/index.html'})}
        else answer='Сайт пересобран локально.'
      }
      else if(mode.startsWith('round-static')){
        const folder=mode==='round-static'?'good':mode==='round-static-veto'?'again':'broken'
        if(step===0)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: '+folder+'/index.html\n+<html><title>Sample</title><body><a href="'+(folder==='broken'?'absent.html':'page.html')+'">Link</a></body></html>\n*** End Patch'})}
        else if(step===1)tool={name:'shell',arguments:JSON.stringify({command:'node --unhandled-rejections=strict ./check.cjs --all',workdir:project})}
        else if(step===2)tool={name:'read',arguments:JSON.stringify({path:folder+'/index.html',limit:1})}
        else answer='Сайт собран локально.'
      }
      else if(mode==='round-site'){
        if(step===0)tool={name:'read',arguments:JSON.stringify({path:'input.txt'})}
        else if(step===1)tool={name:'shell',arguments:JSON.stringify({command:'sleep 1 && echo native-notice',workdir:project,background:true})}
        else if(!next)answer='[ASTRA_CONTINUE] Материалы собраны. Осталось собрать страницу.'
        else if(!messages.includes('Check-site'))tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: check.html\n+<h1>Check-site</h1>\n*** End Patch'})}
        else answer='Собрана страница check.html.'
      }
      else if(mode==='round-cut-shell'){
        if(step===0)tool={name:'write',arguments:JSON.stringify({path:file,content:'start\n'})}
        else if(step===1)tool={name:'read',arguments:JSON.stringify({path:file})}
        else if(step===2)tool={name:'shell',arguments:'{"command":"echo NEVER_EXECUTE > unapproved.txt'}
        else if(!next)answer='[ASTRA_CONTINUE] Команда не запущена. Осталось исправить файл.'
        else if(step===4)tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'start',newString:'done'})}
        else answer='Файл исправлен.'
      }
      else if(mode.startsWith('round-cut')){
        const name=mode+'.txt'
        if(step===0)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: '+name+'\n+step 1\n*** End Patch'})}
        else if(step===1)tool={name:'read',arguments:JSON.stringify({path:mode==='round-cut-required'?'required.png':'absent.png'})}
        else if(step===2)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: '+name+'\n@@\n-step 1\n+step 2'})}
        else if(!next)answer='[ASTRA_CONTINUE] Правка оборвалась. Осталось исправить файл.'
        else if(mode==='round-cut'&&step===4)tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: '+name+'\n@@\n-step 1\n+step 26\n*** End Patch'})}
        else answer='Готово. Значение 26.'
      }
      else if(mode==='round-loop')answer='[ASTRA_CONTINUE] Ещё один этап.'
      else if(mode==='round-patch'&&step===0)
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: round-patch.txt\n+step 1\n*** End Patch'})}
      else if(mode==='round-length'&&step===1)answer='Проверяю'
      else if(step===0||mode==='round-replay'&&next)
        tool={name:'write',arguments:JSON.stringify({path:file,content:'step 1\n'})}
      else if(!input.tools?.length||!['round-long','round-cap'].includes(mode)&&!next)
        answer='[ASTRA_CONTINUE] Начало готово. Осталось обновить счётчик.'
      else if(mode==='round-patch'&&!messages.includes('step 26'))
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Update File: round-patch.txt\n@@\n-step 1\n+step 26\n*** End Patch'})}
      else if(mode==='round-length'&&!messages.includes('step 26'))
        tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'step 1',newString:'step 26'})}
      else if(['round-long','round-cap'].includes(mode)&&step<27){
        const prev=step-(next?1:0)
        tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'step '+prev,newString:'step '+(prev+1)})}
      }else answer='Готово. Значение 26.'
    }
    else if(mode==='native-recall')answer='Работу по переносу завершили. Проверка 34 прошла.'
    else if(mode==='native-summary')answer='## Objective\nОбновление проекта AMBER-704.\n## Work State\nПеренос завершён.\n## Next Move\nПроверить сборку.'
    else if(mode==='long-summary')answer='## Objective\nПроект «Фонарь».\n## Work State\n11%, 16:40 и ЛК-391.\n## Next Move\nВера отправляет отчёт после сверки.'
    else if(mode==='long-recall')answer='Согласовано 11%, 16:40, ЛК-391. Вера отправляет отчёт после сверки.'
    else if(mode==='long-image')answer=review?'{"verdict":"pass","defects":[]}':'Сведения с первого скриншота.'
    else if(mode==='long-other')answer='Выставка «Снег» состоится 08.02.2027.'
    else if(mode==='recall-denial')answer='Нет, предыдущую историю чата и выполненные действия я здесь не вижу — только текущее сообщение.'
    else if(mode==='recall-answer')answer='Обновили проект AMBER-704. Осталось проверить сборку.'
    else if(mode==='history')answer='[частично выполнено] Файл найден, проверка ещё идёт.'
    else if(mode==='clarify')answer='Не могу подтвердить, что доделал. Пришлите файл.'
    else if(mode==='slow'){
      await delay(11000)
      answer='Slow fixture completed.'
    }else if(mode==='empty'){
      answer=messages.includes('Реши исходную задачу независимо')?'{"result":[]}':'[]'
    }else if(mode.startsWith('creative')){
      if(messages.includes('Независимая проверка.')){
        answer=mode==='creative-veto'&&messages.includes('Оцени проектное решение')?
          '{"verdict":"fail","defects":["inconsistent typography"]}':'{"verdict":"pass","defects":[]}'
      }else if(messages.includes('Этап концепции.'))answer='CONCEPT-ORANGE'
      else if(mode==='creative-screen'&&step===2)tool={name:'read',arguments:JSON.stringify({path:path.join(project,'render.png')})}
      else if(input.tools?.length&&!input.messages.some(m=>m.role==='tool')){
        tool={name:'patch',arguments:JSON.stringify({patchText:'*** Begin Patch\n*** Add File: '+mode+'.html\n+<h1>Orange</h1>\n*** End Patch'})}
      }else answer='RESULT-ORANGE'
    }
    else if(mode==='denied'&&step===0)tool={name:'read',arguments:JSON.stringify({path:path.join(root,'outside.txt')})}
    else if(mode==='denied')answer='[noWrite] Open the project folder first.\n\nDRAFT-KEEP'
    else if(mode==='readOnly'&&step===0)tool={name:'read',arguments:JSON.stringify({path:path.join(project,'calc.py')})}
    else if(mode==='readOnly')answer=review?'{"verdict":"pass","defects":[]}':'value = 2'
    else if(mode==='resumed')answer=review?'{"verdict":"pass","defects":[]}':'Current folder checked.'
    else if(mode==='sheet-index'||mode==='sheet-stale'){
      if(review&&mode==='sheet-stale')await fs.appendFile(path.join(project,'Лоты и цены 2026.xlsx'),'changed')
      answer=review?'{"verdict":"pass","defects":[]}':'Экспериментальный. Лист 2 — Сверка. Скрытых 2.'
    }
    else if(mode==='sheet-context'){
      answer=review?'{"verdict":"pass","defects":[]}':'Реестр за 2026 год. 37 итоговых цен.'
    }else if(mode==='sheet-question')answer='Пришлите, пожалуйста, текущую таблицу или ссылку на неё.'
    else if(mode==='sheet-reference')answer='Вижу прикреплённый файл. Что нужно сделать с ним дальше?'
    else if(mode==='sheet-repeat')answer=review?'{"verdict":"pass","defects":[]}':'Учитываю данные.'
    else if(mode==='attachment')answer=review?'{"verdict":"pass","defects":[]}':'FILE-ALPHA'
    else if((mode==='multistep'||mode==='recover')&&review)answer='{"verdict":"pass","defects":[]}'
    else if(mode==='reviewDown'&&review){res.writeHead(503,{'content-type':'application/json'});return res.end('{"error":{"message":"fixture down"}}')}
    else if(mode==='timeout'&&step>0)return
    else if(mode==='postwrite'&&step>0){res.writeHead(500,{'content-type':'application/json'});return res.end('{"error":{"message":"fixture error"}}')}
    else if(mode==='budget')tool={name:'read',arguments:JSON.stringify({path:path.join(project,'scratch.txt')})}
    else if(mode!=='attachment'&&!review){
      const file=path.join(project,mode==='multistep'?'calc.py':'scratch.txt')
      if(step===0)tool={name:'write',arguments:JSON.stringify({path:file,content:mode==='multistep'?'value = 1\n':'saved\n'})}
      else if(step===1&&mode==='multistep')tool={name:'edit',arguments:JSON.stringify({path:file,oldString:'value = 1',newString:'value = 2'})}
    }
    step++
    const prefix={id:'fixture-'+step,object:'chat.completion.chunk',created:123,model:input.model}
    const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'call-'+step,type:'function',function:tool}]}:{role:'assistant',content:answer}
    const chunks=[{...prefix,choices:[{index:0,delta,finish_reason:null}]},{...prefix,choices:[{index:0,delta:{},finish_reason:mode==='delivery-split'&&step===1?'length':mode.startsWith('round-cut')&&step===3?'length':tool?'tool_calls':mode==='round-length'&&step===2?'length':'stop'}],usage:{prompt_tokens:2,completion_tokens:2,total_tokens:4}}]
    if(mode==='peer-route'&&input.model==='gpt-6.3-astra')chunks[1].usage={prompt_tokens:28,completion_tokens:2,total_tokens:30}
    if(mode==='round-compact'&&step===1)chunks[1].usage={prompt_tokens:94000,completion_tokens:2,total_tokens:94002}
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(chunks.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  async function api(route,body){
    const res=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64')},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000)})
    const raw=await res.text()
    assert(res.ok,route+' '+res.status+' '+raw.slice(0,200))
    return raw?JSON.parse(raw):undefined
  }
  async function prompt(text,files=[],id){
    if(!id)id=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
    await api('/api/session/'+id+'/prompt',{text,files})
    await api('/api/experimental/session/'+id+'/wait',{})
    const ctx=await api('/api/session/'+id+'/context')
    const messages=Array.isArray(ctx)?ctx:ctx.data
    const out=messages.filter(m=>m.type==='assistant').at(-1)?.content.filter(p=>p.type==='text').map(p=>p.text).join('')
    if(typeof out!=='string'){
      const disk=await fs.statfs(root)
      const tail=messages.at(-1)
      console.error('Missing parent reply',mode,step,tail?.type,tail?.outcome,tail?.error?.type,
        'free MiB',Math.floor(disk.bavail*disk.bsize/1048576))
    }
    assert.equal(typeof out,'string','expected parent answer')
    return {out,id}
  }
  const policy={detailedReports:true,localProviders:['fixture'],prefer:['fixture/worker','fixture/judge'],maxRequests:24,maxOutput:1024}
  async function restart(){
    if(host&&host.exitCode===null&&host.signalCode===null){const done=once(host,'exit');host.kill();await done}
    const portHolder=http.createServer(),port=await listen(portHolder);await new Promise(r=>portHolder.close(r))
    host=spawn(bin,['serve','--hostname','127.0.0.1','--port',String(port)],{cwd:project,env,stdio:'ignore'})
    base='http://127.0.0.1:'+port
    for(let i=0;i<100;i++){try{await api('/api/info');break}catch{await delay(100)}}
  }
  async function scenario(name,overrides={}){
    mode=name;step=0
    await restart()
    await fs.writeFile(path.join(config,'astra-auto-policy.json'),JSON.stringify({...policy,...overrides}))
  }
  try{
    await fs.mkdir(config,{recursive:true})
    await fs.cp(path.join(rootSource,plugin),path.join(project,plugin),{recursive:true})
    const modelPort=await listen(endpoint)
    const shipped=JSON.parse(await fs.readFile(path.join(rootSource,'opencode.jsonc'),'utf8'))
    const def={limit:{context:96000,output:8192},capabilities:{tools:true,input:['text'],output:['text']}}
    const provider={package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:'http://127.0.0.1:'+modelPort+'/v1',apiKey:'mock'},models:{worker:{name:'worker',...def},judge:{name:'judge',...def}}}
    // OpenCode exposes patch instead of write on the Sol tool profile.
    const reportWorker=writeCut==='patch'?'gpt-6.2-sol':'worker'
    if(writeCut==='patch'){
      provider.models={[reportWorker]:{name:reportWorker,...def},judge:provider.models.judge}
      policy.prefer=['fixture/'+reportWorker,'fixture/judge']
    }
    shipped.providers={...shipped.providers,fixture:provider}
    shipped.agents['astra-auto'].permissions=['edit','write','read','patch'].map(action=>({action,resource:'*',effect:'allow'}))
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await fs.writeFile(path.join(root,'outside.txt'),'outside-fixture-marker')
    if(landing){
      const variants=['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))
      const author='gpt-6.3-astra',judge='gpt-6.2-sol'
      provider.models=Object.fromEntries([author,judge,'gpt-6.1-sol'].map(name=>[name,{name,...def,variants}]))
      if(!repair)await fs.mkdir(path.join(home,'.agents','skills'),{recursive:true})
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario(landing,{prefer:[],maxOutput:4096,localSiteMaxOutput:12288,maxTaskRequests:72,research:false})
      if(repair){
        const {before,after,defects}=repair
        const brief='Создай продающий лендинг. Продаём персональную установку. Покажи раскрывающийся сценарий. '+
          'Нужна авторская графика. Создай один новый index.html, CSS и JS внутри. Без сети, без shell.'
        const {out}=await prompt(brief)
        if(landing==='landing-repair-stale'){
          assert(calls.length===8||calls.length===9,out)
          assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),'External change')
          assert.match(out,/НЕ ПРИНЯТО/,out)
          console.log('LANDING_REPAIR_STALE_OK later external change is preserved')
          return
        }
        assert.equal(calls.length,10,out)
        assert.deepEqual(calls.map(c=>c.model),[author,author,author,author,author,author,judge,author,author,judge])
        assert.match(calls[0].messages,/Этап концепции\./)
        assert.deepEqual(calls[7].offered,['patch'])
        assert.equal(calls[8].tools,0)
        const request=call=>{
          const users=JSON.parse(call.messages).filter(m=>m.role==='user')
          assert.equal(users.length,1,'expected a fresh child session')
          const content=users[0].content
          return typeof content==='string'?content:content.map(part=>part.text).join('\n')
        }
        const includesFile=(text,source)=>text.includes(source)||text.includes(JSON.stringify(source))
        const correction=request(calls[7])
        assert(includesFile(correction,before),'repair needs the entire original page')
        for(const defect of defects)assert(correction.includes(defect),defect)
        for(const [index,source] of [[6,before],[9,after]]){
          const call=calls[index],review=request(call)
          assert.equal(call.tools,0)
          assert.match(review,/Всего 2,.*Дизайн по разметке.*Техника по коду/s)
          assert(Buffer.byteLength(source)>16384&&Buffer.byteLength(source)<30000)
          assert(includesFile(review,source),'review '+index+' needs the entire current page')
          assert(!includesFile(review,index===6?after:before),'unexpected version in review '+index)
        }
        assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),after)
        assert.doesNotMatch(out,/ASTRA_CONTINUE/)
        if(landing==='landing-repair-veto'){
          assert.match(out,/НЕ ПРИНЯТО/,out)
          assert.doesNotMatch(out,/Astra Auto · выполнено/)
          console.log('LANDING_REPAIR_VETO_OK independent second veto stops after one patch')
        }else{
          assert.match(out,/Astra Auto · выполнено/,out)
          assert.doesNotMatch(out,/НЕ ПРИНЯТО/)
          if(deleteOnly)console.log('LANDING_REPAIR_DELETE_OK removed only the stray closing SVG tag between unchanged lines')
          else console.log('LANDING_REPAIR_OK one patch after veto, full disk snapshots, design and behavior checked again')
        }
        return
      }
      const brief='Создай продающий лендинг. Продаём персональную установку. Не придумывай отзывы, гарантии, контакты, дефицит. '+
        'Примени принципы paper-studio. Покажи раскрывающийся сценарий. Нужен вау-эффект, авторская графика. '+
        'Создай один новый index.html, CSS и JS внутри. Без сети, без shell.'
      const result=await prompt(brief)
      assert.match(result.out,/Astra Auto · выполнено/,result.out)
      assert.match(result.out,/Поиск внешнего руководства отклонён/)
      assert.doesNotMatch(result.out,/ASTRA_CONTINUE|НЕ ПРИНЯТО/)
      assert.equal(calls.length,8)
      assert.match(calls[0].messages,/Этап концепции\./)
      assert(calls[0].model===author&&calls[0].effort==='max')
      assert(calls.slice(1,7).every(c=>c.model===author&&c.effort==='xhigh'))
      assert.deepEqual(calls.map(c=>c.tools>0),[false,true,true,true,true,true,true,false])
      assert.match(calls[1].messages,/320, 390, 768 и 1440 px/)
      assert.match(calls[0].messages,/разные по сути задачи аудитории/)
      assert.match(calls[0].messages,/даже на телефоне должно быть понятно, что покупают/)
      assert.match(calls[1].messages,/Превышай его ради требований и качества/)
      assert.match(calls[1].messages,/порядок Tab/)
      assert.match(calls[1].messages,/первый законченный блок до 1200 токенов/)
      assert.match(calls[3].messages,/external_directory/)
      assert.match(calls[5].messages,/Продолжай исходную задачу в этой же сессии/)
      assert.equal(calls[7].model,judge)
      const proof=reviewData(calls[7])
      assert.match(proof.concept,/PAPER-STUDIO/)
      assert.match(proof.answer,/Поиск внешнего руководства отклонён/)
      assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),readyPage+'\n')
      assert.deepEqual(proof.observedFiles.map(f=>[f.path,f.text]),[['index.html',readyPage+'\n']])
      console.log('LANDING_CONTINUE_OK Max concept, xhigh implementation, denied optional glob, create, resume, update, independent disk review')
      return
    }
    if(bundle?.startsWith('copy')){
      const python=process.env.ASTRA_FILES_PYTHON
      assert(python)
      const binDir=path.join(config,'astra-xlsx-venv','bin')
      await fs.mkdir(binDir,{recursive:true})
      await fs.symlink(python,path.join(binDir,'python'))
      const script=path.join(project,plugin,'xlsx.py')
      const original=await fs.readFile(script,'utf8')
      const anchor='            book.save(output)'
      assert(original.includes(anchor))
      const staged=bundle==='copy-full'?'buf.getvalue()':'buf.getvalue()[:37]'
      await fs.writeFile(script,original.replace(anchor,[
        '            import time',
        '            pid = os.getppid()',
        '            buf = io.BytesIO()',
        '            book.save(buf)',
        '            output.write('+staged+')',
        '            output.flush()',
        '            os.fsync(output.fileno())',
        '            for i in range(600):',
        '                if os.getppid() != pid: sys.exit(0)',
        '                time.sleep(0.05)'
      ].join('\n')))
      const runPy=code=>require('node:child_process').execFileSync(python,['-I','-c','import openpyxl; '+code],{cwd:project})
      runPy('b=openpyxl.Workbook(); s=b.active; s.title="Лоты"; [s.append(row) for row in [["ID","Сумма"],["A",7],["A",99],["B",8],["Итого","=SUM(B2:B4)"]]]; b.create_sheet("Архив").sheet_state="hidden"; b.save("input.xlsx")')
      const source=path.join(project,'input.xlsx'),output=path.join(project,'result.xlsx')
      const input=await fs.readFile(source)
      await scenario('bundle-'+bundle,{maxOutput:4096,research:false})
      const {id}=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data
      const session='/api/session/'+id
      const report=async()=>(await api(session+'/context')).data
      const summary=async()=>(await report()).flatMap(m=>m.type==='assistant'?m.content.filter(p=>p.type==='text').map(p=>p.text):[]).join('\n')
      await api(session+'/prompt',{text:'Очисти Excel input.xlsx на листе Лоты от дублей по ID, оставь первое вхождение и порядок, пересчитай диапазон SUM в строке Итого. Сохрани остальные листы и видимость. Только новая книга result.xlsx, исходник не менять. Без сети.'})
      let tmp
      for(let i=0;i<130;i++){
        const folder=(await fs.readdir(project)).find(s=>s.startsWith('.astra-xlsx-'))
        if(folder){
          tmp=path.join(project,folder,'result.xlsx')
          if((await fs.stat(tmp).catch(()=>null))?.size>=37)break
        }
        if(i>10&&await summary())break
        await delay(80)
      }
      assert(tmp,await summary())
      const partial=await fs.stat(tmp,{bigint:true})
      assert.equal(calls.length,0)
      const exited=once(host,'exit')
      host.kill('SIGKILL')
      await exited
      await fs.writeFile(script,original)
      if(bundle==='copy-source')await fs.appendFile(source,'changed')
      if(bundle==='copy-occupied')await fs.writeFile(output,'external')
      await restart()
      await api('/api/agent')
      for(let i=0;i<150&&!await summary();i++)await delay(80)
      const text=await summary()
      assert.equal((await report()).filter(m=>m.type==='user').length,1)
      if(bundle==='copy-source'||bundle==='copy-occupied'){
        assert.match(text,/НЕ ПРИНЯТО/)
        assert.equal(calls.length,0)
        if(bundle==='copy-occupied')assert.equal(await fs.readFile(output,'utf8'),'external')
        else assert(!await fs.stat(output).catch(()=>null))
      }else{
        assert.match(text,/выполнено после перезапуска/,text)
        assert.deepEqual(await fs.readFile(source),input)
        assert.equal(calls.length,1)
        assert.equal(calls[0].tools,0)
        if(bundle==='copy-full')assert.equal((await fs.stat(output,{bigint:true})).ino,partial.ino)
        assert(!(await fs.readdir(project)).some(s=>s.startsWith('.astra-xlsx-')))
        runPy('b=openpyxl.load_workbook("result.xlsx"); assert b.sheetnames==["Лоты","Архив"] and b["Архив"].sheet_state=="hidden" and list(b.active.values)==[("ID","Сумма"),("A",7),("B",8),("Итого","=SUM(B2:B3)")]')
      }
      const n=calls.length
      await restart()
      await api('/api/agent')
      await delay(500)
      assert.equal(calls.length,n)
      console.log('RESTART_BUNDLE_OK',bundle,n)
      return
    }
    if(bundle){
      const book=bundle.startsWith('xlsx'),split=['site-next','site-probe'].includes(bundle)
      const file=path.join(project,plugin,'index.ts')
      const before=await fs.readFile(file,'utf8')
      const anchor='await file.writeFile(raw.subarray(offset))'
      assert.equal(before.split(anchor).length,2)
      const target=book?'sales.xlsx':'style.css'
      const delayWrite='if(part.name==="'+target+'"){await file.writeFile(raw.subarray(offset,17));await file.sync();await new Promise(resolve=>setTimeout(resolve,30000));signal.throwIfAborted()}else '+anchor
      await fs.writeFile(file,before.replace(anchor,delayWrite))
      if(book){
        assert(process.env.ASTRA_FILES_PYTHON)
        env.ASTRA_FILES_PYTHON=process.env.ASTRA_FILES_PYTHON
      }else{
        const author={name:'gpt-6.3-astra',...def,variants:[{id:'max',settings:{reasoningEffort:'max'}}]}
        provider.models={[author.name]:author,'gpt-6.2-sol':{name:'gpt-6.2-sol',...def},judge:provider.models.judge}
        policy.prefer=['fixture/gpt-6.2-sol','fixture/judge']
        await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      }
      await scenario('bundle-'+bundle,{maxOutput:4096,research:false,...(bundle==='site-timeout'?{maxReviewSeconds:2}:{})})
      const {id}=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data
      const session='/api/session/'+id
      const report=async()=>(await api(session+'/context')).data
      const summary=async()=>(await report()).flatMap(m=>m.type==='assistant'?m.content.filter(p=>p.type==='text').map(p=>p.text):[]).join('\n')
      const cut=path.join(project,target),html=path.join(project,'index.html'),js=path.join(project,'app.js')
      await api(session+'/prompt',{text:book?'Создай файл sales.xlsx с колонками ID, сумма и двумя строками A 7 и B 8.':
        'Создай на диске рабочий сайт для кафе. Три новых файла index.html, style.css и app.js. Заголовок «Маяк», кнопка меняет число с 0 на 1. Без shell, сети. Нужна проверка.'})
      for(let i=0;i<130;i++){
        if((await fs.stat(cut).catch(()=>null))?.size===17)break
        if(i>10&&await summary())break
        await delay(80)
      }
      const debug=async()=>JSON.stringify([await summary(),calls.map(c=>[c.model,c.tools])])
      assert.equal((await fs.stat(cut).catch(()=>null))?.size,17,await debug())
      const partial=await fs.readFile(cut),st=await fs.stat(cut,{bigint:true})
      const first=book?undefined:await fs.stat(html,{bigint:true})
      if(!book)assert(!await fs.stat(js).catch(()=>null))
      const checkpoint=calls.length
      if(bundle.endsWith('cancel')){
        await api(session+'/interrupt',{})
        await api('/api/experimental/session/'+id+'/wait',{})
      }
      const exited=once(host,'exit')
      host.kill(bundle.endsWith('shutdown')?'SIGTERM':'SIGKILL')
      await exited
      let recovery=before
      if(bundle.endsWith('double'))recovery=before.replace(anchor,'if(offset===17){await file.writeFile(raw.subarray(17,23));await file.sync();await new Promise(resolve=>setTimeout(resolve,30000));signal.throwIfAborted()}else '+anchor)
      if(bundle==='site-saved')recovery=before.replace('review=await verify(reviewer,false)','review=await verify(reviewer,false);await new Promise(resolve=>setTimeout(resolve,30000))')
      await fs.writeFile(file,recovery)
      if(bundle.endsWith('prefix'))await fs.writeFile(cut,'not ours')
      if(bundle==='site-first')await fs.appendFile(html,'edited')
      if(bundle==='site-occupied')await fs.writeFile(js,'already here')
      if(bundle==='xlsx-stage'){
        const stage=(await fs.readdir(project)).find(s=>s.startsWith('.astra-xlsx-'))
        await fs.appendFile(path.join(project,stage,'result.xlsx'),'not approved')
      }
      const protectedBytes=await fs.readFile(cut)
      await restart()
      await api('/api/agent')
      if(bundle.endsWith('double')||bundle==='site-saved'){
        if(bundle==='site-saved'){
          for(let i=0;i<180&&calls.length===checkpoint;i++)await delay(60)
          assert.equal(calls.length,checkpoint+1)
          await delay(450)
        }else{
          for(let i=0;i<180&&(await fs.stat(cut)).size!==23;i++)await delay(60)
          assert.equal((await fs.stat(cut)).size,23)
        }
        const stopped=once(host,'exit')
        host.kill('SIGKILL')
        await stopped
        await fs.writeFile(file,before)
        await restart()
        await api('/api/agent')
      }
      const cancel=bundle.endsWith('cancel')
      if(cancel)await delay(850)
      else for(let i=0;i<150&&!await summary();i++)await delay(80)
      const text=await summary()
      assert.equal((await report()).filter(m=>m.type==='user').length,1)
      if(cancel||/prefix|first|occupied|stage/.test(bundle)){
        if(!cancel)assert.match(text,/НЕ ПРИНЯТО/,await debug())
        assert.equal(calls.length,checkpoint)
        assert.deepEqual(await fs.readFile(cut),protectedBytes)
        if(bundle==='site-occupied')assert.equal(await fs.readFile(js,'utf8'),'already here')
      }else{
        assert.match(text,bundle==='site-veto'?/НЕ ПРИНЯТО/:/выполнено после перезапуска/,await debug())
        assert.equal((await fs.stat(cut,{bigint:true})).ino,st.ino)
        assert.deepEqual((await fs.readFile(cut)).subarray(0,17),partial)
        if(book){
          assert.equal(calls.length,checkpoint)
          require('node:child_process').execFileSync(env.ASTRA_FILES_PYTHON,['-I','-c','import openpyxl,sys; b=openpyxl.load_workbook(sys.argv[1]); assert list(b.active.values)==[("ID","сумма"),("A",7),("B",8)]',cut])
          assert(!(await fs.readdir(project)).some(s=>s.startsWith('.astra-xlsx-')))
        }else{
          assert.equal((await fs.stat(html,{bigint:true})).mtimeNs,first.mtimeNs)
          for(const [name,body] of Object.entries(siteData))assert.equal((await fs.readFile(path.join(project,name),'utf8')).trimEnd(),body)
          assert.equal(calls.length,checkpoint+(split||bundle==='site-timeout'?2:1),await debug())
          assert.equal(calls.at(-1).tools,0)
          assert(calls.at(-1).messages.includes('Маяк'))
          const last=JSON.parse(calls.at(-1).messages).findLast(m=>m.role==='user')
          const prompt=typeof last.content==='string'?last.content:last.content.map(p=>p.text??'').join('')
          const meta=JSON.parse(prompt.split('\n')[1])
          assert.equal(meta.controllerChecks.shellCalls,0)
          assert.equal(meta.controllerChecks.networkTools,0)
          assert.deepEqual(meta.controllerChecks.verifiedNewFiles,Object.keys(siteData))
          assert.equal(meta.steps.at(-1).mode,'Add File')
          assert.equal(meta.steps.at(-1).hashesMatch,true)
          if(split)assert.deepEqual(meta.steps.at(-1).additionalFiles,['app.js'])
          if(bundle==='site-probe')assert.equal(meta.steps[0].status,'not found before create')
          if(split)assert.equal(calls.at(-2).tools,0)
        }
      }
      const after=calls.length,mtime=(await fs.stat(cut,{bigint:true})).mtimeNs
      await restart()
      await api('/api/agent')
      await delay(550)
      assert.equal(calls.length,after)
      assert.equal((await fs.stat(cut,{bigint:true})).mtimeNs,mtime)
      console.log('RESTART_BUNDLE_OK',bundle,checkpoint,'+',after-checkpoint)
      return
    }
    if(writeCut||['--restart-review','--restart-review-stale','--restart-writer','--restart-writer-failed','--restart-writer-stale-source'].some(flag=>process.argv.includes(flag))){
      if(writeCut){
        // Split just the physical write in this isolated copy. The restart,
        // persisted tool input, controller journal and recovery are real.
        const file=path.join(project,plugin,'index.ts')
        const js=await fs.readFile(file,'utf8')
        const anchor='await file.writeFile(bytes)'
        assert.equal(js.split(anchor).length,2)
        let instrumented=js.replace(anchor,
          'await file.writeFile(bytes.subarray(0,'+cutOffset+')); await file.sync(); await new Promise(resolve=>setTimeout(resolve,30000)); call.signal.throwIfAborted(); await file.writeFile(bytes.subarray('+cutOffset+'))')
        if(secondWrite){
          const append='await file.writeFile(bytes.subarray(offset))'
          assert.equal(js.split(append).length,2)
          instrumented=instrumented.replace(append,
            'await file.writeFile(bytes.subarray(offset,'+(writeCut==='double-full'?'bytes.length':'offset+2')+')); await file.sync(); await new Promise(resolve=>setTimeout(resolve,30000)); signal.throwIfAborted()')
        }
        if(secondReview&&!twoReviews){
          const verdict='verdict=result.answer\n        reviewID=result.id'
          assert.equal(js.split(verdict).length,2)
          instrumented=instrumented.replace(verdict,verdict+'\n        await new Promise(resolve=>setTimeout(resolve,30000))')
        }
        await fs.writeFile(file,instrumented)
      }
      const staleSource=writeCut==='source'||process.argv.includes('--restart-writer-stale-source')
      const stale=staleSource||['prefix','overlong','replaced','link','symlink','deleted','deny','deny-read','policy','double-source','double-rollback'].includes(writeCut)||process.argv.includes('--restart-review-stale')
      const failed=process.argv.includes('--restart-writer-failed')
      const writer=!!writeCut||failed||staleSource||process.argv.includes('--restart-writer')
      const source=path.join(project,'restart-input.csv')
      await fs.writeFile(source,'value\n3\n4\n')
      const sourceBefore=await fs.stat(source,{bigint:true})
      await scenario(writer?'restart-report-writer'+(failed?'-failed':''):'restart-report')
      const {id}=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data
      const session='/api/session/'+id
      function turnReceipt(){
        const {DatabaseSync}=require('node:sqlite')
        const db=new DatabaseSync(path.join(env.XDG_DATA_HOME,'opencode','opencode.db'),{readOnly:true})
        try{
          return JSON.parse(db.prepare('SELECT value FROM kv WHERE key LIKE ?').get('%/turn/'+id+'/%').value)
        }finally{db.close()}
      }
      await api(session+'/prompt',{text:'Прочитай restart-input.csv. Создай в корне только '+reportName+', исходники не меняй. Суммируй значения. Без shell и сети. Нужна независимая рецензия.'})
      const beforeCalls=writeCut?2:writer?3:4
      const result=path.join(project,reportName)
      if(writeCut){
        for(let i=0;i<180&&calls.length<=2;i++){
          if((await fs.stat(result).catch(()=>null))?.size===cutOffset){await delay(120);break}
          await delay(50)
        }
      }
      for(let i=0;i<200&&calls.length<beforeCalls;i++)await delay(60)
      if(writeCut&&calls.length!==beforeCalls){
        const history=(await api('/api/session/'+turnReceipt().checkpoint.worker+'/context')).data
        console.error('Unexpected worker result',history.flatMap(m=>m.type==='assistant'?
          m.content.filter(p=>p.type==='tool').map(p=>[p.name,p.state.status,p.state.error?.message]):[]))
      }
      assert.equal(calls.length,beforeCalls,JSON.stringify((await api(session+'/context')).data.flatMap(m=>
        m.type==='assistant'?m.content.filter(p=>p.type==='text').map(p=>p.text):[])))
      assert.equal(calls.at(-1).model,writer?reportWorker:'judge')
      const before=await fs.stat(result,{bigint:true})
      if(writeCut)assert.deepEqual(await fs.readFile(result),Buffer.from(reportBody).subarray(0,cutOffset))
      if(writer){
        const {checkpoint}=turnReceipt()
        assert.equal(checkpoint.stage,'execution')
        assert.equal(checkpoint.ready,false)
        const history=(await api('/api/session/'+checkpoint.worker+'/context')).data
        const receipts=history.filter(m=>m.type==='assistant').flatMap(m=>m.content.filter(p=>p.type==='tool'&&p.name!=='read'))
        assert.equal(receipts.length,1)
        assert.equal(receipts[0].state.status,writeCut?'running':failed?'error':'completed',JSON.stringify(receipts[0].state.error))
        if(writeCut)assert.deepEqual(checkpoint.files,[])
        assert.equal(history.some(m=>m.type==='assistant'&&m.finish==='stop'),false)
      }
      if(writeCut==='cancel'){
        assert((await api(session+'/interrupt',{})).interrupted)
        await api('/api/experimental/session/'+id+'/wait',{})
        await delay(400)
      }
      const done=once(host,'exit')
      host.kill(writeCut==='shutdown'?'SIGTERM':'SIGKILL')
      await done
      if(staleSource)await fs.writeFile(source,'value\n3\n5\n')
      else if(writeCut==='prefix')await fs.writeFile(result,'{"bad')
      else if(writeCut==='replaced'){await fs.rename(result,result+'.old');await fs.writeFile(result,reportBody)}
      else if(writeCut==='link')await fs.link(result,result+'.link')
      else if(writeCut==='symlink'){await fs.rename(result,result+'.old');await fs.symlink(result+'.old',result)}
      else if(writeCut==='overlong')await fs.writeFile(result,reportBody+'-other')
      else if(writeCut==='deleted')await fs.rename(result,result+'.old')
      else if(writeCut==='policy')await fs.writeFile(path.join(config,'astra-auto-policy.json'),JSON.stringify({...policy,maxRequests:8}))
      else if(writeCut==='deny'||writeCut==='deny-read'){
        shipped.agents['astra-auto'].permissions.push({action:writeCut==='deny'?'edit':'read',resource:'*',effect:'deny'})
        await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      }
      else if(stale&&!secondWrite)await fs.writeFile(result,'{"sum":8}\n')
      let protectedBytes=stale&&writeCut?await fs.readFile(result).catch(()=>null):null
      await restart()
      await api('/api/agent')
      let secondStat
      if(secondWrite||secondReview){
        const n=secondReview||writeCut==='double-full'?Buffer.byteLength(reportBody):cutOffset+2
        for(let i=0;i<160;i++){
          if((await fs.stat(result)).size===n&&calls.length===(secondReview?3:2))break
          await delay(50)
        }
        assert.deepEqual(await fs.readFile(result),Buffer.from(reportBody).subarray(0,n))
        assert.equal(calls.length,secondReview?3:2)
        if(secondReview&&!twoReviews){
          const {DatabaseSync}=require('node:sqlite')
          const db=new DatabaseSync(path.join(env.XDG_DATA_HOME,'opencode','opencode.db'),{readOnly:true})
          try{
            const archived=db.prepare("SELECT COUNT(*) AS n FROM session_v2 WHERE metadata LIKE ? AND metadata LIKE ? AND time_archived IS NOT NULL")
            for(let i=0;i<120&&!archived.get('%'+id+'%','%review%').n;i++)await delay(50)
            assert.equal(archived.get('%'+id+'%','%review%').n,1)
          }finally{db.close()}
        }
        secondStat=await fs.stat(result,{bigint:true})
        if(writeCut==='double-cancel'){
          assert((await api(session+'/interrupt',{})).interrupted)
          await api('/api/experimental/session/'+id+'/wait',{})
          await delay(300)
        }
        const exited=once(host,'exit')
        host.kill(writeCut==='double-shutdown'?'SIGTERM':'SIGKILL')
        await exited
        // The new process runs the actual plugin, without any injected delay.
        await fs.copyFile(path.join(rootSource,plugin,'index.ts'),path.join(project,plugin,'index.ts'))
        if(writeCut==='double-source')await fs.writeFile(source,'value\n3\n6\n')
        if(writeCut==='double-rollback')await fs.truncate(result,2)
        if(writeCut==='judge-stale')await fs.writeFile(result,'{"sum":8}\n')
        if(writeCut==='judge-short')await fs.truncate(result,cutOffset)
        protectedBytes=await fs.readFile(result)
        await restart()
        await api('/api/agent')
        if(writeCut==='judge-limit'){
          for(let i=0;i<120&&calls.length<4;i++)await delay(60)
          assert.equal(calls.length,4)
          const killed=once(host,'exit')
          host.kill('SIGKILL')
          await killed
          await restart()
          await api('/api/agent')
        }
      }
      let context
      if(failed||writeCut==='cancel'||writeCut==='double-cancel'){
        await delay(800)
        context=(await api(session+'/context')).data
        assert.equal(context.filter(m=>m.type==='user').length,1)
        assert.equal(context.some(m=>m.type==='assistant'&&m.content.some(p=>p.type==='text'&&p.text.includes('выполнено после перезапуска'))),false)
        assert.equal(calls.length,beforeCalls)
        assert.equal((await fs.stat(result,{bigint:true})).mtimeNs,(secondStat??before).mtimeNs)
        assert.equal(await fs.readFile(result,'utf8'),failed?reportBody:reportBody.slice(0,secondStat?cutOffset+2:cutOffset))
        console.log(failed?'RESTART_WRITER_FAILED_OK':'RESTART_CANCEL_OK','no review or second write')
        return
      }
      const changedDuringReview=['drift','judge-stale','judge-short','outage-drift'].includes(writeCut)
      const expected=reviewerFailed?'НЕ ПРИНЯТО':stale||changedDuringReview?'Автопроверка после перезапуска остановлена':'выполнено после перезапуска'
      const showsOutcome=messages=>messages.some(m=>m.type==='assistant'&&m.content.some(p=>p.type==='text'&&p.text.includes(expected)))
      for(let i=0;i<150;i++){
        context=(await api(session+'/context')).data
        if(showsOutcome(context))break
        await delay(80)
      }
      assert.equal(context.filter(m=>m.type==='user').length,1)
      const summary=JSON.stringify(context.map(m=>[m.type,m.outcome,m.error?.type,
        m.type==='assistant'&&m.content.filter(p=>p.type==='text').map(p=>p.text)]))
      if(!showsOutcome(context)&&writeCut){
        const history=(await api('/api/session/'+turnReceipt().checkpoint.worker+'/context')).data
        console.error('Interrupted call',history.flatMap(m=>m.type==='assistant'?
          m.content.filter(p=>p.type==='tool').map(p=>[p.name,p.state.status,p.state.error,m.error]):[]),turnReceipt().state)
      }
      assert(showsOutcome(context),summary)
      if(stale){
        assert.equal(calls.length,beforeCalls)
        if(writeCut){
          assert.deepEqual(await fs.readFile(result).catch(()=>null),protectedBytes)
          assert.notEqual(turnReceipt().state,'accepted')
          console.log('RESTART_WRITING_STOP_OK',writeCut)
          return
        }
        assert.equal(await fs.readFile(result,'utf8'),staleSource?'{"sum":7}\n':'{"sum":8}\n')
        if(staleSource){
          assert.equal(await fs.readFile(source,'utf8'),'value\n3\n5\n')
          assert.equal((await fs.stat(result,{bigint:true})).mtimeNs,before.mtimeNs)
        }
        console.log((staleSource?'RESTART_WRITER_STALE_SOURCE_OK':'RESTART_STALE_OK')+' changed data is preserved and no reviewer is called')
        return
      }
      const expectedCalls=beforeCalls+(twoReviews?2:1)
      assert.deepEqual(calls.map(c=>c.model),[reportWorker,reportWorker,...(writeCut?[]:['worker']),...(writer&&!twoReviews?[]:['judge']),'judge'],summary)
      if(twoReviews){
        assert.equal(calls.at(-2).tools,0)
        assert.equal(calls.at(-2).messages,calls.at(-1).messages)
      }
      const review=calls.at(-1)
      assert.equal(review.tools,0)
      const accepted=turnReceipt()
      if(changedDuringReview||reviewerFailed){
        assert.notEqual(accepted.state,'accepted')
        assert.equal(accepted.requests,expectedCalls)
        if(writeCut==='unavailable')assert.match(summary,/HTTP 503/)
        assert.equal(await fs.readFile(result,'utf8'),writeCut==='judge-short'?reportBody.slice(0,cutOffset):changedDuringReview?'{"sum":8}\n':reportBody)
        assert.doesNotMatch(summary,/выполнено после перезапуска/)
        assert.doesNotMatch(summary,/CONTROLLER_ERROR/)
        await restart()
        await api('/api/agent')
        await delay(500)
        assert.equal(calls.length,expectedCalls)
        console.log('RESTART_WRITING_NO_ACCEPT_OK',writeCut)
        return
      }
      assert.equal(accepted.state,'accepted')
      assert.equal(accepted.recovery.restart,true)
      assert.equal(accepted.checkpoint.mutations,1)
      assert.equal(accepted.requests,expectedCalls)
      if(secondReview)assert.equal(accepted.recovery.requests,expectedCalls-2)
      if(writer){
        const request=JSON.parse(review.messages).findLast(m=>m.role==='user')
        const content=typeof request.content==='string'?request.content:request.content.map(part=>part.text??'').join('\n')
        const packet=JSON.parse(content.trimEnd().split('\n').at(-1))
        assert.deepEqual(packet.observedFiles.map(({path,text})=>({path,text})),[{path:reportName,text:reportBody}])
        assert.deepEqual(packet.sourceFiles.map(({path,text})=>({path,text})),[{path:'restart-input.csv',text:'value\n3\n4\n'}])
        assert.deepEqual(packet.steps.flatMap(step=>step.operations.map(op=>op.tool)),writeCut?['read']:['read','write'])
        if(writeCut){
          assert.equal(packet.controllerVerifiedAfterRestart,reportName)
          assert.equal(accepted.recovery.appendedBytes,Buffer.byteLength(reportBody)-cutOffset)
          assert.equal(accepted.checkpoint.files.length,1)
          if(writeCut==='shutdown'){
            assert.equal(accepted.tokenBill.complete,true)
            assert.equal(accepted.tokenBill.rows.reduce((sum,r)=>sum+r.tokens,0),12)
          }
        }
      }
      const restored=await fs.stat(result,{bigint:true})
      if(secondReview||writeCut==='double-full')assert.equal(restored.mtimeNs,secondStat.mtimeNs)
      if(!writeCut||writeCut==='full')assert.equal(restored.mtimeNs,before.mtimeNs)
      assert.equal(restored.ino,before.ino)
      assert.equal(await fs.readFile(result,'utf8'),reportBody)
      assert.equal((await fs.stat(source,{bigint:true})).mtimeNs,sourceBefore.mtimeNs)
      assert.equal(await fs.readFile(source,'utf8'),'value\n3\n4\n')
      await restart()
      await api('/api/agent')
      await delay(500)
      assert.equal(calls.length,expectedCalls,'a second restart cannot re-run the review')
      console.log((writeCut?'RESTART_WRITING_OK '+writeCut:writer?'RESTART_WRITER_OK':'RESTART_REVIEW_OK')+' restart, one user turn, one write, review only, no duplicate attempt')
      return
    }
    async function checkPatchDeadline(){
      const worker='gpt-6.2-sol'
      shipped.providers.fixture={...provider,package:'@opencode/ai/providers/openai/responses',
        models:{[worker]:{name:worker,...def},judge:provider.models.judge}}
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('round-framing-fixed',{maxChildSeconds:4,maxTaskRequests:72,prefer:['fixture/'+worker,'fixture/judge']})
      for(const partial of [false,true]){
        mode=partial?'round-framing-partial':'round-framing-fixed';step=0
        const files=[mode+'-a.txt',mode+'-b.txt']
        for(const file of files)await fs.writeFile(path.join(project,file),'0\n')
        const start=calls.length
        const result=await prompt('Исправь счётчики в файлах '+files.join(', ')+'. Доведи их до 6 и 2 соответственно. Проверь результат.')
        const flow=calls.slice(start)
        const {DatabaseSync}=require('node:sqlite')
        const db=new DatabaseSync(path.join(env.XDG_DATA_HOME,'opencode','opencode.db'),{readOnly:true})
        let child
        try{
          const row=db.prepare('SELECT value FROM kv WHERE key LIKE ?').get('%/turn/'+result.id+'/%')
          child=JSON.parse(row.value).checkpoint.worker
        }finally{db.close()}
        const history=(await api('/api/session/'+child+'/context')).data
        const patches=history.filter(m=>m.type==='assistant').flatMap(m=>m.content
          .filter(t=>t.type==='tool'&&t.name==='patch').map(t=>({finish:m.finish,...t.state})))
        const errors=patches.filter(t=>t.status==='error')
        assert.deepEqual(errors.map(t=>[t.finish,t.error.type,t.error.message]),files.map(()=>[
          'length','tool.execution',"patch verification failed: The last line of the patch must be '*** End Patch'"
        ]),result.out)
        assert.deepEqual(errors.map(t=>t.input.patchText.split('\n')[1]),files.map(name=>'*** Update File: '+name))
        const applied=patches.filter(t=>t.status==='completed').map(t=>t.input.patchText)
        assert.equal(applied.length,partial?7:8,result.out)
        assert.equal(new Set(applied).size,applied.length,'no repeated patch after the deadline')
        assert.deepEqual(await Promise.all(files.map(name=>fs.readFile(path.join(project,name),'utf8'))),
          ['6\n',partial?'1\n':'2\n'])
        if(partial){
          assert.equal(flow.length,10,result.out)
          assert(flow.every(c=>c.model===worker))
          assert.doesNotMatch(result.out,/· выполнено/)
          assert.match(result.out,/тайм-аут|оборванная правка/iu,result.out)
        }else{
          assert.match(result.out,/Astra Auto · выполнено/,result.out)
          assert.equal(flow.length,13)
          assert.match(flow[10].messages,/тайм-аут/iu)
          assert.equal(flow.at(-1).model,'judge')
          assert.deepEqual(reviewData(flow.at(-1)).steps.map(s=>[!!s.timeout,s.operations.length]),[[true,7],[false,1]])
          assert.equal((await api('/api/session/'+result.id+'/context')).data.filter(m=>m.type==='user').length,1)
        }
      }
      shipped.providers.fixture=provider
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      console.log('PATCH_DEADLINE_OK two native framing errors, seven writes, resume once only after both targets are repaired')
    }
    if(process.argv.includes('--patch-deadline'))return await checkPatchDeadline()
    async function checkNativeRecall(){
      await scenario('native-recall',{research:false})
      const question='видишь что выше в чате делали?'
      const before=calls.length
      const empty=await prompt(question)
      assert.match(empty.out,/NO_HISTORY/)
      assert.match((await prompt(question,[],empty.id)).out,/NO_HISTORY/)
      assert.equal(calls.length,before)
      const id=(await api('/api/session',{agent:'build',model:{providerID:'fixture',id:'worker'},location:{directory:project},title:'Old chat'})).data.id
      const route='/api/session/'+id
      await prompt('Назови результат переноса.',[],id)
      mode='native-summary'
      await api(route+'/compact',{})
      await api('/api/experimental/session/'+id+'/wait',{})
      const window=(await api(route+'/context')).data
      assert(window.some(m=>m.type==='compaction'&&m.status==='completed'&&m.summary.includes('AMBER-704')))
      await api(route+'/agent',{agent:'astra-auto'})
      await api(route+'/model',{model:{providerID:'astra-auto',id:'auto'}})
      mode='recall-denial'
      const first=calls.length
      const denied=await prompt(question,[],id)
      assert.doesNotMatch(denied.out,/· выполнено/)
      assert.equal(calls.length-first,2)
      assert(calls.slice(first).every(c=>c.tools===0&&c.messages.includes('AMBER-704')))
      mode='recall-answer'
      const recovered=await prompt('На чём мы остановились?',[],id)
      assert.match(recovered.out,/AMBER-704/)
      assert.equal(calls.at(-1).tools,0)
      assert(calls.at(-1).messages.includes('AMBER-704'))
      await prompt('Новая задача: как перевести слово door?',[],id)
      assert(!calls.at(-1).messages.includes('AMBER-704'))
      console.log('NATIVE_RECALL_OK native compaction, agent switch, no tools, bounded denial repair and fresh task isolation')
    }
    if(process.argv.includes('--native-recall'))return await checkNativeRecall()
    if(process.argv.includes('--local-image-compaction')){
      for(const row of Object.values(provider.models))row.capabilities={...row.capabilities,input:['text','image']}
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('long-image',{research:false})
      const png='iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nO3NMQ0AAAgDsOlBMWI5UMFB0qR/M12nIhAIBAKBQCAQCL4EC04r+FutZ+qpAAAAAElFTkSuQmCC'
      const session=await prompt('Посмотри скриншот кнопки для проекта «Кадр». Ответь только по изображению.',
        [{uri:'data:image/png;base64,'+png,name:'compact.png'}])
      assert.match(session.out,/Astra Auto · выполнено/)
      const route='/api/session/'+session.id,baseline=calls.length
      const compact=async()=>{
        await api(route+'/compact',{})
        await api('/api/experimental/session/'+session.id+'/wait',{})
        const window=(await api(route+'/context')).data
        const saved=window.findLast(m=>m.type==='compaction')
        assert.equal(saved?.status,'completed',saved?.error?.message)
        assert(saved.metadata.astraTaskV1.includes(png))
      }
      await compact()
      assert.equal(calls.length,baseline,'local compaction must not use a model')
      await restart()
      const recalled=await prompt('На первом скриншоте какая надпись у кнопки?',[],session.id)
      assert.match(recalled.out,/Сведения с первого скриншота/)
      assert(calls.slice(baseline).length&&calls.slice(baseline).every(c=>c.messages.includes(png)&&!c.tools))
      await compact()
      const current=calls.length
      await prompt('Новая задача. Как перевести слово door?',[],session.id)
      assert(calls.slice(current).length&&calls.slice(current).every(c=>!c.messages.includes(png)))
      // OpenCode can store a large upload as a short file reference. Exceed
      // the compaction limit with data that cannot turn into such a reference.
      const large='Проект «Макет». Сохрани описание для ответа. '+'карточка '.repeat(8000)
      assert(Buffer.byteLength(large)>96000)
      const separate=await prompt(large,[{uri:'data:image/png;base64,'+png,name:'compact.png'}])
      const largeRoute='/api/session/'+separate.id
      await api(largeRoute+'/compact',{})
      await api('/api/experimental/session/'+separate.id+'/wait',{})
      const failed=(await api(largeRoute+'/context')).data.findLast(m=>m.type==='compaction')
      assert.equal(failed?.status,'failed')
      assert.match(failed.error.message,/условия задачи слишком велики/)
      console.log('LOCAL_IMAGE_COMPACTION_OK small PNG survived two local compactions and restart; fresh topic isolated, oversize refused intact')
      return
    }
    if(process.argv.includes('--native-long-context')){
      for(const row of Object.values(provider.models))row.capabilities={...row.capabilities,input:['text','image']}
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('native-recall',{research:false})
      const fixture={providerID:'fixture',id:'worker'}
      const auto={providerID:'astra-auto',id:'auto'}
      const id=(await api('/api/session',{agent:'build',model:fixture,location:{directory:project},title:'Long native project'})).data.id
      const route='/api/session/'+id
      const to=async(agent,model)=>{
        await api(route+'/agent',{agent})
        await api(route+'/model',{model})
      }
      const png=require('./phone-image.cjs')().toString('base64')
      await prompt('Проект «Фонарь». Начальный процент 18%. После получения отчёта сверить исходники.',
        [{uri:'data:image/png;base64,'+png,name:'start.png'}],id)
      await to('astra-auto',auto)
      mode='long-image'
      const imageStart=calls.length
      await prompt('На первом скриншоте какая надпись у кнопки?',[],id)
      assert(calls.length>imageStart)
      assert(calls.slice(imageStart).every(c=>c.messages.includes('data:image/')&&!c.tools))
      await to('build',fixture)
      mode='native-recall'
      for(let i=1;i<=30;i++){
        await prompt(i===11?'Поправка для «Фонаря». Новый процент 11%, срок 16:40 и согласование ЛК-391.':
          'Запись '+i+' по проекту «Фонарь». Параметры отчёта прежние.',[],id)
        if(i===14||i===30){
          mode='long-summary'
          await api(route+'/compact',{})
          await api('/api/experimental/session/'+id+'/wait',{})
          const window=(await api(route+'/context')).data
          assert(window.some(m=>m.type==='compaction'&&m.status==='completed'&&m.summary.includes('ЛК-391')))
          mode='native-recall'
        }
      }
      await to('astra-auto',auto)
      mode='long-recall'
      const result=await prompt('На чём мы остановились? Напомни согласованные процент, срок, номер согласования и кто должен сделать следующий шаг. До 55 слов.',[],id)
      assert.match(result.out,/11%, 16:40, ЛК-391/)
      assert.match(calls.at(-1).messages,/Сводка OpenCode.*11%, 16:40 и ЛК-391/)
      assert(!calls.at(-1).tools&&!calls.at(-1).messages.includes('data:image/'))
      const afterRecall=calls.length
      const absent=await prompt('На первом скриншоте какая была надпись?',[],id)
      assert.match(absent.out,/\[ATTACHMENT\]/)
      assert.equal(calls.length,afterRecall)
      mode='long-other'
      await prompt('Новая задача. Для выставки «Снег» дата 08.02.2027. Кратко укажи дату.',[],id)
      assert(!calls.at(-1).messages.includes('ЛК-391'))
      mode='long-recall'
      const restored=await prompt('Вернёмся к проекту «Фонарь». Какой процент и срок были согласованы?',[],id)
      assert.match(restored.out,/11%, 16:40, ЛК-391/)
      assert.match(calls.at(-1).messages,/ЛК-391/)
      assert(!calls.at(-1).messages.includes('08.02.2027')&&!calls.at(-1).tools)
      console.log('NATIVE_LONG_CONTEXT_OK 64 real host messages, 2 compactions, visible image, missing image, isolated topic and named recall',calls.length)
      return
    }
    if(process.platform!=='win32'&&!process.argv.includes('--photo-site')){
      const task='Проведи полный анализ и исправь баг в файле счётчика. Доведи значение до 26, проверь результат.'
      const options={maxTaskRequests:72,research:false}
      await scenario('round-stamp-write',options)
      const saved=[]
      for(const kind of ['write','rewrite','inode','link','hardlink','touch','unreadable','patch']){
        if(kind==='unreadable'&&process.getuid()===0)continue
        mode='round-stamp-'+kind;step=0
        if(kind==='patch'){
          provider.models['gpt-6.2-sol']={name:'gpt-6.2-sol',...def}
          await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
          await scenario(mode,{...options,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
        }
        const file=path.join(project,mode+'.txt')
        const start=calls.length
        const result=await prompt(task)
        if(kind==='write'||kind==='patch'){
          assert.match(result.out,/Astra Auto · выполнено.*автопродолжений 2/,result.out)
          const trace=calls.slice(start)
          assert.equal(trace.length,7)
          assert.equal(trace.at(-1).model,'judge')
          assert.deepEqual(reviewData(trace.at(-1)).steps.map(s=>s.operations.map(op=>op.tool)),
            kind==='patch'?[['patch'],['patch'],['patch']]:[['write'],['edit'],['edit']])
          assert.equal(await fs.readFile(file,'utf8'),'step 26\n')
          saved.push({file,id:result.id})
        }else{
          assert.match(result.out,/файл изменён вне исполнителя или недоступен/,result.out)
          assert.equal(calls.length-start,2,kind+' must block the next stage')
          if(kind==='unreadable')await fs.chmod(file,0o600)
          if(kind==='link')assert((await fs.lstat(file)).isSymbolicLink())
          assert.equal(await fs.readFile(file,'utf8'),kind==='rewrite'?'step 9\n':'step 1\n')
        }
      }
      const at=calls.length
      for(const {file} of saved)await changeStamp(file,'chmod')
      await restart()
      for(const {id} of saved){
        const check=await prompt('Astra: проверить',[],id)
        assert.match(check.out,/Сохранённая точка · accepted/,check.out)
      }
      await fs.writeFile(saved[0].file,'step 99\n')
      assert.match((await prompt('Astra: проверить',[],saved[0].id)).out,/файлы изменились или стали недоступны/)
      shipped.agents['astra-auto'].permissions.push({action:'read',resource:'*',effect:'deny'})
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await restart()
      const denied=await prompt('Astra: проверить',[],saved[1].id)
      assert.match(denied.out,/файлы изменились или стали недоступны/,denied.out)
      assert.equal(calls.length,at,'checkpoint checks must not replay the worker')
      shipped.agents['astra-auto'].permissions.pop()
      delete provider.models['gpt-6.2-sol']
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      console.log('STAMP_OK chmod across write, patch, two continuations and restart; changed bytes, inode, symlink and denied read blocked')
    }
    if(process.argv.includes('--file-stamps'))return
    // Two independent reviewers must be available for the single-review assertion to be meaningful.
    const maxAuthor={name:'gpt-6.3-astra',...def,variants:[{id:'max',settings:{reasoningEffort:'max'}}]}
    provider.models[maxAuthor.name]=maxAuthor
    provider.models.arbiter={name:'arbiter',...def}
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await scenario('photo-site-large',{maxOutput:4096,maxTaskRequests:72,research:false})
    for(const name of ['photo-site-large','photo-site-stale','photo-site-input','photo-site-script','photo-site-single','photo-site-points','photo-site-separate']){
      step=0;mode=name
      await fs.writeFile(path.join(project,'photo-rules.md'),'# Editorial')
      await fs.writeFile(path.join(project,'photo-data.js'),'window.DATA = [];')
      await fs.writeFile(path.join(project,'existing.js'),'// LOCAL_JS_ONLY'+'x'.repeat(21800))
      await fs.writeFile(path.join(project,'unlinked.js'),'// PRIVATE_UNUSED')
      const at=calls.length
      const points=name==='photo-site-points'?'\n1) Назови галерею «Фотографии».\n2) Размести счётчик под заголовком.':''
      const separate=name==='photo-site-separate'
      const request=separate?'Нужны две отдельные рецензии дизайна и кода.':'Нужна проверка.'
      const output=await prompt('Создай на диске рабочий сайт для фотографий. Прочитай photo-rules.md и photo-data.js. Запиши четыре файла '+['.html','.css','.js','.md'].map(ext=>name+ext).join(', ')+'. Без shell, сети. '+request+points)
      assert.equal(calls[at].model,maxAuthor.name)
      assert.equal(calls[at].effort,'max')
      assert.equal(calls[at].tools,0)
      const flow=calls.slice(at+1)
      assert.equal(flow.length,name==='photo-site-input'?9:separate?11:10,output.out)
      assert(flow.slice(0,9).every(c=>c.model==='worker'),output.out)
      assert.match(flow[0].messages,/цельные файлы/)
      for(const call of flow.slice(0,9)){
        assert.match(call.messages,/После восстановления вернись/)
        assert.equal(call.messages.includes('Для пустого файла'),!separate)
      }
      assert(!flow[6].messages.includes('контроль записи'))
      assert.equal(flow[8].messages.includes('контроль записи'),!separate)
      if(name==='photo-site-input'){
        assert.match(output.out,/НЕ ПРИНЯТО/)
        continue
      }
      const reviewers=flow.slice(9)
      assert(reviewers.every(c=>c.model!=='worker'&&!c.tools))
      if(separate){
        assert.notEqual(reviewers[0].model,reviewers[1].model)
        assert(reviewers.every(c=>c.messages.includes('END-JS')))
        assert.match(output.out,/Astra Auto · выполнено/,output.out)
        continue
      }
      const reviewer=reviewers[0]
      assert.match(reviewer.messages,points?/Всего 4,/:/Всего 2,/)
      assert.match(reviewer.messages,points?/Назови галерею.*Размести счётчик.*Дизайн по разметке.*Техника по коду/:/Дизайн по разметке.*Техника по коду/)
      assert.equal(reviewer.messages.split('END-JS').length,2,'only one copy of the large project per review')
      const proof=reviewData(reviewer)
      assert.equal(proof.observedFiles?.length,4,output.out)
      assert(proof.observedFiles.some(f=>f.text.endsWith('END-JS')))
      assert.deepEqual(proof.sourceFiles?.map(f=>f.path),['photo-rules.md','photo-data.js'])
      const readOps=proof.steps.flatMap(s=>s.operations).filter(o=>o.tool==='read')
      assert.deepEqual(readOps.map(o=>[o.paths[0],o.matchesFile]),[['photo-rules.md',true],['photo-data.js',true],['existing.js',true]])
      assert.match(readOps[2].sha256,/^[0-9a-f]{64}$/)
      assert.doesNotMatch(JSON.stringify(proof),/LOCAL_JS_ONLY|PRIVATE_UNUSED|unlinked\.js/)
      if(name==='photo-site-large'||points)assert.match(output.out,/Astra Auto · выполнено/,output.out)
      else assert.match(output.out,/НЕ ПРИНЯТО/)
    }
    delete provider.models.arbiter
    delete provider.models[maxAuthor.name]
    // Distinct design and implementation models exercise the handoff to a non-creative worker task.
    {
      const previous=provider.models
      const variants=['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))
      provider.models=Object.fromEntries(['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-sol','gpt-6.1-terra'].map(name=>[name,{name,...def,variants}]))
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('photo-concept',{prefer:[],maxOutput:4096,localSiteMaxOutput:12288,maxTaskRequests:72,research:false})
      // A Windows PowerShell UTF-8 policy may begin with a BOM.
      const policyFile=path.join(config,'astra-auto-policy.json')
      await fs.writeFile(policyFile,'\uFEFF'+await fs.readFile(policyFile,'utf8'))
      const at=calls.length
      const result=await prompt('Создай на диске рабочий сайт для фотографий в album.html с раскрывающейся подписью. Без shell, сети. Нужна проверка.')
      const flow=calls.slice(at)
      assert.match(result.out,/Astra Auto · выполнено/,result.out)
      assert.deepEqual(flow.map(c=>c.tools>0),[false,true,true,false])
      assert.deepEqual(flow.map(c=>c.cap),[4096,8192,8192,4096],"only implementation can use the larger window, clamped to model capacity")
      assert.match(flow[0].messages,/Этап концепции\./)
      assert.notEqual(flow[0].model,flow[1].model)
      assert.equal(flow[1].model,flow[2].model)
      assert.notEqual(flow[2].model,flow[3].model)
      for(const call of flow.slice(1,3)){
        assert.match(call.messages,/CONCEPT-ALBUM/)
        assert.match(call.messages,/отдельными вызовами в одном ответе/)
        assert.match(call.messages,/менять работу прямо в ней/)
        assert(JSON.parse(call.messages).some(m=>m.role==='system'&&JSON.stringify(m.content).includes('Для пустого файла')),
          'local site guide missing from the implementation system prompt after the concept handoff')
      }
      const proof=reviewData(flow[3])
      assert(Buffer.byteLength(proof.observedFiles[0].text)>40000)
      assert.equal(flow[3].effort,'high','proof size alone must not raise the effort of a small local brief')
      assert.match(proof.concept,/CONCEPT-ALBUM/)
      assert.match(flow[3].messages,/Дизайн по разметке.*768 px.*Техника по коду/)
      assert.match(flow[0].messages,/768 px/)
      assert(flow.slice(1,3).every(c=>c.messages.includes("768 px")&&c.messages.includes("70% ширины окна")))
      assert.deepEqual(proof.observedFiles.map(f=>f.path),['album.html'])
      assert.equal(proof.observedFiles[0].text,await fs.readFile(path.join(project,'album.html'),'utf8'))
      for(const kind of ['timeout','manual','stale','hint']){
        const name='album-recovery-'+kind
        await scenario(name,{prefer:[],maxChildSeconds:kind==='timeout'?3:20,maxTaskRequests:72,research:false})
        const at=calls.length
        const text='Создай на диске рабочий сайт для фотографий с раскрывающейся подписью. Файлы '+name+'.html, '+name+'.css, '+name+'.js. Без shell, сети. Нужна проверка.'
        let result
        if(kind==='timeout'||kind==='hint')result=await prompt(text)
        else{
          const parent=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
          await api('/api/session/'+parent+'/prompt',{text})
          for(let i=0;i<120&&calls.length-at<3;i++)await delay(50)
          assert.equal(calls.length-at,3)
          assert.equal((await api('/api/session/'+parent+'/interrupt',{})).interrupted,true)
          await api('/api/experimental/session/'+parent+'/wait',{})
          await delay(350)
          assert.equal(calls.length-at,3,'manual cancellation cannot trigger a review')
          if(kind==='stale')await fs.appendFile(path.join(project,name+'.css'),'/* changed */')
          result=await prompt('Astra: рецензия',[],parent)
        }
        const flow=calls.slice(at)
        if(kind==='stale'){
          assert.equal(flow.length,3)
          assert.doesNotMatch(result.out,/Astra Auto · выполнено/)
          continue
        }
        assert.match(result.out,/Astra Auto · выполнено/,kind+' '+result.out+' '+JSON.stringify(flow.map(c=>[c.model,c.tools])))
        if(kind==='hint'){
          assert.deepEqual(flow.map(c=>c.tools>0),[false,true,true,true,false])
          assert.match(flow[2].messages,/нужна форма many/)
          assert.doesNotMatch(flow.at(-1).messages,/нужна форма many/)
          assert.match(await fs.readFile(path.join(project,name+'.js'),'utf8'),/many:"раз"/)
        }else assert.deepEqual(flow.map(c=>c.tools>0),[false,true,true,false])
        assert.notEqual(flow.at(-1).model,flow[2].model)
        assert.match(flow.at(-1).messages,/END-CSS/)
        assert.match(flow.at(-1).messages,/===ASTRA_FILE===/)
        assert.match(flow.at(-1).messages,/Без измерений/)
        assert.equal((await fs.readFile(path.join(project,name+'.html'),'utf8')).split('<html>').length,2)
      }
      console.log('RC19_RECOVERY_OK timeout, explicit review after cancellation, stale site blocked, no writer replay')
      provider.models=previous
      console.log('WEB_CONCEPT_OK separate concept, local file guide retained on both implementation calls, one independent review')
    }
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    console.log('WEB_OK one independent design and behavior review, user checks and explicit separate reviews preserved, incomplete checks and stale files blocked')
    if(process.argv.includes('--photo-site'))return
    await scenario('learning',{prefer:[]})
    const query=n=>'Код заказа 42. Цвет товара '+n+'. Верни только целое число.'
    const forecastRoute=async text=>JSON.parse((await prompt('Astra: маршрут '+text)).out)
    const startLearning=calls.length
    for(let i=1;i<=3;i++){
      assert.equal((await forecastRoute(query(i))).stages[0].route.split('#')[0],'fixture/judge')
      assert.equal((await prompt(query(i))).out,'42')
    }
    assert.deepEqual(calls.slice(startLearning).map(c=>c.model),['judge','worker','judge','worker','judge','worker'])
    await scenario('learning',{prefer:[]})
    const adjusted=await forecastRoute(query(4))
    assert.equal(adjusted.stages[0].route.split('#')[0],'fixture/worker')
    assert.equal(adjusted.adaptation.corrections,3)
    assert.equal((await forecastRoute('Переведи: water')).stages[0].route.split('#')[0],'fixture/judge')
    assert.equal((await prompt(query(4))).out,'42')
    assert.equal(calls.length-startLearning,7)
    const summary=JSON.parse((await prompt('Astra: статистика')).out).summary
    assert.equal(summary.corrections,3)
    assert.equal(summary.adapted,1)
    assert(!JSON.stringify(summary).includes('товара'))
    await scenario('learning',{prefer:[],research:false})
    assert.equal((await forecastRoute(query(5))).stages[0].route.split('#')[0],'fixture/judge')
    assert.equal(calls.length-startLearning,7)
    await scenario('learning',{prefer:[]})
    assert.match((await prompt(query(6))).out,/НЕ ПРИНЯТО/)
    assert.deepEqual(calls.slice(startLearning+7).map(c=>c.model),['worker','judge'])
    assert.equal((await forecastRoute(query(7))).stages[0].route.split('#')[0],'fixture/judge')
    console.log('V219_LEARN_OK 3 verified corrections, new task 1 call after restart, isolation, opt-out and withdrawal')
    await scenario('merit-revise')
    for(const kind of ['revise','missing','fake']){
      mode='merit-'+kind;step=0
      const sample=require('./merit-architecture.cjs')[0]
      const thread=await prompt(sample.prompt)
      const flow=()=>calls.filter(c=>c.mode===mode)
      assert.deepEqual(flow().map(c=>c.model),kind==='revise'?['worker','judge','worker','judge']:['worker','judge','judge'],thread.out)
      if(kind==='revise'){
        assert(flow()[2].messages.includes(sample.a))
        assert(flow()[2].messages.includes('разрыв между записями'))
      }
      if(kind==='fake'){
        assert.doesNotMatch(thread.out,/· выполнено/)
        const again=await prompt('Astra: рецензия',[],thread.id)
        assert.doesNotMatch(again.out,/· выполнено/)
        assert.deepEqual(flow().map(c=>c.model),['worker','judge','judge','judge'],again.out)
      }else{
        assert.match(thread.out,/· выполнено/,thread.out)
        assert(thread.out.includes(sample.b)&&!thread.out.includes(sample.a))
      }
      assert(flow().filter(c=>c.model==='judge').every(c=>!c.tools&&c.messages.includes('basis')))
    }
    console.log('V2110_MERIT_OK revise, reviewer-only repair, fabricated quotes rejected even on retry')
    await scenario('quality-read-skip',{maxTaskRequests:72})
    for(const test of ['done','veto','double']){
      mode='quality-edit-'+test;step=0
      await fs.writeFile(path.join(project,'plan.cjs'),'old\n')
      const {out}=await prompt('Исправь функцию plan в файле plan.cjs. Используй read, затем один edit или patch. Без сети и shell. Не меняй вход.')
      const flow=calls.filter(c=>c.mode===mode)
      assert.equal(await fs.readFile(path.join(project,'plan.cjs'),'utf8'),'new\n')
      if(test==='done'){
        assert.match(out,/· выполнено/,out)
        const evidence=reviewData(flow.at(-1))
        assert.deepEqual(evidence.steps,[{operations:[
          {tool:'read',reply:1,paths:['plan.cjs']},
          {tool:'edit',reply:2,paths:['plan.cjs']},
          {tool:'read',reply:3,paths:['plan.cjs'],matchesFile:true}
        ]}])
        assert(!flow.at(-1).messages.includes('oldString'))
      }else{
        assert.doesNotMatch(out,/· выполнено/,out)
        if(test==='veto')assert.equal(flow.length,5,'review must not trigger a second edit')
      }
    }
    console.log('V218_EDIT_OK one stage, verified read after edit, no retry after veto or duplicate edit')
    const items=Array.from({length:6},(_,i)=>'item-'+(i+1)+'.txt')
    for(const [i,name] of items.entries())await fs.writeFile(path.join(project,name),String(i+1))
    for(const test of ['skip','recover','many']){
      mode='quality-read-'+test;step=0
      const names=test==='many'?items:items.slice(0,2)
      const result=await prompt('Прочитай файлы '+names.join(', ')+'. Только чтение, без сети. Сложи числа.')
      const trace=calls.filter(c=>c.mode===mode)
      if(test==='skip'){
        assert.doesNotMatch(result.out,/· выполнено/,result.out)
        assert(trace.length<=4)
      }else{
        assert.match(result.out,/· выполнено/,result.out)
        assert.equal(trace.at(-1).model,'judge')
        const proof=reviewData(trace.at(-1))
        assert.deepEqual(proof.observedFiles.map(f=>f.path),names)
        assert.deepEqual(proof.steps.flatMap(x=>x.operations.map(t=>t.paths[0])),names)
        if(test==='recover')assert.equal(proof.steps.length,2)
      }
    }
    console.log('V218_FILES_OK skipped input cannot pass, resume reads only missing file, six files checked')
    for(const test of ['wrong','bare','good','tie','split']){
      if(test==='tie'){
        provider.models.arbiter={name:'arbiter',...def}
        await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
        await scenario('quality-calc-tie')
      }
      mode='quality-calc-'+test;step=0
      const result=await prompt('Рассчитай минимальную стоимость. Нужно 37 единиц. A — коробки по 4 за 490, B — по 7 за 790. Если заказ у A, добавь за доставку 160, у B 190. Можно смешивать и брать лишнее. Только целое число.')
      const trace=calls.filter(c=>c.mode===mode)
      const multiple=test==='tie'||test==='split'
      if(test==='good'||test==='tie')assert.equal(result.out,'4680')
      else assert.doesNotMatch(result.out,/^(4790|4680)$|· выполнено/,result.out)
      assert.deepEqual(trace.map(c=>c.model),multiple?['worker','judge','arbiter']:['worker','judge'])
      if(multiple)assert.doesNotMatch(trace[2].messages,/4790|4680/)
      if(test==='tie')assert.doesNotMatch((await prompt('Astra: проверить',[],result.id)).out,/4790/)
      assert.doesNotMatch(trace[1].messages,/4790|4680/)
      assert.match(trace[1].messages,/Реши исходную задачу независимо/)
    }
    delete provider.models.arbiter
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    console.log('V218_CALC_OK independent recomputation without candidate, disagreement and generic approval rejected')
    await scenario('delivery-split',{maxOutput:4096})
    const parts=await prompt('Только текст, без инструментов. Покажи выводы для проекта ALPHA-921 подробно. Нужна независимая проверка.')
    const delivery=()=>calls.filter(c=>c.mode===mode)
    assert.deepEqual(delivery().map(c=>c.model),['worker','worker','judge'])
    assert(delivery().every(c=>!c.tools))
    const full=reviewData(delivery().at(-1)).answer
    assert.match(full,/^Старт-270\.[\s\S]+ЛОТ-567[\s\S]+Финиш-378\.$/)
    assert.equal(full.split('Ключевые ограничения').length,2)
    assert.equal(parts.out.split('\n\nAstra Auto ·')[0],full)
    assert.equal((await api('/api/session/'+parts.id+'/context')).data.filter(m=>m.type==='assistant').length,1)
    mode='delivery-follow';step=0
    for(const text of ['Где упомянут ledger.csv?','Собери всё в один ответ.']){
      const before=calls.length
      const follow=await prompt(text,[],parts.id)
      assert.match(follow.out,/Файл относится/)
      assert(calls[before].messages.includes('ЛОТ-567'),text)
      assert(calls.slice(before).every(c=>!c.tools))
    }
    mode='delivery-new';step=0
    await prompt('Новая задача. Объясни свойства льда.',[],parts.id)
    assert(delivery().every(c=>!c.messages.includes('ЛОТ-567')&&!c.messages.includes('ledger.csv')))
    mode='delivery-edit';step=0
    const edited=await prompt('Расскажи о медной кровле. Нужна независимая проверка.')
    assert.deepEqual(delivery().map(c=>c.model),['worker','judge','worker','judge'])
    assert.match(delivery()[2].messages,/Черновик-753/)
    assert.match(delivery()[2].messages,/Раскрой срок службы/)
    assert.match(edited.out,/Медь долговечна.*\n\nAstra Auto · выполнено/)
    assert.doesNotMatch(edited.out,/Черновик-753/)
    mode='delivery-checks';step=0
    const covered=await prompt('Ответь только текстом. 1) Назови число дверей. 2) Назови число окон.')
    assert.deepEqual(delivery().map(c=>c.model),['worker','judge','judge'])
    assert(delivery().slice(1).every(c=>c.tools===0))
    assert.match(covered.out,/· выполнено/,covered.out)
    mode='delivery-bad';step=0
    const bad=await prompt('Расскажи о глине. Нужна независимая проверка.')
    assert.equal(delivery().length,2)
    assert.doesNotMatch(bad.out,/· выполнено/)
    for(const kind of ['promise','stall']){
      mode='delivery-'+kind;step=0
      const result=await prompt('Объясни принцип очереди FIFO.')
      assert.equal(delivery().filter(c=>c.model==='worker').length,2)
      if(kind==='promise')assert.match(result.out,/первый поступивший элемент/)
      else assert.doesNotMatch(result.out,/· выполнено/)
      assert.doesNotMatch(result.out,/Подготовлю отчёт/)
    }
    console.log('V217_DELIVERY_OK native length, one parent answer, historical lookup and reset, original draft repair, checks, promise and invalid veto')
    calls.length=0
    await scenario('denied')
    const wrong=await prompt('На Mac папка ~/New project/app.v2. Исправь код в файле calc.py. Не меняй подпись и номер сборки.')
    const agents=(await api('/api/agent?location[directory]='+encodeURIComponent(project))).data
    assert.deepEqual(agents.filter(a=>a.mode==='primary'&&!a.hidden).map(a=>a.id).sort(),['astra-auto','build','plan'])
    assert.match(wrong.out,/Перенеси чат/)
    assert.equal(calls.length,0)
    const blocked=await prompt('Прочитай файл вне рабочей папки. Проведи аудит.')
    assert.match(blocked.out,/external_directory/)
    assert.match(blocked.out,/Open the project folder first/)
    assert.doesNotMatch(blocked.out,/Astra Auto · выполнено/)
    const saved=await prompt('Astra: проверить',[],blocked.id)
    assert.match(saved.out,/external_directory/)
    assert.equal(calls.length,2)
    assert(calls.every(c=>c.model==='worker'&&!c.messages.includes('outside-fixture-marker')))
    console.log('RC7_HOST_OK external access denied, worker explanation retained, no fallback or replay')
    const moved=path.join(project,'moved')
    await fs.mkdir(moved)
    await fs.writeFile(path.join(moved,'calc.py'),'value = 2')
    await api('/api/session/'+blocked.id+'/move',{directory:moved})
    const afterMove=await prompt('Astra: проверить',[],blocked.id)
    assert.match(afterMove.out,/Чат перенесён/)
    assert.doesNotMatch(afterMove.out,/Open the project folder first/)
    assert.equal(calls.length,2)
    mode='resumed';step=0
    await prompt('Продолжай',[],blocked.id)
    const resumed=calls.filter(c=>c.mode==='resumed')
    assert(resumed.length&&resumed[0].messages.includes('Проведи аудит'))
    assert(resumed[0].messages.includes('DRAFT-KEEP'))
    assert(!resumed.some(c=>c.messages.includes('Open the project folder first')||c.messages.includes('Astra: проверить')))
    console.log('MOVE_OK stale failure excluded and zero-write task resumed')
    await scenario('slow')
    const slowID=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
    const feed=await fetch(base+'/api/event?types=session.reasoning.delta',{
      headers:{authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64')},
      signal:AbortSignal.timeout(12000)
    })
    assert(feed.ok)
    const reader=feed.body.getReader(),decoder=new TextDecoder()
    const slow=prompt('Translate: house',[],slowID)
    let buffered='',progress=false
    try{
      while(!progress){
        const {value,done}=await reader.read()
        if(done)break
        buffered+=decoder.decode(value,{stream:true})
        const lines=buffered.split(/\r?\n/)
        buffered=lines.pop()
        for(const line of lines){
          if(!line.startsWith('data:'))continue
          const event=JSON.parse(line.slice(5))
          if(event.type==='session.reasoning.delta'&&event.data.sessionID===slowID&&event.data.delta.includes('Astra Auto · исполнение'))
            progress=true
        }
      }
    }finally{await reader.cancel().catch(()=>{})}
    assert(progress,'parent must receive progress before the final answer')
    assert.match((await slow).out,/^Slow fixture completed\.\n\nAstra Auto · выполнено/)
    const streamContext=await api('/api/session/'+slowID+'/context')
    const transcript=JSON.stringify((streamContext.data??streamContext).filter(m=>m.type==='assistant'))
    assert.equal(transcript.split('Astra Auto · исполнение').length-1,1,'no repeated progress on the second heartbeat')
    console.log('RC10_HOST_OK slow model sends one visible progress update per stage')
    await scenario('interrupt')
    const parent=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
    const beforeInterrupt=calls.length
    await api('/api/session/'+parent+'/prompt',{text:'Translate: house'})
    for(let i=0;i<100&&calls.length===beforeInterrupt;i++)await delay(50)
    assert.equal(calls.length,beforeInterrupt+1)
    const {DatabaseSync}=require('node:sqlite')
    const db=new DatabaseSync(path.join(env.XDG_DATA_HOME,'opencode','opencode.db'),{readOnly:true})
    try{
      const get=db.prepare("SELECT value FROM kv WHERE key LIKE ?")
      const key='%/turn/'+parent+'/%'
      assert.equal(JSON.parse(get.get(key).value).state,'running')
      assert.equal((await api('/api/session/'+parent+'/interrupt',{})).interrupted,true)
      let turn
      for(let i=0;i<100;i++){
        turn=JSON.parse(get.get(key).value)
        if(turn.state==='cancelled')break
        await delay(50)
      }
      assert.equal(turn.state,'cancelled')
      const child=await api('/api/session/'+turn.checkpoint.worker)
      assert.equal(child.data.outcome,'interrupted')
      assert(child.data.time.archived)
      assert.equal(calls.length,beforeInterrupt+1)
    }finally{db.close()}
    console.log('RC10_HOST_OK parent interrupt stops and archives its worker without replay')
    await scenario('attachment')
    const attachment={name:'note.txt',uri:'data:text/plain;base64,'+Buffer.from('FILE-ALPHA').toString('base64')}
    const attached=await prompt('Проанализируй текст во вложении. Нужна независимая проверка.',[attachment])
    assert.match(attached.out,/FILE-ALPHA/)
    assert.match(attached.out,/Astra Auto · выполнено/)
    for(const id of ['worker','judge'])assert(calls.some(c=>c.model===id&&c.messages.includes('FILE-ALPHA')),id+' must receive attachment bytes')
    console.log('RC7_HOST_OK remote HTTP upload reached worker and independent judge')
    {
      mode='sheet-context'
      const bookName='Лоты и цены 2026.xlsx'
      const bookPath=path.join(project,bookName)
      const privateBytes='SHOULD-NOT-BE-SENT'.repeat(16000)
      await fs.writeFile(bookPath,privateBytes)
      const thread=await prompt('За какой период эти цены в реестре?')
      const request='Дальше ищи цены за этот год. Отдельный лист сделай экспериментальный.'
      mode='sheet-question'
      const missing=await prompt(request,[],thread.id)
      assert.match(missing.out,/требуется уточнение/)
      mode='sheet-reference'
      const linked=await prompt('ты выше делал\nAttached file: `'+bookPath+'`',[],thread.id)
      assert.match(linked.out,/требуется уточнение/)
      assert.doesNotMatch(linked.out,/· выполнено/)
      const count=calls.length
      const savedBook=await prompt('Astra: проверить',[],thread.id)
      assert(savedBook.out.includes(bookName)&&savedBook.out.includes(String(privateBytes.length)),savedBook.out)
      assert.equal(calls.length,count)
      mode='sheet-repeat'
      const repeated=await prompt(request,[],thread.id)
      const pair=calls.slice(count)
      assert.equal(pair.length,2)
      assert(pair[0].tools>0&&pair[1].tools===0&&pair[0].model!==pair[1].model)
      for(const c of pair){
        assert(c.messages.includes('37 итоговых цен')&&c.messages.includes(bookName)&&c.messages.includes(String(privateBytes.length)))
        assert(!c.messages.includes('SHOULD-NOT-BE-SENT')&&!c.messages.includes('Astra: проверить'))
      }
      assert.doesNotMatch(repeated.out,/· выполнено/)
      const {execFileSync}=require('node:child_process')
      const python=process.platform==='win32'?'python':'python3'
      execFileSync(python,['-I','-m','venv','--without-pip',path.join(config,'astra-xlsx-venv')])
      execFileSync(python,['-I','-c',[
        'from zipfile import ZipFile',
        'import sys',
        'with ZipFile(sys.argv[1],"w") as z:',
        '  z.writestr("xl/workbook.xml",\'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="PRIVATE_TAB"/><sheet name="Сверка" state="hidden"/><sheet name="OTHER" state="veryHidden"/></sheets></workbook>\')',
        '  z.writestr("xl/worksheets/sheet1.xml","PRIVATE_CELL")'
      ].join('\n'),bookPath])
      const original=await fs.readFile(bookPath)
      mode='sheet-index'
      const query='Дальше только проверка Excel. Какой лист я просил добавить? Проверь название 2-го листа и число скрытых. Ничего не записывай. Без сети.'
      const checked=await prompt(query,[],thread.id)
      assert.match(checked.out,/Astra Auto · выполнено.*структура книги проверена/)
      const readers=calls.filter(c=>c.mode==='sheet-index')
      assert.equal(readers.length,2)
      assert.notEqual(readers[0].model,readers[1].model)
      for(const c of readers){
        assert.equal(c.tools,0)
        assert(c.messages.includes('workbookIndex')&&c.messages.includes('xl/workbook.xml')&&c.messages.includes('Сверка')&&c.messages.includes('экспериментальный'))
        assert.doesNotMatch(c.messages,/PRIVATE_CELL|PRIVATE_TAB/)
      }
      assert.deepEqual(await fs.readFile(bookPath),original)
      mode='sheet-stale'
      const stale=await prompt(query,[],thread.id)
      assert.match(stale.out,/книга изменилась/)
      assert.doesNotMatch(stale.out,/· выполнено/)
      const beforeRetry=calls.length
      const retry=await prompt('Astra: рецензия',[],thread.id)
      assert.match(retry.out,/Книга изменилась/)
      assert.doesNotMatch(retry.out,/· выполнено/)
      assert.equal(calls.length,beforeRetry)
      await fs.writeFile(bookPath,'not a workbook')
      assert.match((await prompt(query,[],thread.id)).out,/прочитать не удалось/)
      assert.equal(calls.length,beforeRetry)
      console.log('SHEETS_OK read-only index, no cell transfer, separate review and stale workbook rejected')
      mode='sheet-repeat'
      await prompt('Новая задача: как перевести слово door?',[],thread.id)
      assert(!calls.at(-1).messages.includes(bookName))
      console.log('CONTEXT_OK Desktop workbook, preserved period, tools, review, no file upload or false acceptance')
    }
    await scenario('multistep')
    const multi=await prompt('Папка проекта: '+project+'. Исправь код в файле calc.py за несколько шагов. Не меняй подпись и номер сборки.')
    assert.equal(await fs.readFile(path.join(project,'calc.py'),'utf8'),'value = 2\n')
    assert.match(multi.out,/Astra Auto · выполнено/)
    assert.match(multi.out,/fixture\/worker#high ×3.*fixture\/judge#high ×1.*токены: вход 8, выход 8/)
    assert(calls.some(c=>c.mode===mode&&c.model==='judge'&&c.tools===0&&c.messages.includes('observedFiles')&&c.messages.includes('value = 2')))
    console.log('RC7_HOST_OK native create and edit verified from disk by a distinct model on one provider')
    mode='readOnly';step=0
    const read=await prompt('Новая задача: Прочитай файл calc.py. Какое значение записано?')
    assert.match(read.out,/Astra Auto · выполнено/)
    assert(calls.some(c=>c.mode===mode&&c.model==='judge'&&c.tools===0&&c.messages.includes('observedFiles')&&c.messages.includes('value = 2')))
    step=0
    const undeclared=await prompt('Прочитай файл other.py. Какое значение записано?')
    assert.doesNotMatch(undeclared.out,/Astra Auto · выполнено/)
    mode='history'
    const status=await prompt('Ты доделал?',[],multi.id)
    assert.match(status.out,/Astra Auto · частично выполнено/)
    assert.equal(calls.at(-1).tools,0)
    assert(calls.at(-1).messages.includes('История операций')&&calls.at(-1).messages.includes(path.join(project,'calc.py')))
    mode='clarify'
    const clarification=await prompt('Подведи итог')
    assert.match(clarification.out,/Astra Auto · требуется уточнение/)
    assert.doesNotMatch(clarification.out,/· (?:принято|выполнено)/)
    console.log('RC10_HOST_OK archived worker paths recovered without replay, incomplete answers remain unverified')
    for(const fault of ['postwrite','timeout']){
      await fs.rm(path.join(project,'scratch.txt'),{force:true})
      await scenario(fault,fault==='timeout'?{maxChildSeconds:2}:{})
      const start=calls.length
      const failed=await prompt('Создай файл scratch.txt с точным содержимым:\nsaved\n')
      if(fault==='timeout'){
        assert.match(failed.out,/Содержимое проверено/,failed.out)
        assert.match(failed.out,/Astra Auto · выполнено/)
        assert.doesNotMatch(failed.out,/Astra: проверить|Продолжай/)
      }else{
        assert.match(failed.out,/провайдер HTTP 500/)
        assert.match(failed.out,/операций: 1/)
      }
      assert.equal(await fs.readFile(path.join(project,'scratch.txt'),'utf8'),'saved\n')
      const at=calls.length;assert.equal(at-start,2)
      await restart()
      const checked=await prompt('Astra: проверить',[],failed.id)
      assert.match(checked.out,/Точная проверка содержимого пройдена/)
      assert.equal(calls.length,at)
      console.log('RC7_HOST_OK '+fault+' after native write, checkpoint readback, no repeated call or write')
    }
    await scenario('budget',{maxRequests:3})
    const start=calls.length
    const budget=await prompt('Прочитай файл scratch.txt, проведи полный анализ в несколько шагов.')
    assert.match(budget.out,/локальный бюджет|ошибка инструмента|нет успешного финального ответа/)
    assert(calls.length-start<=2)
    assert.match(budget.out,/Запросы 2\/3/)
    console.log('RC7_HOST_OK hard budget and review reservation')
    await scenario('round-network',{maxTaskRequests:72})
    const afterWrite=calls.length
    const network=await prompt('Исправь файл round-network.txt в проекте и проверь результат.')
    assert.match(network.out,/Astra Auto · выполнено/,network.out)
    assert.equal(await fs.readFile(path.join(project,'round-network.txt'),'utf8'),'once\n')
    assert.deepEqual(calls.slice(afterWrite).map(c=>c.model),['worker','worker','worker','judge'])
    assert.equal(calls[afterWrite+1].messages,calls[afterWrite+2].messages)
    assert.match(network.out,/worker#high ×3/)
    console.log('V21_RETRY_OK one 503 after a native write, same step, billed retry and independent review')
    await scenario('sheet-context',{maxTaskRequests:72})
    const memory=await prompt('Только текст, без инструментов. Назови код проекта ALPHA-921 в одном предложении.')
    // Only the first answer mentions this subject. A three-reply tail
    // loses that link on the next compaction and drops ALPHA-921.
    await prompt('Какой период у реестра итоговых цен?',[],memory.id)
    for(let i=0;i<3;i++)await prompt('Продолжай',[],memory.id)
    const beforeCompact=calls.length
    await api('/api/session/'+memory.id+'/compact',{})
    await api('/api/experimental/session/'+memory.id+'/wait',{})
    const memoryWindow=(await api('/api/session/'+memory.id+'/context')).data
    assert(memoryWindow.some(m=>m.type==='compaction'&&m.status==='completed'&&m.metadata?.astraTaskV1),JSON.stringify(memoryWindow.map(m=>[m.type,m.status,m.error?.message,Object.keys(m.metadata||{})])))
    const compactReply=memoryWindow.findLast(m=>m.type==='assistant')
    if(compactReply)assert.equal(compactReply.content.filter(p=>p.type==='text').map(p=>p.text).join(''),
      'История текущей задачи сохранена.')
    await restart()
    const savedTask=await prompt('Astra: задача',[],memory.id)
    assert.match(savedTask.out,/ALPHA-921/,savedTask.out)
    assert.match(savedTask.out,/Задача · Какой период у реестра итоговых цен\?/u,savedTask.out)
    assert.doesNotMatch(savedTask.out,/Задача · Продолжай/u)
    assert.equal(calls.length,beforeCompact)
    await api('/api/session/'+memory.id+'/compact',{})
    await api('/api/experimental/session/'+memory.id+'/wait',{})
    const repeatedWindow=(await api('/api/session/'+memory.id+'/context')).data
    const compactRows=JSON.parse(repeatedWindow.findLast(m=>m.type==='compaction'&&m.status==='completed').metadata.astraTaskV1)
    assert.equal(compactRows.filter(m=>m.type==='user').length,5)
    assert(compactRows.find(m=>m.type==='user').text.includes('ALPHA-921'))
    assert(!JSON.stringify(compactRows).includes('Astra: задача'))
    assert.doesNotMatch(JSON.stringify(compactRows),/История текущей задачи сохранена|Нет коррелированного сообщения/)
    assert.equal(calls.length,beforeCompact)
    await prompt('Продолжай',[],memory.id)
    assert(calls.length>beforeCompact&&calls[beforeCompact].messages.includes('ALPHA-921'))
    assert.equal(calls[beforeCompact].tools,0)
    await prompt('Новая задача: расскажи об океане.',[],memory.id)
    assert(!calls.at(-1).messages.includes('ALPHA-921'))
    console.log('V21_MEMORY_OK parent compaction, restart, local status, restored constraints, new task isolation')
    await checkNativeRecall()
    await scenario('round-fix',{maxTaskRequests:72})
    for(const test of ['round-fix','round-fix-stale','round-fix-veto','round-fix-out']){
      mode=test;step=0
      const firstCall=calls.length
      await fs.writeFile(path.join(project,'second.txt'),'alpha')
      const correction=await prompt('Исправь файл '+test+'.txt в проекте и проверь результат.\n1. Запиши beta\n2. Сохрани перевод строки в конце')
      const corrected=await fs.readFile(path.join(project,test+'.txt'),'utf8')
      assert.equal(await fs.readFile(path.join(project,'second.txt'),'utf8'),'alpha')
      if(test==='round-fix'){
        assert.match(correction.out,/Astra Auto · выполнено/,correction.out)
        assert.equal(corrected,'beta\n')
        const flow=calls.slice(firstCall)
        assert.deepEqual(flow.map(c=>c.model),['worker','worker','judge','worker','worker','worker','judge'])
        assert(flow[3].messages.includes('В файле alpha вместо beta'))
        assert(flow[6].messages.includes('observedFiles')&&flow[6].messages.includes('checks'))
        assert.match((await prompt('Astra: задача',[],correction.id)).out,/Пунктов 2 · проверены/)
      }else{
        assert.doesNotMatch(correction.out,/Astra Auto · выполнено/)
        assert.equal(corrected,test==='round-fix-stale'?'external change':test==='round-fix-out'?'alpha\n':'beta\n')
        assert(calls.length-firstCall<=7)
      }
    }
    console.log('V21_FIX_OK fresh read, bounded edit, disk proof, checklist, new veto, stale and out-of-scope targets blocked')
    mode='round-cut-shell';step=0
    const safeCut=await prompt('Исправь файл round-cut-shell.txt в проекте и проверь результат.')
    assert.match(safeCut.out,/Astra Auto · выполнено.*автопродолжений 1/,safeCut.out)
    assert.equal(await fs.readFile(path.join(project,'round-cut-shell.txt'),'utf8'),'done\n')
    await assert.rejects(fs.stat(path.join(project,'unapproved.txt')),e=>e.code==='ENOENT')
    console.log('V21_SHELL_OK incomplete arguments were never dispatched, small native edit verified')
    await scenario('round-long',{maxTaskRequests:72})
    const startLong=calls.length
    const task='Проведи полный анализ и исправь баг в файле счётчика. Доведи значение до 26, проверь результат.'
    const long=await prompt(task)
    const turns=calls.slice(startLong)
    assert.match(long.out,/Astra Auto · выполнено.*автопродолжений 1/,long.out)
    assert.equal(turns.length,29)
    assert.equal(turns[17].tools,0)
    assert(turns[17].messages.includes('ASTRA_CONTINUE'))
    assert(turns[18].tools>0&&turns[18].messages.includes(task)&&turns[18].messages.includes('Начало готово.'))
    assert.equal(turns.at(-1).model,'judge')
    assert(turns.at(-1).messages.includes('observedFiles')&&turns.at(-1).messages.includes('step 26'))
    assert.equal(await fs.readFile(path.join(project,'round-long.txt'),'utf8'),'step 26\n')
    assert.match(long.out,/worker#high ×28.*judge#high ×1.*вход 58, выход 58/)
    console.log('ROUNDS_OK 29 requests, full tool history, one worker, verified disk, final review')
    mode='round-read';step=0
    await fs.writeFile(path.join(project,'first.txt'),'BLUE')
    await fs.writeFile(path.join(project,'second.txt'),'RED')
    const pair=await prompt('Прочитай два файла first.txt и second.txt по очереди через read. Только чтение, ничего не записывай, без сети. Сначала первый файл. После продолжения прочитай второй.')
    assert.match(pair.out,/Astra Auto · выполнено.*автопродолжений 1/,pair.out)
    const evidence=calls.at(-1)
    assert.equal(evidence.model,'judge')
    function reviewData(call){
      const request=JSON.parse(call.messages).find(m=>m.role==='user')
      const content=typeof request.content==='string'?request.content:request.content.find(p=>p.type==='text'||p.type==='input_text').text
      return JSON.parse(content.slice(content.indexOf('{"task":')))
    }
    const receipt=reviewData(evidence)
    assert.equal(receipt.readOnly,true)
    assert.deepEqual(receipt.steps,[
      {operations:[{tool:'read',paths:['first.txt'],reply:1}],beforeContinue:'[ASTRA_CONTINUE] Первый файл прочитан.'},
      {operations:[{tool:'read',paths:['second.txt'],reply:1}]}
    ])
    console.log('ROUNDS_OK reviewer receives ordered verified reads and the exact boundary between stages')
    const follow=calls.length
    step=0
    const more=await prompt('делай пока не доделаем все что нужно',[],pair.id)
    assert(calls[follow].tools>0&&calls[follow].messages.includes('first.txt')&&calls[follow].messages.includes('second.txt'))
    assert.match(more.out,/Astra Auto · выполнено/,more.out)
    assert.equal(calls.at(-1).model,'judge')
    assert(calls.at(-1).messages.includes('observedFiles'))
    await scenario('round-proof-timeout',{maxChildSeconds:2})
    await fs.writeFile(path.join(project,'proof-private.txt'),'hidden search result')
    await fs.writeFile(path.join(project,'named.txt'),'BLUE\nline two\n')
    const proofStart=calls.length
    const proof=await prompt('Прочитай файлы named.txt и second.txt по очереди. Только чтение, без сети. Сравни первые строки.')
    assert.match(proof.out,/Astra Auto · выполнено.*автопродолжений 1/,proof.out)
    assert.equal((await api('/api/session/'+proof.id+'/context')).data.filter(m=>m.type==='user').length,1)
    const flow=calls.slice(proofStart)
    assert.deepEqual(flow.map(c=>c.model),['worker','worker','worker','worker','worker','judge'])
    assert.equal(flow.at(-1).tools,0)
    assert.doesNotMatch(flow.at(-1).messages,/proof-private|hidden search result/)
    const logged=reviewData(flow.at(-1))
    assert.equal(logged.readOnly,true)
    assert.equal(logged.workerModel,'fixture/worker#high')
    assert.deepEqual(logged.observedFiles.map(f=>f.path),['named.txt','second.txt'])
    assert.deepEqual(logged.steps,[
      {operations:[{tool:'glob',reply:1}],timeout:true},
      {operations:[{tool:'read',paths:['named.txt'],reply:1},{tool:'read',paths:['second.txt'],reply:2}]}
    ])
    mode='round-proof-read';step=0
    const afterReads=await prompt('Прочитай файлы named.txt и second.txt по одному разу. Только чтение, без сети. Сравни первые строки.')
    assert.match(afterReads.out,/Astra Auto · выполнено.*автопродолжений 1/,afterReads.out)
    assert.equal(calls.filter(c=>c.mode===mode).length,5)
    assert.deepEqual(reviewData(calls.at(-1)).steps,[
      {operations:logged.steps[1].operations,timeout:true},
      {operations:[]}
    ])
    for(const test of ['only','partial','stale','changed']){
      mode='round-proof-'+test;step=0
      await fs.writeFile(path.join(project,'named.txt'),'BLUE\nline two\n')
      const rejected=await prompt('Прочитай файл named.txt. Какое первое слово? Только чтение, без сети.')
      assert.doesNotMatch(rejected.out,/Astra Auto · выполнено/,rejected.out)
      assert.doesNotMatch(calls.at(-1).messages,/never seen by the worker|proof-private|hidden search result/)
      if(test!=='changed')assert(!calls.at(-1).messages.includes('observedFiles'))
    }
    console.log('V216_EVIDENCE_OK timeout, ordered reads, private discovery, independent deadline, stale and incomplete evidence blocked')
    await scenario('round-progress',{maxTaskRequests:120,detailedReports:false})
    const liveProgress=await prompt('Исправь файл round-progress.txt в проекте и проверь результат.')
    assert.match(liveProgress.out,/\n\nAstra Auto · выполнено · [\d\u202f]+ ток\. без кэша · worker [\d\u202f]+ \([\d,]+%\) · проверка judge [\d\u202f]+ \([\d,]+%\)$/,liveProgress.out)
    assert.doesNotMatch(liveProgress.out,/токены|shell|проверены формат|×|fixture\//)
    const details=await prompt('Astra: проверить',[],liveProgress.id)
    assert.match(details.out,/токены: вход/)
    const log=await api('/api/session/'+liveProgress.id+'/context')
    const activity=JSON.stringify((log.data??log).filter(m=>m.type==='assistant').flatMap(m=>m.content).filter(p=>p.type==='reasoning'))
    assert.match(activity,/Сохранено · round-progress\.txt/,activity)
    assert(!activity.includes(project)&&!activity.includes('checked-data'))
    console.log('ROUNDS_OK continuation preserves evidence and bounded activity shows filenames without input or content')
    mode='round-printed';step=0
    const printedStart=calls.length
    const printed=await prompt('Исправь код в файле input.txt и проверь результат.')
    assert.match(printed.out,/напечатал команду вместо вызова инструмента/,printed.out)
    assert.doesNotMatch(printed.out,/выполнено|NEVER_EXECUTE|Bash/)
    assert.equal(calls.length-printedStart,2)
    assert(!calls.at(-1).messages.includes('NEVER_EXECUTE'))
    await assert.rejects(fs.stat(path.join(project,'unapproved.txt')),{code:'ENOENT'})
    console.log('TOOLS_OK printed call redacted, no dispatch, one correction, no false acceptance')
    const longStart=calls.length
    mode='round-over';step=0
    const completed=await prompt(task.replace('26','73'))
    assert.match(completed.out,/Astra Auto · выполнено · [\d\u202f]+ ток\. без кэша · worker [\d\u202f]+ \([\d,]+%\) · проверка judge [\d\u202f]+ \([\d,]+%\)$/,completed.out)
    assert.equal(await fs.readFile(path.join(project,'round-over.txt'),'utf8'),'step 73\n')
    assert(calls.length-longStart>72&&calls.length-longStart<=120)
    assert.equal(calls.at(-1).model,'judge')
    console.log('ROUNDS_OK automatic completion beyond 72 with independent review, requests',calls.length-longStart)
    await scenario('round-compact',{maxTaskRequests:120})
    const compactStart=calls.length
    const compacted=await prompt('Исправь файл round-compact.txt в проекте и проверь результат. Замени значение alpha на beta.')
    assert.match(compacted.out,/Astra Auto · выполнено.*автопродолжений 1.*вход 94010/,compacted.out)
    assert.equal(await fs.readFile(path.join(project,'round-compact.txt'),'utf8'),'beta\n')
    assert(calls.slice(compactStart).some(c=>c.messages.includes('CARRY_RECEIPT')))
    assert(calls.at(-1).model==='judge'&&calls.at(-1).messages.includes('observedFiles')&&!calls.at(-1).messages.includes('CARRY_RECEIPT'))
    console.log('COMPACTION_OK real OpenCode compaction, journal continuity, single billing, verified edit and review')
    await scenario('round-length',{maxTaskRequests:72})
    const split=await prompt(task)
    assert.match(split.out,/Astra Auto · выполнено.*автопродолжений 1/,split.out)
    assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'step 26\n')
    console.log('ROUNDS_OK output truncation keeps the same session')
    mode='round-loop';step=0
    const stuck=await prompt(task)
    assert.match(stuck.out,/нет нового подтверждённого прогресса/)
    assert.equal(step,1)
    mode='round-replay';step=0
    const replay=await prompt(task)
    assert.match(replay.out,/повтор операции из предыдущего этапа остановлен/)
    assert.equal(step,3)
    assert.equal(await fs.readFile(path.join(project,'round-replay.txt'),'utf8'),'step 1\n')
    assert.doesNotMatch(replay.out,/· выполнено/)
    mode='round-stale';step=0
    const stale=await prompt(task)
    assert.match(stale.out,/файл изменён вне исполнителя/)
    assert.equal(step,2)
    assert.equal(await fs.readFile(path.join(project,'round-stale.txt'),'utf8'),'external change')
    console.log('ROUNDS_OK empty progress, repeated write and external changes halted')
    await scenario('round-cap',{maxTaskRequests:25})
    const capped=await prompt(task)
    assert.match(capped.out,/достигнут общий предел автопродолжения/)
    assert.match(capped.out,/Запросы 24\/25/)
    assert.doesNotMatch(capped.out,/· выполнено/)
    assert.equal(step,24)
    console.log('ROUNDS_OK total ceiling never spends the review reserve')
    shipped.agents['astra-auto'].permissions.push({action:'edit',resource:'*',effect:'ask'})
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await scenario('round-ask',{maxTaskRequests:72})
    for(const choice of ['reject','once']){
      mode='round-ask-'+choice;step=0
      const id=(await api('/api/session',{agent:'astra-auto',model:{providerID:'astra-auto',id:'auto'},location:{directory:project}})).data.id
      const result=prompt(task,[],id)
      result.catch(()=>{}) // A failing assertion can close the test host while the prompt is pending.
      let ask
      for(let j=0;j<80&&!ask;j++){
        await delay(100)
        ask=(await api('/api/session/'+id+'/permission')).data[0]
      }
      assert(ask,'pending approval must be visible in the parent chat')
      assert.equal(ask.sessionID,id)
      assert.equal(ask.action,'edit')
      assert.deepEqual(ask.resources,[mode+'.txt'])
      assert.deepEqual(ask.save,[])
      assert((ask.metadata.diff??ask.metadata.files[0].patch).includes('step 1'))
      const file=path.join(project,mode+'.txt')
      await assert.rejects(fs.access(file))
      await api('/api/session/'+id+'/permission/'+ask.id+'/reply',{decision:choice})
      const out=await result
      if(choice==='reject'){
        await assert.rejects(fs.access(file))
        assert.doesNotMatch(out.out,/Auto · выполнено|Счётчик сохранён/)
        assert.equal(step,1)
      }else{
        assert.equal(await fs.readFile(file,'utf8'),'step 1\n')
        assert.match(out.out,/Auto · выполнено/)
      }
    }
    shipped.agents['astra-auto'].permissions.pop()
    console.log('PERMISSION_OK parent chat shows the real diff, rejection halts, one-time approval writes once')
    const previousModels=provider.models
    provider.models={'gpt-6.2-sol':{name:'gpt-6.2-sol',...def},judge:previousModels.judge}
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await scenario('round-patch',{maxTaskRequests:72,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
    const patched=await prompt(task)
    assert.match(patched.out,/Astra Auto · выполнено.*автопродолжений 1/,patched.out)
    assert.equal(await fs.readFile(path.join(project,'round-patch.txt'),'utf8'),'step 26\n')
    console.log('ROUNDS_OK native patch plus continuation verified')
    const startCut=calls.length
    mode='round-cut';step=0
    const cut=await prompt(task)
    assert.match(cut.out,/Astra Auto · выполнено.*автопродолжений 1/,cut.out)
    assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'step 26\n')
    assert(calls[startCut+4].messages.includes('Оборванный patch не применён'))
    assert(calls.at(-1).messages.includes('observedFiles')&&calls.at(-1).messages.includes('step 26'))
    mode='round-cut-unresolved';step=0
    const unresolved=await prompt(task)
    assert.match(unresolved.out,/оборванная правка не применена/,unresolved.out)
    assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'step 1\n')
    mode='round-cut-required';step=0
    const required=await prompt(task+' Обязательно прочитай required.png.')
    assert.match(required.out,/ошибка инструмента/,required.out)
    assert.doesNotMatch(required.out,/Автопродолжений|· выполнено/)
    console.log('ROUNDS_OK truncated native patch, discovery miss, unresolved patch and missing required input')
    if(process.platform!=='win32'){
      shipped.agents['astra-auto'].permissions.push({action:'shell',resource:'*',effect:'allow'})
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await fs.writeFile(path.join(project,'input.txt'),'Prepared sample.')
      await scenario('round-source',{maxTaskRequests:72,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
      const source=await prompt('Проанализируй итоговые цены в таблице Excel, проверь источники и сохрани отчёт в файле round-source.txt.')
      assert.deepEqual(reads,['/denied','/alt'],source.out)
      assert.equal(await fs.readFile(path.join(project,'round-source.txt'),'utf8'),'done\n',source.out)
      assert(calls.some(c=>c.mode==='round-source'&&c.messages.includes('Проверь пригодность альтернативных данных')))
      assert.doesNotMatch(source.out,/Astra Auto · выполнено/)
      console.log('V21_SOURCE_OK rejected source, replacement verified, no replay, no certification of shell effects')
      await fs.writeFile(path.join(project,'make_copy.py'),[
        'from zipfile import ZipFile',
        'import sys',
        's="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
        'r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
        'tabs=["PRIVATE_TAB"]+(["Итоги"] if len(sys.argv)>2 else [])',
        'with ZipFile(sys.argv[1],"x") as z:',
        '  sheets="".join(f\'<sheet name="{name}" r:id="r{i}"/>\' for i,name in enumerate(tabs,1))',
        '  z.writestr("xl/workbook.xml",f\'<workbook xmlns="{s}" xmlns:r="{r}"><sheets>{sheets}</sheets></workbook>\')',
        '  links="".join(f\'<Relationship Id="r{i}" Type="{r}/worksheet" Target="worksheets/sheet{i}.xml"/>\' for i in range(1,len(tabs)+1))',
        '  z.writestr("xl/_rels/workbook.xml.rels","<Relationships>"+links+"</Relationships>")',
        '  for i,name in enumerate(tabs,1):',
        '    rows="" if i==2 and sys.argv[-1]=="round-book-empty" else "<row><c><v>PRIVATE_CELL</v></c></row>"*2',
        '    z.writestr(f"xl/worksheets/sheet{i}.xml",f\'<worksheet xmlns="{s}"><sheetData>{rows}</sheetData></worksheet>\')'
      ].join('\n'))
      require('node:child_process').execFileSync('python3',['-I','make_copy.py','input.xlsx'],{cwd:project})
      const bookBase=await fs.readFile(path.join(project,'input.xlsx'))
      for(const test of ['round-book','round-book-empty','round-book-stale']){
        mode=test;step=0
        const audit=await prompt('Проанализируй Excel, создай новый лист с итогами.\nAttached file: '+String.fromCharCode(96)+path.join(project,'input.xlsx')+String.fromCharCode(96))
        const checked=calls.filter(c=>c.mode===test)
        assert.equal(checked.length,3,audit.out)
        assert.equal(checked[2].model,'judge')
        assert(!checked.some(c=>/PRIVATE_TAB|PRIVATE_CELL/.test(c.messages)))
        assert.deepEqual(await fs.readFile(path.join(project,'input.xlsx')),bookBase)
        if(test==='round-book-empty')assert.doesNotMatch(checked[2].messages,/workbookCopy/)
        else assert.match(checked[2].messages,/workbookCopy.*populatedRows.*2/)
        if(test==='round-book')assert.match(audit.out,/структура копии Excel проверена/,audit.out)
        if(test==='round-book-stale')assert.match(audit.out,/книга изменилась во время проверки/,audit.out)
        assert.doesNotMatch(audit.out,/Astra Auto · выполнено/)
      }
      console.log('V213_COPY_OK added worksheet checked, no private values, empty and stale copies rejected')
      await scenario('round-deadline',{maxChildSeconds:2,maxReviewSeconds:2,maxTaskRequests:72,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
      const taskFor=()=> 'Исправь файл '+mode+'.txt в проекте и проверь результат.'
      const currentCalls=()=>calls.filter(c=>c.mode===mode)
      const resumedJob=await prompt(taskFor())
      assert.match(resumedJob.out,/Astra Auto · выполнено/,resumedJob.out)
      assert.equal((await api('/api/session/'+resumedJob.id+'/context')).data.filter(m=>m.type==='user').length,1)
      assert.deepEqual(currentCalls().map(c=>c.model),['gpt-6.2-sol','gpt-6.2-sol','gpt-6.2-sol','gpt-6.2-sol','judge'])
      assert.match(currentCalls()[2].messages,/first/)
      assert.match(currentCalls()[2].messages,/тайм-аут/iu)
      assert.match(currentCalls().at(-1).messages,/observedFiles.*second/)
      assert.deepEqual(reviewData(currentCalls().at(-1)).steps.map(s=>[!!s.timeout,s.operations.map(op=>op.tool)]),
        [[true,['patch']],[false,['patch']]])
      assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'second\n')
      mode='round-deadline-stale';step=0
      const changed=await prompt(taskFor())
      assert.equal(currentCalls().length,2,changed.out)
      assert.match(changed.out,/файл изменился или недоступен/)
      assert.doesNotMatch(changed.out,/· выполнено/)
      assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'external change')
      mode='round-deadline-replay';step=0
      const replayed=await prompt(taskFor())
      assert.doesNotMatch(replayed.out,/· выполнено/)
      assert.equal(currentCalls().length,3,replayed.out)
      assert.equal(await fs.readFile(path.join(project,mode+'.txt'),'utf8'),'first\n')
      mode='round-deadline-review';step=0
      const judged=await prompt(taskFor())
      assert.match(judged.out,/Astra Auto · выполнено/,judged.out)
      assert.deepEqual(currentCalls().map(c=>c.model),['gpt-6.2-sol','gpt-6.2-sol','judge','judge'])
      assert(currentCalls().slice(2).every(c=>!c.tools&&/observedFiles/.test(c.messages)))
      mode='round-stall';step=0
      const stalled=await prompt(taskFor())
      assert.match(stalled.out,/тайм-аут/u,stalled.out)
      assert.equal(currentCalls().length,2)
      console.log('V215_DEADLINE_OK same child after timeout, one parent turn, stale and duplicate writes blocked, review only, stall bounded')
      await checkPatchDeadline()
      await scenario('round-book-timeout',{maxChildSeconds:2,maxTaskRequests:72,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
      const goalCopy='Проанализируй Excel, создай новый лист с итогами.\nAttached file: '+String.fromCharCode(96)+path.join(project,'input.xlsx')+String.fromCharCode(96)
      const reviewed=await prompt(goalCopy)
      const bookCalls=()=>calls.filter(c=>c.mode==='round-book-timeout')
      assert.match(reviewed.out,/копия проверена/,reviewed.out)
      assert.match(reviewed.out,/после тайм-аута исполнителя/)
      assert.doesNotMatch(reviewed.out,/Продолжай|Astra: проверить/)
      assert.equal(bookCalls().length,3)
      assert.equal((await api('/api/session/'+reviewed.id+'/context')).data.filter(m=>m.type==='user').length,1)
      const copyPath=path.join(project,bookCalls()[0].messages.match(/Результат-[a-f0-9]{8}\.xlsx/u)[0])
      const before=await fs.stat(copyPath)
      await restart()
      const checkCopy=await prompt('Astra: проверить',[],reviewed.id)
      assert.match(checkCopy.out,/копия проверена/,checkCopy.out)
      assert.equal(bookCalls().length,3)
      assert.equal(bookCalls()[2].model,'judge')
      assert.equal(bookCalls()[2].tools,0)
      assert.match(bookCalls()[2].messages,/archiveChecked/)
      assert.doesNotMatch(bookCalls()[2].messages,/PRIVATE_TAB|PRIVATE_CELL|input.xlsx|Результат-|make_copy/)
      assert.equal((await fs.stat(copyPath)).mtimeMs,before.mtimeMs)
      assert.deepEqual(await fs.readFile(path.join(project,'input.xlsx')),bookBase)
      assert.match((await prompt('продолжай',[],reviewed.id)).out,/копия проверена/)
      await fs.appendFile(copyPath,'changed')
      assert.match((await prompt('продолжай',[],reviewed.id)).out,/изменились после проверки/)
      assert.equal(bookCalls().length,3)
      mode='round-book-timeout-mid';step=0
      const early=await prompt(goalCopy)
      assert.match(early.out,/копия проверена/,early.out)
      assert.equal(currentCalls().length,5,early.out)
      assert.equal(currentCalls().filter(c=>c.model==='judge').length,1)
      assert.match(currentCalls()[2].messages,/тайм-аут/iu)
      assert.equal(currentCalls()[4].tools,0)
      assert.deepEqual(await fs.readFile(path.join(project,'input.xlsx')),bookBase)
      // If the reviewer disappeared, a later explicit check can still
      // recover the old file after restart, without repeating the writer.
      mode='round-book-timeout-offline';step=0
      const offline=await prompt(goalCopy)
      assert.match(offline.out,/Нет доступной независимой проверки/,offline.out)
      assert.equal(currentCalls().length,2)
      await scenario(mode,{maxChildSeconds:2,maxTaskRequests:72,prefer:['fixture/gpt-6.2-sol','fixture/judge']})
      assert.match((await prompt('Astra: проверить',[],offline.id)).out,/Копия Excel найдена/)
      assert.equal(currentCalls().length,2)
      assert.match((await prompt('продолжай',[],offline.id)).out,/копия проверена/)
      assert.equal(currentCalls().length,3)
      assert.equal(currentCalls().at(-1).model,'judge')
      console.log('V215_RECOVERY_OK automatic review, timeout, restart, one blind read-only reviewer, no write or replay, stale copy blocked')
      const from=calls.length
      provider.models={[maxAuthor.name]:maxAuthor,judge:{...previousModels.judge,capabilities:{...def.capabilities,tools:false}}}
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('round-site',{maxTaskRequests:72,prefer:['fixture/gpt-6.3-astra','fixture/judge']})
      const goal='https://example.org/ делаем полное обновление сайта. Со всей информацией, файлами о заводе. Нужно сделать логотипы заново.'
      const site=await prompt(goal+'\nAttached file: '+String.fromCharCode(96)+path.join(root,'example.SKILL.md')+String.fromCharCode(96))
      const rounds=calls.slice(from)
      assert.match(site.out,/автопродолжений 1/iu,site.out)
      assert.match(site.out,/Внешний шаблон SKILL.md недоступен/)
      assert.match(site.out,/частично выполнено.*сверено файлов 1.*shell не подтверждены/,site.out)
      assert(rounds.at(-1).messages.includes('observedFiles')&&rounds.at(-1).messages.includes('Check-site'))
      assert(!rounds.some(r=>r.messages.includes('example.SKILL.md')))
      const resume=rounds.find(r=>r.messages.includes('Продолжай исходную задачу в этой же сессии'))
      assert(resume&&resume.messages.includes('native-notice')&&resume.messages.includes(goal))
      assert.equal(await fs.readFile(path.join(project,'check.html'),'utf8'),'<h1>Check-site</h1>\n')
      assert.equal(rounds.at(-1).model,'judge')
      mode='round-plan';step=0
      await fs.writeFile(path.join(project,'fixture-output.txt'),'HEAD-123\n'+'saved-file.txt\n'.repeat(520)+'TAIL-456\n')
      const firstPlan=calls.length
      const planOnly=await prompt(goal+' Используй input.txt.')
      const execution=calls.slice(firstPlan)
      assert.match(planOnly.out,/автопродолжений 1/iu,planOnly.out)
      assert(execution[0].messages.includes('первую рабочую страницу'))
      assert(execution[2].messages.includes('HEAD-123')&&execution[2].messages.includes('TAIL-456'))
      assert(execution[2].messages.includes('сокращён вывод shell'),'successful long shell results must be bounded')
      assert(execution[3].messages.includes('Перейди к реализации'))
      assert(execution.at(-1).messages.includes('sourceFiles')&&execution.at(-1).messages.includes('Prepared sample.'))
      assert(!rounds.at(-1).messages.includes('Prepared sample.'),'an unnamed read stays out of review')
      assert.equal(await fs.readFile(path.join(project,'after-plan.html'),'utf8'),'<main>Working page</main>\n')
      mode='round-permission';step=0
      const permission=await prompt(goal)
      assert.doesNotMatch(permission.out,/автопродолжений|Auto · выполнено/iu)
      assert(!calls.filter(c=>c.mode===mode).some(c=>c.messages.includes('Перейди к реализации')))
      console.log('BUILD_OK actionable step after a plan, bounded context, no implicit permission to write')
      await fs.writeFile(path.join(project,'check.cjs'),'// '+('test line '.repeat(16)+'\n// ').repeat(103)+'END_CHECK_SOURCE\nconsole.log("Manifest: 91 files")')
      for(const folder of ['good','broken'])await fs.mkdir(path.join(project,folder))
      await fs.writeFile(path.join(project,'good','page.html'),'<html><title>Other</title><body>Page</body></html>')
      await scenario('round-static',{maxTaskRequests:120,detailedReports:false,prefer:['fixture/gpt-6.3-astra','fixture/judge']})
      const success=await prompt(goal)
      assert.match(success.out,/Astra Auto · выполнено · [\d\u202f]+ ток\. без кэша · gpt-6.3-astra Max [\d\u202f]+ \([\d,]+%\) · проверка judge [\d\u202f]+ \([\d,]+%\)$/,success.out)
      assert(calls.at(-1).messages.includes('siteBuild')&&calls.at(-1).messages.includes('pages'))
      const beforeRecheck=calls.length
      assert.match((await prompt('Astra: проверить',[],success.id)).out,/Содержимое совпадает/)
      await fs.rename(path.join(project,'good','page.html'),path.join(project,'good','moved.html'))
      const missingPage=await prompt('Astra: проверить',[],success.id)
      assert.match(missingPage.out,/не найдено файлов — 1/,missingPage.out)
      await fs.rename(path.join(project,'good','moved.html'),path.join(project,'good','page.html'))
      assert.equal(calls.length,beforeRecheck)
      console.log('V21_DISK_OK local recheck detects lost files without model calls')
      mode='round-static-broken';step=0
      const broken=await prompt(goal)
      assert.doesNotMatch(broken.out,/Astra Auto · выполнено|токены|Запросы|операций:/)
      assert(!calls.at(-1).messages.includes('siteBuild'))
      await fs.mkdir(path.join(project,'other'))
      mode='round-recheck';step=0
      const checkedAgain=await prompt(goal)
      assert.match(checkedAgain.out,/Astra Auto · выполнено · [\d\u202f]+ ток\. без кэша · gpt-6.3-astra Max [\d\u202f]+ \([\d,]+%\) · проверка judge [\d\u202f]+ \([\d,]+%\)$/,checkedAgain.out)
      assert(calls.at(-1).messages.includes('END_CHECK_SOURCE')&&calls.at(-1).messages.includes('testReported')&&calls.at(-1).messages.includes('previewReads'))
      assert.match(checkedAgain.out,/Охват уточнён/)
      assert.deepEqual(calls.slice(-3).map(c=>[c.model,c.tools]),[['judge',0],['gpt-6.3-astra',0],['judge',0]])
      await fs.unlink(path.join(project,'other','index.html'))
      mode='round-recheck-block';step=0
      const vetoed=await prompt(goal)
      assert.match(vetoed.out,/рецензент отклонил результат/,vetoed.out)
      assert.doesNotMatch(vetoed.out,/Auto · выполнено/)
      const atVeto=calls.length
      mode='round-recheck-continue';step=0
      const finished=await prompt('Продолжай',[],vetoed.id)
      assert.match(finished.out,/Охват уточнён.*Astra Auto · выполнено/s,finished.out)
      assert.deepEqual(calls.slice(atVeto).map(c=>[c.model,c.tools]),[['gpt-6.3-astra',0],['judge',0]])
      console.log('REPORT_OK correction and fresh veto-capable review were both tool-free')
      await fs.mkdir(path.join(project,'again'))
      await fs.copyFile(path.join(project,'good','page.html'),path.join(project,'again','page.html'))
      mode='round-static-veto';step=0
      const beforeProbe=calls.length
      await prompt('Astra: маршрут Напиши стих',[],success.id)
      assert.equal(calls.length,beforeProbe)
      const rejected=await prompt('мне хочется более премиального. и чтобы оформление с точки зрения расположения было лучше',[],success.id)
      assert(calls[beforeProbe].tools>0&&calls[beforeProbe].messages.includes(goal)&&!calls[beforeProbe].messages.includes('Напиши стих'))
      assert.match(rejected.out,/рецензент отклонил результат/)
      const priorCalls=calls.length
      mode='round-static-retry';step=0
      const recovered=await prompt('Astra: рецензия',[],rejected.id)
      assert.match(recovered.out,/Astra Auto · выполнено · [\d\u202f]+ ток\. без кэша · gpt-6.3-astra Max [\d\u202f]+ \([\d,]+%\) · проверка judge [\d\u202f]+ \([\d,]+%\)$/,recovered.out)
      assert.equal(calls.length,priorCalls+1)
      assert(calls.at(-1).messages.includes('siteBuild')&&calls.at(-1).tools===0)
      await fs.mkdir(path.join(project,'rebuilt'))
      await fs.writeFile(path.join(project,'build.cjs'),"require('node:fs').writeFileSync('rebuilt/index.html','<html><title>Updated</title><body>Build</body></html>')")
      mode='round-rebuild';step=0
      const buildOnly=await prompt(goal)
      assert.match(buildOnly.out,/Astra Auto · выполнено/,buildOnly.out)
      assert(calls.at(-1).messages.includes('siteBuild'))
      mode='round-rebuild-stale';step=0
      const staleBuild=await prompt(goal)
      assert.doesNotMatch(staleBuild.out,/Astra Auto · выполнено/)
      assert(!calls.at(-1).messages.includes('siteBuild'))
      console.log('SITE_OK local link validation required even after a successful command and positive review')
      shipped.agents['astra-auto'].permissions.pop()
      console.log('ROUNDS_OK real background shell wake, optional template, same-session continuation, saved page and review')
    }
    provider.models=previousModels
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await scenario('reviewDown')
    const failedReview=await prompt('Исправь код в файле scratch.txt.')
    assert.match(failedReview.out,/Этап проверки.*HTTP 503/s)
    assert.match(failedReview.out,/Выполнено/)
    const before=calls.length
    const checked=await prompt('Astra: проверить',[],failedReview.id)
    assert.match(checked.out,/Ответ исполнителя до проверки/)
    assert.equal(calls.length,before)
    await scenario('recover')
    const retried=await prompt('Astra: рецензия',[],failedReview.id)
    assert.match(retried.out,/Astra Auto · выполнено/)
    assert.deepEqual(calls.slice(before).map(c=>c.model),['judge'])
    assert.equal(calls.at(-1).tools,0)
    console.log('RC7_HOST_OK recovery from persisted worker runs only a read-only judge')
    console.log('RC7_HOST_OK review failure preserves actual draft and blocks execution replay')
    const astra='gpt-6.3-astra',sol='gpt-6.2-sol',tech='gpt-6.1-sol',terra='gpt-6.1-terra'
    const variants=['low','medium','high','xhigh','max'].map(id=>({id,settings:{reasoningEffort:id}}))
    provider.models=Object.fromEntries([astra,sol,tech,terra].map(name=>[name,{...def,name,variants,capabilities:{...def.capabilities,input:['text','image']}}]))
    await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
    await scenario('creative',{prefer:[]})
    const cutoff=calls.length
    const mixed='Создай дизайн сайта и реализуй его в файле creative.html'
    const prediction=await prompt('Astra: маршрут '+mixed)
    const forecast=JSON.parse(prediction.out)
    const afterPreview=await prompt('Продолжай',[],prediction.id)
    assert.match(afterPreview.out,/без префикса/)
    assert.equal(forecast.mode,'preview')
    assert.equal(forecast.requests,0)
    const missing=await prompt('Придумай слоган. Используй только GPT-9.9 Astra Max')
    assert.match(missing.out,/недоступен/)
    assert.equal(calls.length,cutoff)
    const implemented=await prompt(mixed)
    const live=calls.slice(cutoff)
    assert.match(implemented.out,/Astra Auto · выполнено/)
    assert.match(implemented.out,/оценка замысла/)
    assert.equal(await fs.readFile(path.join(project,'creative.html'),'utf8'),'<h1>Orange</h1>\n')
    const routes=live.map(c=>'fixture/'+c.model+'#'+c.effort)
    assert.deepEqual(routes,[astra+'#max',sol+'#xhigh',sol+'#xhigh',astra+'#xhigh',tech+'#high'].map(x=>'fixture/'+x))
    assert.deepEqual([...new Set(routes)],forecast.stages.map(x=>x.route))
    assert.deepEqual(live.map(c=>c.tools>0),[false,true,true,false,false])
    assert(live.slice(1).every(c=>c.messages.includes('CONCEPT-ORANGE')))
    assert(live.slice(3).every(c=>c.messages.includes('observedFiles')&&c.messages.includes('<h1>Orange</h1>')))
    console.log('RC8_HOST_OK preview sends zero, explicit unavailable hard pin stops, concept → patch → design → independent technical readback',routes)
    mode='creative-veto'
    const vetoStart=calls.length
    const veto=await prompt(mixed.replace('creative.html','creative-veto.html'))
    assert.match(veto.out,/Этап оценки дизайна/)
    assert.doesNotMatch(veto.out,/Astra Auto · выполнено/)
    assert.equal(calls.length-vetoStart,4)
    assert.equal(await fs.readFile(path.join(project,'creative-veto.html'),'utf8'),'<h1>Orange</h1>\n')
    const checkpoint=await prompt('Astra: проверить',[],veto.id)
    assert.match(checkpoint.out,/RESULT-ORANGE/)
    assert.match(checkpoint.out,/По журналу patch затронуты «creative-veto.html»/)
    assert.equal(calls.length-vetoStart,4)
    console.log('RC8_HOST_OK design veto preserves original worker/checkpoint, never replays write')
    mode='creative-image'
    const startImage=calls.length
    const png='iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nO3NMQ0AAAgDsOlBMWI5UMFB0qR/M12nIhAIBAKBQCAQCL4EC04r+FutZ+qpAAAAAElFTkSuQmCC'
    const image=await prompt('Придумай интерьер квартиры по референсу. Используй Astra Max',[{uri:'data:image/png;base64,'+png,name:'fixture.png'}])
    assert.match(image.out,/Astra Auto · выполнено/)
    assert.equal(calls.length-startImage,2)
    assert.deepEqual(calls.slice(startImage).map(c=>c.model+'#'+c.effort),[astra+'#max',sol+'#high'])
    assert(calls.slice(startImage).every(c=>c.messages.includes(png)&&!c.tools))
    console.log('RC8_HOST_OK remote vision input survived both stages, direct effort verified')
    const remote=require('./phone-image.cjs')().toString('base64')
    const photo=[{name:'mobile.png',uri:'data:image/png;base64,'+remote}]
    const mobileTask='Придумай интерьер квартиры по референсу. Используй Astra Max'
    const beforeMobile=calls.length
    const previewPhoto=JSON.parse((await prompt('Astra: маршрут '+mobileTask,photo)).out)
    assert.equal(previewPhoto.requests,0)
    assert.equal(previewPhoto.blocked,false)
    assert.equal(calls.length,beforeMobile)
    const mobile=await prompt(mobileTask,photo)
    assert.match(mobile.out,/Astra Auto · выполнено/,mobile.out)
    const flowPhoto=calls.slice(beforeMobile)
    assert.equal(flowPhoto.length,2)
    assert.deepEqual(flowPhoto.map(c=>'fixture/'+c.model+'#'+c.effort),previewPhoto.stages.map(x=>x.route))
    // OpenCode 2.6.7 may recompress PNG photos into JPEG after our
    // session.prompt call. Both HTTP inputs must have the same image.
    const sent=flowPhoto.map(c=>c.messages.match(/data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)/)?.[1])
    assert(flowPhoto.every(c=>!c.tools))
    assert(sent[0]&&sent[0]===sent[1])
    if(sent[0]!==remote){
      const jpeg=Buffer.from(sent[0],'base64')
      assert.equal(jpeg.readUInt16BE(0),0xffd8)
      const sof=jpeg.indexOf(Buffer.from([0xff,0xc0]))
      assert(sof>0)
      assert.equal(jpeg.readUInt16BE(sof+5),320)
      assert.equal(jpeg.readUInt16BE(sof+7),320)
    }
    console.log('RC24_MOBILE_OK 300 KiB PNG, forecast with zero sends, same 320x320 image delivered to both stages')
    await fs.writeFile(path.join(project,'render.png'),Buffer.from(png,'base64'))
    mode='creative-screen';step=0
    const snapshot=calls.length
    const screen=await prompt(mixed.replace('creative.html','creative-screen.html')+'. Сверь с render.png')
    assert.match(screen.out,/оценка изображения/)
    assert.equal(calls.length-snapshot,6)
    assert(calls.at(-2).messages.includes(png)&&!calls.at(-1).messages.includes(png))
    assert.equal(calls.at(-2).tools,0)
    console.log('RC8_HOST_OK inline screenshot evidence reached only design critic after worker')
    mode='empty'
    const beforeEmpty=calls.length
    const empty=await prompt('Верни только JSON-массив отрицательных чисел из 1, 2, 3. Нужна независимая проверка.')
    assert.equal(empty.out,'[]')
    assert.equal(calls.length-beforeEmpty,2)
    assert.notEqual(calls.at(-1).model,calls.at(-2).model)
    assert(calls.at(-1).messages.includes('Реши исходную задачу независимо'))
    assert(!calls.at(-1).messages.includes('\"answer\"'))
    console.log('RC8_HOST_OK valid empty array independently reproduced without a third call')

    mode='creative-entry'
    const entryStart=calls.length
    const entry=await prompt('Придумай необычную входную группу жилого дома. Без сети, без записи.')
    assert.match(entry.out,/Astra Auto · выполнено/)
    await prompt('Astra: исследование',[],entry.id)
    const refined=await prompt('Во втором варианте больше света',[],entry.id)
    assert.match(refined.out,/Astra Auto · выполнено/)
    assert.deepEqual(calls.slice(entryStart).map(c=>c.model+'#'+c.effort),[astra+'#max',sol+'#high',astra+'#max',sol+'#high'])
    assert(calls.slice(entryStart).every(c=>!c.tools&&!c.messages.includes('journal')&&!c.messages.includes('Astra: исследование')))
    assert(calls.at(-2).messages.includes('Без сети, без записи.'))
    console.log('RC9_HOST_OK entrance and follow-up use Astra Max, separate Sol High, no diagnostics in prompts')
    const priorCalls=calls.length
    const research=await prompt('Astra: исследование')
    const report=JSON.parse(research.out)
    assert(report.verified&&report.saved&&report.requests===0&&!report.applied)
    assert.equal(report.forecast.forecasts[0].stages[0].route,'fixture/'+astra+'#max')
    const beforeStats=JSON.parse((await prompt('Astra: статистика')).out).summary
    assert(beforeStats.turns>0&&beforeStats.requests>0&&beforeStats.reviews>0)
    assert(!JSON.stringify(beforeStats).match(/ORANGE|scratch|gpt-|fixture|sessionID|prompt/i))
    assert.equal((await prompt('Вычисли: 321 × 123')).out,'39483')
    const afterStats=JSON.parse((await prompt('Astra: stats')).out).summary
    assert.equal(afterStats.turns,beforeStats.turns+1)
    assert.equal(afterStats.requests,beforeStats.requests)
    assert.equal(calls.length,priorCalls)
    await fs.writeFile(path.join(config,'astra-auto-policy.json'),JSON.stringify({...policy,research:false}))
    assert.equal(JSON.parse((await prompt('Astra: stats')).out).summary,null)
    assert.equal(JSON.parse((await prompt('Astra: research')).out).saved,false)
    assert.equal(calls.length,priorCalls)
    console.log('RC9_HOST_OK offline journal, eligible catalog, bounded statistics, zero inference')
    // Equal policy, same independent critic. Historical evidence is obtained
    // through ordinary child sessions while the larger writer was unavailable.
    const peer='gpt-6.2-astra'
    const q=n=>'Придумай название для отеля у озера '+n+'.'
    const rules={maxRequests:2,prefer:[],preferByKind:{code:['fixture/'+sol]}}
    const originalCount=calls.length
    for(const writer of [peer,astra]){
      provider.models=Object.fromEntries((writer===peer?[peer,sol]:[astra,peer,sol]).map(name=>[name,{...def,name,variants}]))
      await fs.writeFile(path.join(project,'opencode.jsonc'),JSON.stringify(shipped))
      await scenario('peer-route',rules)
      for(let n=0;n<5;n++){
        const result=await prompt(q(n+(writer===peer?0:5)))
        assert.match(result.out,/Белая линия/,result.out)
        assert.deepEqual(calls.slice(-2).map(x=>x.model),[writer,sol])
      }
    }
    await scenario('peer-veto',rules)
    const predicted=JSON.parse((await prompt('Astra: маршрут '+q(11))).out)
    assert.equal(predicted.adaptation?.reason,'review-token-tie',JSON.stringify(predicted))
    assert.equal(calls.length-originalCount,20)
    const vetoed=await prompt(q(11))
    assert.match(vetoed.out,/НЕ ПРИНЯТО/)
    assert.deepEqual(calls.slice(-2).map(c=>'fixture/'+c.model+'#'+c.effort),predicted.stages.map(s=>s.route))
    const restored=JSON.parse((await prompt('Astra: маршрут '+q(12))).out)
    assert.equal(restored.stages[0].route.split('#')[0],'fixture/'+astra)
    assert(!restored.adaptation)
    const meter=JSON.parse((await prompt('Astra: эффективность json')).out)
    assert.equal(meter.requests,0)
    assert(meter.summary.total.reviewRework>=1)
    assert.doesNotMatch(JSON.stringify(meter),/fixture|gpt-|озера|Белая линия/)
    assert.equal(calls.length-originalCount,22)
    console.log('RC23_REVIEW_HOST_OK real child sessions, equal effort, matching forecast after restart, one veto revokes promotion')
  }finally{
    if(host&&host.exitCode===null){const done=once(host,'exit');host.kill();await done}
    endpoint.closeAllConnections();endpoint.close()
    await fs.rm(root,{recursive:true,force:true})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})

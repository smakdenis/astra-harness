const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const root='../package/project/.opencode/plugins/astra-auto/'
const {analyse,answerStatus,validate}=require(root+'core.ts')
const {scene,referencedArt,planDelivery,toolRefusal}=require(root+'artifacts.ts')
const {eventReceipt,unpack,publish,renderer}=require(root+'delivery.ts')
const story='**Общий стиль:** бумажная аппликация, белая сова.\n## Комикс 1. «Почта»\n**Кадр 1.** Вылет в 7 утра.\n**Кадр 2.** Письмо.\n## Комикс 2. «Порт»\n**Кадр 1.** На море.'
const q='Сгенерируй первый кадр первого комикса из нашей раскадровки через ChatGPT Images. Сохрани как postcard.png.'
const goal='Сделай 5 комиксов из 9 картинок про сову.'
const denied='Понял, но в этом чате у меня нет инструмента генерации изображений, поэтому я не могу выдать PNG. Уточни тему.'
test('a visual correction retains the original brief across legacy failures and unrelated drafts',()=>{
  const turns=[{text:goal},{text:'ну конечно же картинки должны быть',previousReply:story},
    {text:'ты должен сгенерить картинки',previousReply:denied},{text:'дальше',previousReply:denied},
    {text:'пришли комикс 3',previousReply:'Не по теме'},{text:q}]
  for(let n=1;n<=turns.length;n++)assert.equal(analyse(turns.slice(0,n)).startIndex,0)
  const task=analyse(turns)
  assert.equal(task.kind,'creative')
  assert(task.tools&&task.independent)
  assert.deepEqual(task.delivery.files,[{name:'postcard.png',format:'png'}])
  assert.equal(task.delivery.images,1)
  assert.equal(analyse([{text:goal}]).delivery.images,5)
  assert(!analyse([...turns,{text:'дальше'}]).delivery)
  assert.equal(analyse([...turns,{text:'Новая задача: создай кота на фото'}]).startIndex,turns.length)
  const ref=referencedArt(q,goal,true,[story,denied,'<svg>unrelated'])
  assert(ref.explicit)
  assert.match(ref.scene,/белая сова/)
  assert.match(ref.scene,/Вылет/)
  assert.doesNotMatch(ref.scene,/Письмо|Порт|инструмент|svg/)
  assert.match(scene('кадр 1 комикс 2',story),/На море/)
  assert(!scene('кадр 3 комикс 2',story))
  assert(referencedArt(q,q,false,[]).missing,'pending host rewind discarded storyboard')
  assert(referencedArt(q,goal,true,[denied,'unrelated']).missing)
  assert(!referencedArt(q.replace('через ChatGPT Images',''),goal,true,[story]).explicit)
})
test('refusal is not delivered, but a translation of a refusal still can be',()=>{
  assert(toolRefusal(denied))
  const t=analyse([{text:'Сгенерируй картинку'}])
  assert.equal(answerStatus(t,denied),'не выполнено')
  assert(!validate(t,denied).ok)
  assert.equal(answerStatus(analyse([{text:'Перефразируй: '+denied}]),denied),undefined)
  assert(!toolRefusal('Вот документ. Создать папку не удалось.'))
})
test('only explicit new deliverables and safe filenames reach publishing',()=>{
  for(const s of ['Как создать картинку?','Сделай промпт для картинки','Создай сценарий комикса',
    'Сгенерируй только текст про комикс','Переведи: создай x.pdf','Создай картинку, без записи',
    'Не создавай картинку','Создай картинку без инструментов','Сделай сайт с картинками',
    'Создай файл example.txt с точным содержимым:\nhello','Создай скрипт для генерации изображений',
    'Создай файл notes.txt с описанием проекта','Прочитай каталог.xlsx и создай результат.xlsx']){
    assert(!analyse([{text:s}]).delivery,s)
  }
  for(const s of ['Создай ../out.pdf','Создай файл C:\\hidden\\out.pdf','Создай файл aux.pdf','Создай .secret.txt','Создай X.docx и x.docx'])
    assert(planDelivery(s,s)?.error,s)
  assert(analyse([{text:'Сделай картинку кота без сети'}]).noNetwork)
  assert(analyse([{text:'Сделай картинку кота без shell'}]).noShell)
  assert(!analyse([{text:'Создай файл x.pdf',files:[{uri:'file:///source.txt'}]}]).delivery)
  assert.deepEqual(analyse([{text:'Создай файлы x.pdf, z.pptx, t.csv, Демо.xlsx и mark.svg'}]).delivery.files.map(f=>f.format),['pdf','pptx','csv','xlsx','svg'])
})
test('planner cannot supply a new path or omit/repeat data, duplicate JSON keys are rejected',()=>{
  const files=[{name:'brief.md',format:'md'}]
  assert.equal(unpack('{"items":[{"names":["brief.md"],"text":"hello"}]}',files).size,1)
  for(const bad of ['{"items":[]}','{"items":[{"names":["a/brief.md"]}]}','{"items":[{"names":["brief.md","brief.md"]}]}','{"items":[],"items":[{"names":["brief.md"]}]}'])
    assert.throws(()=>unpack(bad,files))
})
test('only a completed, identified local tool operation can back an image receipt',()=>{
  const start={type:'thread.started',thread_id:'11223344-2233-4455-6677-8899aabbccdd'}
  const call={type:'item.completed',item:{type:'tool_call'}}
  const finish={type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:75,output_tokens:55,reasoning_output_tokens:25}}
  const parse=(...events)=>eventReceipt(events.map(e=>JSON.stringify(e)).join('\n'))
  assert.deepEqual(parse(start,call,finish).tokens,{input:25,output:30,reasoning:25,cache:{read:75,write:0}})
  for(const log of [[start,finish],[start,call],[start,start,call,finish],[{...start,thread_id:'../foo'},call,finish],
    [start,{type:'error'},call,finish],[start,{type:'item.completed',item:{type:'agent_message',text:'out.png'}},finish]])
    assert.throws(()=>parse(...log))
})
test('publication is exclusive, including symlinks, no overwrite or escape',async t=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'astra-file-')))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  let n=0
  const save=(file,data)=>publish(dir,file,Buffer.from(data),()=>n++)
  await save('demo.txt','first')
  await assert.rejects(save('demo.txt','second'))
  await assert.rejects(save('../unauthorized.txt','third'))
  if(process.platform!=='win32'){
    await fs.symlink(path.join(dir,'demo.txt'),path.join(dir,'shadow.txt'))
    await assert.rejects(save('shadow.txt','fourth'))
  }
  assert.equal(await fs.readFile(path.join(dir,'demo.txt'),'utf8'),'first')
  assert.equal(n,1)
})
test('production codecs reopen Cyrillic, rubles and office containers, reject unsafe formats',{skip:!process.env.ASTRA_FILES_PYTHON},async()=>{
  const files=['txt','md','csv','svg','json','xlsx','docx','pptx','pdf','png','jpg','webp'].map(format=>({name:'demo.'+format,format}))
  const run=await renderer(os.tmpdir(),files,new AbortController().signal)
  const data={text:'Смета',title:'Проект',value:{amount:1500},sections:[{heading:'Каталог',body:'Размер 20×30 см. Цена 1500 ₽'}],rows:[['Предмет','Цена'],['Лист',1500]]}
  for(const f of files.slice(0,9)){
    const info=await run(f,f.format==='svg'?{text:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><circle cx="8" cy="8" r="4"/></svg>'}:data)
    assert(info.raw.length>2&&info.detail.length)
    if(['xlsx','docx','pptx'].includes(f.format))assert.equal(info.raw.toString('ascii',0,2),'PK')
    if(f.format==='pdf')assert.equal(info.raw.toString('ascii',0,4),'%PDF')
  }
  for(const text of ['<script/>','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6 6"><rect onload="bad()"/></svg>',
    '<!DOCTYPE svg><svg/>','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6 6"><path fill="url(http://example.invalid)"/></svg>'])
    await assert.rejects(run(files[3],{text}))
  for(const f of [files[2],files[5]])await assert.rejects(run(f,{rows:[['x'],[' =1+1']]}))
  await assert.rejects(run(files[9],{image:Buffer.from('not PNG').toString('base64')}))
})

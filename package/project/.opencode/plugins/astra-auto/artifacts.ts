// Only the current user's imperative can authorize a new output. Never infer
// paths or write authority from replies, attachments, summaries or quoted data.
export type Output={name:string;format:string;automatic?:boolean}
export type Delivery={latent?:true;files:Output[];images:number;error?:string}
const visual=/(?:комикс|раскадровк|картин(?:к|ок)|изображени|иллюстраци|рисунок|рисунк|кадр(?:а|ов|ы)?(?!\p{L})|\b(?:comic|picture|image|illustration|storyboard)s?\b)/iu
const imperative=/^(?:(?:ну|а|и|теперь|давай|пожалуйста|для проверки|ты должен|нужно|надо|хочу чтобы ты|please|now)[, ]+)*(?:сгенер(?:ируй(?:те)?|ировать|ить|и)|создай(?:те)?|создать|сделай(?:те)?|сделать|нарисуй(?:те)?|нарисовать|отрисуй|сохрани(?:те)?|подготовь|собери|выгрузи|экспортируй|generate|draw|render|make|create|save|export)(?=[\s:,])/iu
const negated=/[?？]|(?:не|без)\s+(?:сгенер|генер|созда|рису|сохра|файл|запис|выгруз|картинок|изображени)|(?:только|лишь|сначала)\s+(?:текст|описани|сценари|промпт|план|иде[ию]|код)|(?:prompt|text) only|do not (?:generate|create|save|write|draw)|don['’]t (?:generate|create|save|write|draw)/iu
const meta=/(?:сделай перевод|(?:анализ|описание|обзор|разбор|проверку|разметку) (?:картин|изображени|фотограф)|описани\p{L}* проекта|(?:из|по) (?:всему )?проект\p{L}*|(?:в|из) папк|по (?:данным|материалам) из|из вложени|промпт|сценари[йя]|инструкци[юя]|шаблон запроса|генератор|скрипт|скрипта|функци[юя]|(?:веб-)?сайт|приложение|исходник|\b(?:prompt|script|tool|website|app|code|function|api|plugin)\b)/iu
const correction=/^(?:(?:ну|да|же|конечно|ведь|именно|а|и|тут|там|теперь|обязательно|ты должен)[, ]+)*(?:(?:должны быть|нужны|сгенер(?:ируй|ить|ировать)|нарисуй|сделай|создай|давай)\s+)?(?:сами |эти |те |уже |все )?(?:картинки|изображения|иллюстрации|кадры)(?:\s+(?:должны быть|нужны|к ним|для них|по ним|тоже))?[.!,… ]*$/iu
export function artFollow(q:string,goal:string){
  return visual.test(goal)&&(correction.test(q)||visual.test(q)&&/(?:\b(?:previous|above|our)\b|наше[йг]|из (?:эт|т)|(?:перв|втор|трет|следующ|последн)\p{L}* (?:кадр|комикс)|(?:кадр|комикс)\s*№?\s*\d|по (?:этой )?раскадровке)/iu.test(q))
}
export function toolRefusal(s:string){
  const first=s.replace(/[*_#]/g,"").trim().slice(0,500)
  return /^(?:(?:понял[аи]?|да|нет|к сожалению|извини(?:те)?|но|сейчас|здесь|в этом чате|в текущем режиме|у меня|я|sorry|unfortunately|but|i)[,!. —-]+){0,7}(?:нет (?:доступа к )?(?:инструмент|генератор|возможности)|не (?:могу|умею|получилось|удалось) (?:напрямую |здесь |честно |сам(?:а)? )*(?:созда|сгенер|выдать|прикреп|сохрани|нарисова)|(?:cannot|can['’]t|don['’]t have (?:access to )?(?:a |an )?)(?:\s*(?:generate|create|save|attach|image|tool)))/iu.test(first)
}
export function fileOrder(q:string){
  return imperative.test(q)&&!negated.test(q)&&!meta.test(q)&&/(?:^|\s)файл(?:ы|а|ов)?(?:\s|$)|\bfiles?\b/iu.test(q)
}
export const latentRoute="local/Astra-LSP"
export const latentMarker=(q:string)=>/(?:^|\n)[ \t]*@lsp\b/iu.test(q)
export const imageRoute="openai/ChatGPT Images"
export function deliveryCalls(d:Delivery){
  return Number(d.images>0)+d.images+Number(d.files.length>d.images)
}
const raster=/^(?:png|jpeg|jpg|webp)$/i
export const isRaster=(f:Output)=>raster.test(f.format)
const formatRe=/(?<![\p{L}\d_])(?:txt|md|csv|json|svg|xlsx|docx|pptx|pdf|png|jpe?g|webp)(?![\p{L}\d_])/giu
export function planDelivery(q:string,goal:string):Delivery|undefined{
  if(/^(?:экспортируй|сохрани|выгрузи|export|save)\s+(?:(?:эту|готовую|это|готовое|the|this)\s+)?(?:картинк|изображени|фотограф|фото|image|picture|photo).{0,30}\s(?:в|как|as|to)\s+\S*(?:png|jpe?g|webp)\b/iu.test(q))return
  const follow=correction.test(q)&&visual.test(goal)
  if(/(?:только текст|только идея|не рисуй|не отрисовывай|без (?:генерации|отрисовки|картинок|иллюстраций)|text only|do not draw|no images)/iu.test(q))return
  if(!(imperative.test(q)||follow)||negated.test(q)||meta.test(q)||/из (?:файла|книги|таблицы)|(?:измени|обнови|переименуй|удали|открой|прочитай|отправь|загрузи|прикрепи|вставь в|на основе файла|содержимым:)|\b(?:existing|from file|read|delete|update|upload)\b/iu.test(q))return
  const head=q.split(/(?:\s[:—]\s|\n)/u,1)[0].replace(/[«»"“”\x60]/gu,"")
  const explicit=[...head.matchAll(formatRe)]
  const files:Output[]=[]
  const fail=(error:string)=>({files:[],images:0,error})
  if(/[«"“\x60][^»"”\x60\n]{1,120}\s[^»"”\x60\n]*\.(?:txt|csv|json|md|pdf|xlsx|pptx|docx|svg|jpe?g|png|webp)[»"”\x60]/iu.test(q))return fail("Укажи имена новых файлов без пробелов.")
  for(const match of explicit){
    const fmt=match[0].toLowerCase(),before=head.slice(0,match.index)
    const name=before.endsWith(".")?before.slice(0,-1).match(/[^\s,;:]+$/u)?.[0]:undefined
    if(before.endsWith(".")&&(!name||!/^[\p{L}\d_][\p{L}\d_.-]{0,80}$/u.test(name)||name.includes("..")||/(?:^|[\\/])(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/iu.test(name)||before.endsWith(":"+name+".")))
      return fail("Нужно простое имя нового файла в корне проекта.")
    if(!name&&files.some(f=>f.format===fmt))continue
    files.push(name?{name:name+"."+match[0],format:fmt}:{name:"Astra."+fmt,format:fmt,automatic:true})
  }
  if(!files.length){
    if(visual.test(q)||/(?:логотип|постер|афишу|обложку|портрет|пейзаж|^нарисуй )/iu.test(q))files.push({name:"Astra.png",format:"png"})
    else if(/(?:\bexcel\b|эксель|экселе|электронную таблицу)/iu.test(q))files.push({name:"Astra.xlsx",format:"xlsx"})
    else if(/(?:\bword\b|ворд[ае]?|текстовый документ)/iu.test(q))files.push({name:"Astra.docx",format:"docx"})
    else if(/(?:\bpowerpoint\b|презентаци[юя])/iu.test(q))files.push({name:"Astra.pptx",format:"pptx"})
    else if(/текстов\p{L}* файл|text file/iu.test(q))files.push({name:"Astra.txt",format:"txt"})
    else return
    files[0].automatic=true
  }
  const images=files.filter(isRaster).length
  if(images){
    const count=/(?:^|\s)(\d{1,3}|дв[ае]|три|четыре|пять|two|three|four|five)\s+(?:разн\p{L}* )?(?:картин|изображени|иллюстраци|комикс|кадр|рисунк|постер|pictures?|images?|comics?)/iu.exec(follow?goal:q)
    const words:Record<string,number>={две:2,два:2,три:3,четыре:4,пять:5,two:2,three:3,four:4,five:5}
    const page=/(?:комикс\p{L}* (?:из|на) |одн\p{L}* (?:страниц|лист)|single page)/iu.test(follow?goal:q)&&!/комикс/iu.test(count?.[0]??"")
    const n=count&&!page?(words[count[1].toLowerCase()]??Number(count[1])):images
    if(n<1||n>12)return fail("Запрошенная серия превышает лимит файлов за ход. Укажи нужные кадры или страницы.")
    if(n!==images&&images!==1)return fail("Количество изображений и имён файлов расходится.")
    if(n>1&&images===1){
      const f=files.find(isRaster)!
      const stem=f.name.slice(0,-f.format.length-1)
      files.splice(files.indexOf(f),1,...Array.from({length:n},(_,i)=>({...f,name:stem+"-"+(i+1)+"."+f.format})))
    }
  }
  if(files.length>12||new Set(files.map(x=>x.name.toLowerCase())).size!==files.length)return fail("Проверь количество и имена новых файлов.")
  if(latentMarker(q)){
    if(!/\n[ \t]*@lsp$/iu.test(q.trim())||(q.match(/@lsp\b/giu)??[]).length!==1||
      /chatgpt\s*images?|чатгпт\s*имейдж/iu.test(q)||files.length!==1||files[0].format!=="png")
      return fail("Для LSP нужен один новый PNG и отдельная последняя строка @lsp, без выбора других генераторов.")
    return {files,images:1,latent:true}
  }
  return {files,images:files.filter(isRaster).length}
}

// Send an explicitly referenced scene and its style, never a transcript or
// a previous worker's commands. A numbered panel must resolve unambiguously.
export function scene(q:string,story:string){
  const clean=story.split(/\n\nAstra Auto [·—]/u)[0].replace(/[*#]/gu,"").trim()
  if(!clean||toolRefusal(clean)||/<svg|[\x60]{3}|(?:api.?key|password|секрет|пароль|bearer)/iu.test(clean))return
  const num=(key:string)=>{
    const m=new RegExp("(?:(перв|втор|трет|четв[её]рт|пят)\\p{L}*\\s+"+key+"|"+key+"\\p{L}*\\s*№?\\s*(\\d{1,2}))","iu").exec(q)
    if(m)return m[2]?Number(m[2]):["перв","втор","трет","четверт","пят"].indexOf(m[1].toLowerCase().replace("ё","е"))+1
  }
  const comic=num("комикс"),panel=num("кадр")
  const chapters=clean.split(/(?=^[ \t]*Комикс\s+\d+\b)/gimu).filter(v=>v.trim())
  const chapter=chapters.find(v=>new RegExp("^\\s*Комикс\\s+"+(comic??1)+"\\b","iu").test(v))
  if(comic&&!chapter||!chapter&&!panel&&!/(?:кадр|раскадровк|стиль:|сцена|storyboard|panel)/iu.test(clean))return
  const body=chapter??clean
  const style=clean.match(/(?:^|\n)(?:общий )?стиль\s*:[^\n]{1,700}/iu)?.[0]
  if(panel){
    const frames=body.split(/(?=^[ \t]*Кадр\s+\d+\b)/gimu)
    const frame=frames.find(v=>new RegExp("^\\s*Кадр\\s+"+panel+"\\b","iu").test(v))
    if(!frame||frame.length>1600)return
    return [style,frame.trim()].filter(Boolean).join("\n")
  }
  if(body.length<=3800)return [chapter?style:"",body.trim()].filter(Boolean).join("\n")
}

// A host may commit a pending rewind on the next prompt. Resolve references
// against the visible thread before paying for an image, even on turn one.
export function referencedArt(q:string,goal:string,continued:boolean,replies:string[]){
  const exact=/(?:из|по|с)\s+(?:нашей |этой |старой |прежней )?(?:раскадровк|переписк|истори|сценари)|(?:как|что|котор\p{L}*) (?:обсуждали|выше)|из (?:первого|второго|третьего) комикса|(?:first|second|third) (?:frame|panel) (?:from|of)|(?:from|using) (?:our|the previous) storyboard/iu.test(q)
  if(continued&&artFollow(q,goal)){
    const selected=replies.map(reply=>scene(q,reply)).find(Boolean)
    if(selected)return {scene:selected,explicit:exact&&/(?:\bchatgpt\s*images?\b|чатгпт\s*имейдж)/iu.test(q)}
    if(!exact&&!/кадр|раскадровк/iu.test(q))return {scene:goal,explicit:false}
  }
  return exact||correction.test(q)||continued&&artFollow(q,goal)?{missing:true}:{}
}

// Only the original order and controller receipts can name a saved batch.
// Never parse output links or glob the project to reconstruct a missing file.
export function savedPngOrder(d:Delivery|undefined,receipts:{name:string;stamp:string}[]|undefined){
  if(!d||d.error||!d.images||d.images!==d.files.length||!Array.isArray(receipts)||receipts.length!==d.images)return
  const files:Output[]=[]
  const stamps=new Map<string,string>()
  let batch:string|undefined
  for(const [i,item] of d.files.entries()){
    const receipt=receipts[i]
    if(item.format!=="png"||!receipt||typeof receipt.name!=="string"||typeof receipt.stamp!=="string"||
       !/^(?:\d+:){5}[a-f0-9]{64}$/u.test(receipt.stamp)||stamps.has(receipt.name))return
    if(item.automatic)batch??=receipt.name.match(/^Astra-[a-f0-9]{8}(?=[.-])/u)?.[0]
    if(item.automatic&&!batch||receipt.name!==(item.automatic?item.name.replace(/^Astra/u,batch!):item.name))return
    files.push({name:receipt.name,format:"png"})
    stamps.set(receipt.name,receipt.stamp)
  }
  return {files,stamps}
}

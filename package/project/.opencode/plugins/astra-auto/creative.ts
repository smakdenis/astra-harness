// Local, explainable intent signals. They never add a provider or a permission.
export type Creative = {domain:"ideas"|"story"|"space"|"visual"; effort:"high"|"xhigh"|"max"; reason:"ideation"|"design"|"direction"|"expressive"; mixed:boolean}
export type Choice = {alias?:string;family?:string; generation?:string; route?:string; effort?:string; required:boolean;also?:Choice[]}
export type Intent = {creative?:Creative; choice?:Choice; avoid?:Choice; implementation?:boolean}
export const familyRe=/(?:^|-)gpt-(\d+)(?:\.(\d+))?-(terra|sol|luna|astra)(?:-|$)/i
const names:Record<string,string>={"астра":"astra","сол":"sol","терра":"terra","луна":"luna"}
const levels:Record<string,string>={"макс":"max","хай":"high","иксхай":"xhigh"}

// Recognize an instruction at a clause boundary, never just a model name in prose.
function choice(text:string):Choice|undefined {
  // Normalize only positive commands at clause boundaries. In particular,
  // "do not use model X" must never become a positive request for X.
  text=text.replace(/(^|[.!?;\n,]\s*|(?<!\s)\s+и\s+)(?:используй(?:те)?|выбери|задействуй|возьми|use|select)\s+(только\s+|only\s+)?(?:модель|model)(?:\s*:\s*|\s+)/giu,"$1Модель: $2")
  const matches=text.matchAll(/(?:^|[.!?;\n,]\s*|(?<!\s)\s+и\s+)(?:(?:пожалуйста[ ,]+)?(?:используй(?:те)?|выбери|задействуй|возьми|use|select|модель\s*:|model\s*:)\s+)?(только\s+|only\s+)?(?:(?:gpt[- ]?)?(\d+(?:\.\d+)?)?[- ]?(astra|sol|terra|luna|астра|сол|терра|луна)(?:[ #_-]+(xhigh|high|medium|low|none|max|макс|хай|иксхай))?|([a-z0-9._-]+\/[a-z0-9._/-]+(?:#[a-z0-9._-]+)?))(?=$|[\s:;,.!?])/giu)
  let result:Choice|undefined,last=-1
  for(const match of matches){
    const [sentence,only,generation,name,effort,rawRoute]=match
    const route=rawRoute?.replace(/\.$/,"")
    if(!only&&!/(используй|выбери|задействуй|возьми|\buse\b|\bselect\b|модель\s*:|model\s*:)/iu.test(sentence)&&
       !(match.index===0&&effort&&text.slice(sentence.length).startsWith(":")))continue
    // Ordinary filesystem paths after “use” are not model requests.
    if(route&&!/модель|model/iu.test(sentence)&&!route.includes("#"))continue
    const family=name?.toLowerCase(),level=effort?.toLowerCase()
    last=match.index??0
    result={family:names[family]??family,generation,effort:levels[level]??level,route,required:!!only}
  }
  // Keep the user's model name separate from the provider. The resolved route
  // must still exist in the enabled catalog. Full provider/model IDs work too.
  for(const match of text.matchAll(/(?:^|[.!?;\n,]\s*|(?<!\s)\s+и\s+)(?:пожалуйста[ ,]+)?(?:используй(?:те)?|выбери|задействуй|возьми|use|select|модель\s*:|model\s*:)\s+(только\s+|only\s+)?((?:deepseek|kimi|glm|mimo|ergo)(?:[ -](?:[vk]?\d+(?:\.\d+)*|pro|flash|lite|turbo|mini)){0,4})(?:[ #_-]+(xhigh|high|medium|low|none|max))?(?=$|[\s:;,!?]|\.(?!\d))/giu)){
    if((match.index??0)<last)continue
    result={alias:match[2].toLowerCase().replace(/ +/g,"-"),effort:match[3]?.toLowerCase(),required:!!match[1]}
  }
  return result
}
// Canonicalize only documented aliases. Preserve the actual ID on the wire,
// in the allowlist, and when resolving an explicit route. Apply to old receipts too.
export function upstream(alias:string){
  const name=alias.split("/").at(-1)!.toLowerCase().replace(/-(?:fast|ultrafast|flex)$/,"")
  return /^(?:deepseek-v4\.1-flash|deepseek-flash|deepseek-v4-flash(?:-vision-exp)?)$/.test(name)
    ?"deepseek-v4.1-flash-1214":name
}
export function matchesChoice(pin:Choice,key:string,alias:string,variant?:string,ignoreEffort=false,exactName=false){
  if(pin.also?.some(other=>matchesChoice(other,key,alias,variant,ignoreEffort,exactName)))return true
  if(pin.route)return pin.route===key||(!pin.route.includes("#")||ignoreEffort)&&pin.route.split("#")[0]===key.split("#")[0]
  if(pin.alias){
    const same=alias===pin.alias||!exactName&&upstream(alias)===upstream(pin.alias)||!pin.alias.includes("-")&&alias.startsWith(pin.alias+"-")||
      /^deepseek-\d{4}$/u.test(pin.alias)&&alias.startsWith("deepseek-")&&alias.endsWith(pin.alias.slice(-5))
    return same&&(ignoreEffort||!pin.effort||pin.effort===variant?.toLowerCase())
  }
  const family=familyRe.exec(alias)
  return !!family&&family[3]===pin.family&&(!pin.generation||pin.generation===[family[1],family[2]].filter(Boolean).join("."))&&
    (ignoreEffort||!pin.effort||pin.effort===variant?.toLowerCase())
}
// Keep the first exclusion in the original receipt shape. Additional items
// are flat, so reloading a long conversation does not build a recursive chain.
export function combineAvoid(a?:Choice,b?:Choice):Choice|undefined {
  if(!a||!b)return a??b
  const {also:first=[],...head}=a,{also:more=[],...next}=b
  const seen=new Set<string>([JSON.stringify(head)])
  const also=[...first,next,...more].filter(x=>{
    const key=JSON.stringify(x)
    if(seen.has(key))return false
    seen.add(key)
    return true
  })
  return also.length?{...head,also}:head
}
function exclusions(q:string):Choice|undefined{
  // Only parse direct prohibitions, never mere names in the rest of the text.
  // A decimal point inside a generation is part of the name.
  const found=new Map<string,Choice>()
  for(const clause of q.split(/[;!?\n]|\.(?=\s|$)/u)){
    const parts=clause.split(/,|\s(?:и|или|and|or)\s/iu)
    let active=false
    for(const part of parts){
      const instruction=/^(?:не используй(?:те)?|do not use|don['’]t use)\s+/iu.exec(part.trim())
      if(instruction)active=true
      if(!active)continue
      const name=part.trim().slice(instruction?.[0].length??0).replace(/^(?:модел[ьи]|models?)(?:\s*:\s*|\s+)/iu,"")
      const item=choice("Модель: "+name)
      if(!item){active=false;continue}
      found.set(JSON.stringify(item),item)
    }
  }
  const [head,...also]=found.values()
  return also.length?{...head,also}:head
}
export const designFollow=/^(?:(?:а |давай |теперь )?(?:реализуй|сверстай|воплоти|доработай|бер[её]м|оставляем|выбираю|развей|раскрой|сделай (?:его|е[её]|это|красивее|красиво|теплее|смелее|спокойнее|дороже|светлее|темнее|выразительнее|смешнее|премиальнее|ярче|динамичнее)|добавь (?:больше )?(?:панчлайн|юмора|иронии|драмы|контраста)|(?:продумай|измени|усиль|перепиши) (?:финал|концовку|начало|диалог|развязку))|вариант [1-9]|(?:make it|make the (?:logo|ending|scene|punchline|layout)|add (?:a twist|more (?:humou?r|drama|contrast))|implement it|go with|refine (?:it|the (?:colou?r scheme|composition|dialogue)))\b)/iu
const creativeVerb=/(?:придум|предлож|созда[йт]|создание|разработ|спроектиру|нарису|собери (?:[а-яё-]+ ){0,2}(?:презентаци|слайд|макет|мудборд)|дай .{0,16}иде[ийюя]|(?:улучши|обнови|измени|переработай) (?:дизайн|айдентик|визуал|композиц|фирменн|сюжет)|сочини|напиши|продум|подбери|подготовь|сгенерир|сделай|переосмысл|сформиру|доработай|развей|переделай|хочу|нуж(?:ен|на|но|ны)|давай|набросай|преврати|оформи|\b(?:design|invent|brainstorm|imagine|write|create|propose|redesign|develop|make|generate|draw|compose|come up with|tell (?:me )?a joke)\b)/iu
const direction=/уникальн|необычн|нестандартн|самобытн|оригинальн|радикальн|арт[ -]?дирек|переосмысл|нетривиальн|небанальн|не как у всех|с нуля.{0,30}концепц|сложн.{0,20}визуальн|\b(?:unique|original|unconventional|reinvent|reimagine|art direction|radical|iconic)\b/iu
const affect=/оторвать (?:взгляд|глаз)|(?:останавлива|цепля|притягива|приковыва).{0,14}(?:взгляд|внимание)|(?:хотелось|хочется) (?:возвращаться|остаться|жить|задержаться)|производил.{0,16}впечатление|вау[- ]?эффект|невозможно.{0,15}забыть|запоминал(?:ся|ась|ось)|дух захватывал|захватыва.{0,8}дух|turn heads|take (?:your|their) eyes off|unforgettable/iu
const space=/архитектур[аы](?=,|$)|интерьер|экстерьер|фасад|лобби|вестибюл|пространств|планировк|архитектурн|архитектур[уа] (?:дома|здания|школы)|(?<!\p{L})здани|гостин(?:ую|ая|ой|иц)|(?<!\p{L})отел[яьею]|квартир|(?:загородн|частн).{0,10}дом|(?:спроектируй|архитектур[уа]) (?:музе|кафе|библиотек|ресторан)|вилл[аыу]|особняк|(?:^|\s)моп(?:ы|ов|а)?(?=$|[\s.,])|\b(?:interior|exterior|façade|facade|lobby|hotel|villa|building|apartment|architecture)\b|\bdesign (?:a |an |the )?(?:museum|caf[eé]|restaurant|house|library)(?!\p{L})/iu
const visual=/фотогалере|^(?:придумай|разработай|спроектируй|создай|оформи) (?:[\p{L}-]+ ){0,3}(?:мини-)?(?:фотовыставк|выставк[уаие] (?:моих |своих )?(?:фотографий|снимков)|развеск[уаие] (?:фотографий|снимков|постеров))|(?:3d|3д)[ -]модел(?:ь|и|ирование)(?!\p{L})|\b(?:photo gallery|3d model)\b|комикс|раскадровк|картин(?:к|ок)|изображени|дизайн|редизайн|\b(?:layouts?|floor plans?)\b|брендинг|брендбук|баннер|фирменн\p{L}* (?:упаковк|знак)|айдентик|визуал|типограф|композиц|мудборд|арт[ -]?дирек|интерфейс|презентаци|слайд|палитр|рендер|логотип|макет|обложк|афиш|постер|иллюстрац|лендинг|сайт|первый экран|фирменн.{0,8}стил|\b(?:ui|ux|website|landing page|visual|moodboard|interface|logo|deck|powerpoint|presentation|poster|banner|illustration|comics?|storyboards?|brand identity|branding|packaging|art direction|redesign|graphic design)\b/iu
const story=/(?<!\p{L})(?:геро(?:я|ев|иню)|песн(?:ю|и)|пьес[уы]|либретто)(?!\p{L})|\b(?:songs?|lyrics|protagonist|screenplay)\b|фантастическ|вымышленн|рассказ(?!ыва|и)|сюжет|персонаж|сценари|стих(?:отвор|и|а|\s|$)|сказк|повест[ьи]|роман(?:а| |$)|фэнтези|шут(?:к|ок)|анекдот|юмор|панчлайн|(?<!\p{L})мем(?:ы|а|ов)?(?!\p{L})|скетч|диалог|басн|загадк|историю(?! (?:коммитов|изменений|чата|заказов|транзакций))|концовк|(?<!\p{L})финал(?!\p{L})|\b(?:fantasy|fictional|novel|poems?|plot|story|character|jokes?|punchline|dialog(?:ue)?|monologue|sketch|haiku|tale|humou?r|memes?)\b/iu
const ideas=/рекламн\p{L}* (?:текст|ролик|объявлени)|(?:пост|контент) для (?:соцсет|социальн|блога|канала)|\b(?:ad copy|advertising copy|social media post|blog post)\b|нейминг|названи|слоган|рекламу|(?<!\p{L})игру|рекламн\p{L}* кампани|стратеги\p{L}* бренда|\b(?:ad|advertising|marketing) campaigns?\b|глубок.{0,14}переосмысл|(?<!\p{L})иде[ийюя]|вариант.{0,12}им[её]н|мозгов.{0,8}штурм|концепци|креатив|метафор|заголовк|теглайн|нестандартн.{0,20}решени|\b(?:naming|names?|slogans?|taglines?|brainstorm|ideas?|concepts?)\b/iu
const naming=/нейминг|названи|слоган|теглайн|\b(?:naming|names?|slogans?|taglines?)\b/iu
const engineering=/баз[ыау] данных|микросервис|сервер|архитектур.{0,24}(?:по(?=$|[.,?!])|код|приложени|систем|сервис|программ|бэкенд)|структур[уа] данных|алгоритм|функци[ию]|таблиц[ыу] sql|\b(?:api|db|database|schema|sql|backend|software|algorithm|class|function|microservices?|(?:system|application|network|distributed|cloud|software|service|data|computer) architecture)\b/iu
const mechanical=/^(?:сделай (?:расч[её]т|смету|резервную копию|аудит|отч[её]т|перевод|замер|выгрузку|проверку|.{1,24} (?:больше|меньше|на \d+))|переведи|перефразируй|скопируй|извлеки|выведи|распознай|сосчитай|посчитай|вычисли|рассчитай|сколько|найди|проверь|как (?:мне )?(?:создать|написать|сделать)|что такое|объясни|суммируй|исправь (?:ошибк|опечат|баг)|translate|extract|calculate|count|what is|summarize|fix|debug)(?:\s|[:,])/iu
const implement=/(?:^|[\s,])(?:реализуй|сверстай|внедри|запрограммируй|внеси (?:его |это |изменения )?в (?:код|проект)|напиши код|собери (?:сайт|лендинг)|implement|build|code it)(?!\p{L})/iu
const approved=/утвержд[её]н|согласованн|по (?:готовому|макету|образцу)|без (?:редизайна|изменения дизайна)|один в один|по figma|\b(?:approved|as is|pixel perfect|existing mockup)\b/iu
// Distinguish the requested deliverable from the subject it describes.
const routineOutput=/^(?:(?:подготовь|создай|сделай|напиши|собери|составь) (?:отч[её]т|смету|инструкцию|описание изображения|список названий|скрипт|(?:юнит-)?тест[ыа]?)|нужно (?:проверить|исправить ошибки)|подбери квартир\p{L}* по цене|(?:write|create|make|generate) (?:a |the )?(?:list of file names|(?:unit |integration )?tests?|report|plot of))(?!\p{L})/iu
const technicalScenario=/(?:сценари\p{L}*.{0,60}(?:тестирован|разв[её]ртывани|маршрутизаци|регресси|авторизаци|нагрузк|работы модел|входа в систему)|тестов\p{L}* сценари)/iu
// A technical topic in a poster, joke or brand name is not an engineering specification.
const artSubject=/^(?:(?:создай|сделай|придумай|нарисуй|разработай|напиши|сочини|подготовь) (?:(?:\d+|три|две|пять|[а-яё-]+(?:ую|ой|ый|ые|ых)) ){0,2}(?:дизайн (?:сайта|лендинга)|сайт|лендинг|логотип|названи|слоган|афишу|постер|иллюстраци|шут(?:к|ок)|комикс|презентаци|юмористическ)|(?:design|draw|create|make|write) (?:a |an |the )?(?:poster|logo|website|illustration|landing page|slogan|joke|poem|presentation)\b)/iu
// A new site requires a design decision even when 'design' is implicit.
const webBuild=/^(?:собери (?:сайт|лендинг)|build (?:a |an |the |my )?(?:new |photo |photography |portfolio |responsive |modern |working |functional |static |full |complete |interactive |local |simple |small |personal |gallery |business |e-commerce |mobile-first ){0,4}(?:website|site|landing page))(?!\p{L}| (?:scraper|crawler|audit|tests?)\b)/iu
const newDesign=/дизайн|концепци|придум|спроектиру|переосмысл|визуальн|\b(?:design|concept|redesign|imagine)\b/iu

// The reference and challengers use the same code. Only the reviewed profile
// is used by normal chats. A research result is never read back as policy.
export type Rules={entry:"off"|"broad"|"scoped";variants:boolean;brief:boolean}
export const released:Readonly<Rules>=Object.freeze({entry:"scoped",variants:true,brief:true})
export const variantFollow=/^(?:(?:в|во|по|для|из)\s+)?(?:перв|втор|трет|четв[её]рт|пят)[а-яё]{0,4}\s+(?:вариант|концепци|образ|эскиз)[а-яё]{0,3}(?!\p{L})|^(?:in |take |use )?(?:the )?(?:first|second|third) (?:option|concept|version)\b/iu
const entry=/(?:^|[^\p{L}])(?:входн[а-яё]{1,3}\s+(?:групп|зон|портал)|вход[ауе]?\s+(?:в|для)\s+(?:(?:жил|многоквартирн|частн|городск|общественн|офисн)[а-яё]{1,4}\s+)?(?:дом|жил[а-яё]{1,4}\s+комплекс|жк|подъезд|корпус|бизнес[- ]центр|офис|школ|музе)|подъезд[а-яё]{0,2}\s+(?:жил[а-яё]{1,4}\s+)?дом)|\b(?:entryway|entrance (?:hall|portal|lobby)|(?:residential|main|pedestrian) entrance)\b/iu
const utility=/(?:смет[ауые]|стоимост|прайс|цен[уыа]|расч[её]т|посчитай|измерь|замер|провер[ьк]|таблиц|вход[а-яё]* в (?:аккаунт|систему|личный|приложение)|авторизаци|логин|\b(?:estimate|price|cost|login|sign.in)\b)/iu
export function intent(raw:string,prior?:Creative,rules:Readonly<Rules>=released):Intent {
  if(/^(?:переведи|перефразируй|извлеки|скопируй|translate|extract|rephrase)(?:\s|:)/iu.test(raw))return {implementation:false}
  const q=raw.replace(/[\x60]{3}[\s\S]*?(?:[\x60]{3}|$)|^[ \t]*>.*$|«[^»\n]*»|“[^”\n]*”|"[^"\n]*"|[\x60][^\x60\n]*[\x60]/gmu," ").trim()
  const pin=choice(q.replace(/^(?:новая задача|new task)\s*:\s*/iu,""))
  const avoid=/(?:не используй|do not use|don['’]t use)\s/iu.test(q)?exclusions(q):undefined
  const base={choice:pin,avoid}
  const x=q.replace(/^(?:(?:новая задача|new task)\s*:\s*|(?:а )?(?:теперь|now)\s+)/iu,"")
  if((mechanical.test(x)||routineOutput.test(x)||technicalScenario.test(x))&&!/(?:[.;]\s*| и )(?:придумай|разработай|переосмысли|design|invent)\s/iu.test(x))return {...base,implementation:false}
  const build=implement.test(x)&&!/(?:не (?:реализуй|внедряй|пиши код)|без (?:кода|реализации)|do not implement|no code)/iu.test(x)
  // A brief can be a noun phrase. Technical delivery of a signed-off design
  // is a handoff, even without the imperative verb "implement".
  if(approved.test(x)&&/(?:реализаци|в[её]рстк|перенос в код|собери|сделай сайт|implementation|convert to code)/iu.test(x))
    return {...base,implementation:true}
  if(build&&(approved.test(x)||prior&&!newDesign.test(x)))return {...base,implementation:true}
  const designingSite=webBuild.test(x)
  const original=direction.test(x),expressive=affect.test(x)
  // A constraint on factual claims still leaves the design open. Keep the
  // constraint in the original brief for both the designer and the reviewer.
  if(/(?:без креатива|не придумывай(?!\s+(?:никаких\s+)?(?:события|факты|даты|подробности|цены|цифры|имена|биографию|отзыв(?:ы|ов)|гаранти[ий]|контакт(?:ы|ов)|дефицит|кейс(?:ы|ов)|цитат(?:ы)?|статистику|метрики)(?!\p{L}))|без творческ|no creative changes)/iu.test(x))return {...base,implementation:build}
  const nameOnly=naming.test(x)&&!/(?:концепци|дизайн|интерьер|фасад|visual|concept).{0,80}(?:названи|слоган|name|slogan)/iu.test(x)
  const arrival=rules.entry==="broad"?/вход|\bentrance\b/iu.test(x):rules.entry==="scoped"&&entry.test(x)&&!utility.test(x)
  const freeIdea=/^(?:придумай (?:что[- ](?:нибудь|то)|чего[- ]нибудь)|пофантазируй|удиви меня|surprise me|use your imagination)(?!\p{L})/iu.test(x)
  const authored=/^(?:сочини|напиши|придумай|создай|разработай|сделай)\s+[^.!?\n]{0,55}(?:притч[уа]|сказку|поэму|стихотворение|манифест|авторск[а-яё]+ статью|цепляющее вступление|рекламный текст|дизайн дашборда|оригинальную подпись)|^(?:compose|write|create|design)\s+[^.!?\n]{0,50}\b(?:poem|fable|manifesto|ad copy|short story|dashboard design)\b/iu.test(x)
  const domain=nameOnly?"ideas":story.test(x)?"story":(space.test(x)||arrival)?"space":visual.test(x)||designingSite||/^сделай (?:красиво|красивее)(?!\p{L})/iu.test(x)?"visual":ideas.test(x)||freeIdea||authored?"ideas":undefined
  if((engineering.test(x)||/[Аа]рхитектур.{0,24}ПО(?!\p{L})/u.test(x))&&!artSubject.test(x)&&!/(?:графическ|визуальн|интерфейс|\b(?:ui|ux)\b)/iu.test(x))return {...base,implementation:build||undefined}
  if(!domain&&!(prior&&(expressive||original)))return base
  const d=domain??prior!.domain
  const nominal=/^(?:иде[яи] для|UI(?:\/UX)?|UX|презентаци[яи]|интерьер[ыа]?|фасад[ыа]?|архитектура|нейминг|слоган[ы]?|генерация идей|арт[ -]?дирекшн|визуальная концепция|дизайн|редизайн|мудборд|логотип)(?!\p{L})/iu.test(x)
  if(nominal&&/сколько|стоимост|площадь|рассчитай|что (?:это|такое)|опечатк|исправь баг/iu.test(x)&&!creativeVerb.test(x))
    return {...base,implementation:false}
  // Critiquing design concepts is design work. Comparing quotes, costs
  // or implementation details for the same project is not.
  const critique=/^(?:сравни|оцени|сопоставь|разбери|проанализируй|compare|evaluate|critique)\s/iu.test(x)&&
    /дизайн|айдентик|композиц|палитр|типограф|мудборд|визуальн|интерьер|фасад|планировк|лобби|вестибюл|зонирован|\b(?:designs?|visual|layouts?|interiors?|facades?|lobby|floor plans?)\b/iu.test(x)&&
    !/стоимост|смет|бюджет|цен[ауые]|договор|сроки|расход|площад|\b(?:price|cost|budget|contract)\b/iu.test(x)
  const creative=authored||freeIdea||designingSite||/^(?:сгенер(?:ируй|ить|и)|сделай|создай|нарисуй|придумай).{0,80}(?:комикс|раскадровк|картин(?:к|ок)|изображени)/iu.test(x)||critique||nominal||creativeVerb.test(x)||expressive||original&&!!prior||
    /^(?:уникальная архитектурная|сложная визуальная|нестандартные решения)/iu.test(x)||/глубок.{0,14}переосмысл|нестандартн.{0,20}решени/iu.test(x)||
    /^(?:концепция|brainstorm|art direction)(?!\p{L})/iu.test(x)
  if(!creative||build&&!designingSite&&!newDesign.test(x)&&!original&&!expressive)return {...base,implementation:build||undefined}
  const premium=expressive||original&&d!=="ideas"||/арт[ -]?дирек|глубок.{0,14}переосмысл|нестандартн.{0,20}решени|art direction/iu.test(x)
  return {...base,creative:{domain:d,effort:premium?"max":critique?"xhigh":d==="ideas"?"high":"xhigh",
    reason:expressive?"expressive":premium?"direction":d==="ideas"?"ideation":"design",mixed:build}}
}


// Small domain briefs apply to open-ended deliverables, never to strict output.
export function directionFor(c:Creative){
  return {
    ideas:"Идеи должны различаться по смыслу. Исключи клише и случайные дубли.",
    space:"Свяжи идею с маршрутом человека, светом, материалами и деталями. Соблюдай геометрию и реальные ограничения брифа.",
    visual:"Свяжи композицию, иерархию и детали с задачей аудитории. Учитывай читаемость и среду использования.",
    story:"Дай миру узнаваемое внутреннее правило. Покажи его последствия в конкретных деталях, сохрани авторский тон."
  }[c.domain]
}

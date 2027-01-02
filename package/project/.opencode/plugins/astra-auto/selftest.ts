import {analyse,isMax,refKey,upstream,VERSION,type Candidate,type Policy,type UserTurn} from "./core.ts"
import {deliveryPreview,teamPreview} from "./parallel.ts"

// A snapshot of eligible routes, never a request to an agent. The catalog is
// obtained once. Do not copy prompts, history or private connection settings.
const cases:readonly [string,string,string?][]=[
  ["exact","Вычисли: 321 × 123"],
  ["translation","Переведи: The courtyard faces east."],
  ["short-edit","Исправь опечатки: Архетектура."],
  ["extract","Извлеки даты из текста: старт 21.01, сдача 31.03."],
  ["strict-json","Извлеки из текста номер заказа 42. Верни только JSON."],
  ["entry","Придумай три названия для студии архитектуры."],
  ["facade","Придумай уникальный фасад отеля."],
  ["lobby","Придумай концепцию интерьера лобби жилого дома."],
  ["concepts","Придумай и сравни несколько концепций дизайна отеля."],
  ["ui","Придумай дизайн интерфейса для подбора квартир."],
  ["site","Придумай дизайн сайта и реализуй его в проекте."],
  ["explain-code","Объясни архитектуру API."],
  ["debug","Исправь баг в файле app.ts и проверь тесты."],
  ["distributed","Разбери сбой между сервисами и найди причину дубликатов."],
  ["audit","Проведи аудит кода проекта и проверь покрытие тестами."],
  ["data","Проанализируй данные о выручке 120, 130 и 140 за три месяца. Оцени динамику."],
  ["conflict","Два отчёта противоречат друг другу. Объясни причины."],
  ["estimate","Сверь смету. 8 позиций по 100, две по 50, в отчёте указано 870."],
  ["sources","Исследуй рынок и приведи первичные источники."],
  ["book","Проанализируй таблицу budget.xlsx в проекте и найди расхождения."],
  ["screenshot","Что видно на скриншоте?","image"],
  ["visual","Сравни макет с заданием и найди ошибки интерфейса.","image"],
  ["context","Сделай его теплее","Придумай концепцию интерьера лобби."],
  ["followup","Продолжай","Исправь баг в файле app.ts и проверь тесты."],
  ["compact","Придумай концепцию фасада отеля и предложи архитектуру API каталога"],
  ["parallel","Параллельно:\n1. Придумай концепцию фасада отеля\n2. Предложи архитектуру API каталога"],
  ["sequential","Сначала изучи код, затем внеси изменения по результатам проверки."],
  ["single","Без агентов. Объясни, что такое API."],
  ["local","Только локально. Переведи на русский: design."],
  ["unavailable","Используй только fixture-absent/missing-model#high. Переведи: hello"]
]
export function routeAudit(catalog:Candidate[],p:Policy,provider?:string){
  const pool=catalog.filter(c=>!provider||c.ref.providerID===provider)
  const lookup=new Map(pool.map(c=>[refKey(c.ref),c]))
  const rows=cases.map(([id,text,context])=>{
    const turns:UserTurn[]=context==="image"?[{text,files:[{uri:"data:image/png;base64,AAAA",name:"test.png"}]}]:
      context?[{text:context},{text}]:[{text}]
    const t=analyse(turns)
    t.bytes=Math.max(t.bytes,Buffer.byteLength(JSON.stringify(turns.map(x=>({role:"user",text:x.text})))))
    const v=teamPreview(pool,t,p)
    const routes=v.stages.map(s=>s.route)
    const assigned=routes.filter(r=>r!=="local").map(r=>lookup.get(r))
    const checks:string[]=[]
    if(assigned.some(c=>!c))checks.push("not-eligible")
    if(t.local&&assigned.some(c=>!c?.local))checks.push("non-local")
    if(t.modalities.includes("image")&&assigned.some(c=>!c?.input.includes("image")))checks.push("missing-vision")
    const reviewer=v.stages.find(s=>s.stage==="review")
    const author=v.stages.find(s=>["execution","implementation","synthesis"].includes(s.stage))
    if(!v.blocked&&v.reviewRequired&&!reviewer)checks.push("missing-review")
    if(reviewer&&author){
      const worker=lookup.get(author.route),judge=lookup.get(reviewer.route)
      if(worker&&judge&&upstream(worker.alias)===upstream(judge.alias))checks.push("same-reviewer")
    }
    if(id==="unavailable"&&!v.blocked&&!lookup.has("fixture-absent/missing-model#high"))checks.push("pin-ignored")
    if(id==="exact"&&p.localExact&&v.plannedCalls)checks.push("unnecessary-call")
    return {id,workload:v.workload,blocked:v.blocked,reviewRequired:v.reviewRequired,
      stages:v.stages.map(s=>s.stage),routes,
      ...(v.blocked?{exclusions:v.excludedReasons}:{}),...(checks.length?{issues:checks}:{})}
  })
  return {version:VERSION,mode:"routing-selftest",requests:0,qualityMeasured:false,scope:"catalog-snapshot",
    ...(provider?{provider}:{}),models:new Set(pool.map(c=>c.ref.providerID+"/"+c.ref.id)).size,
    variants:lookup.size,count:rows.length,blocked:rows.filter(r=>r.blocked).length,
    issues:rows.filter(r=>r.issues).length,rows}
}

// Short output for the remote chat. Keep machine-readable diagnostics available
// without asking an LLM to reformat or summarize a potentially private catalog.
export function renderAudit(a:ReturnType<typeof routeAudit>){
  const sample:Record<string,string>={translation:"Перевод",facade:"Концепция фасада",debug:"Исправление бага",
    estimate:"Сверка сметы",screenshot:"Скриншот",compact:"Два коротких поручения",parallel:"Параллельная команда"}
  const labels:Record<string,string>={parallel:"эксперт",synthesis:"сводка",review:"проверка",concept:"концепция",
    implementation:"реализация","design-review":"проверка дизайна"}
  const protectedCount=a.rows.filter(r=>r.id==="unavailable"&&r.blocked).length
  const lines=[
    "Astra Auto "+a.version+" · "+a.count+" сценариев · 0 генераций",
    "Моделей "+a.models+", вариантов "+a.variants+". Маршрут найден для "+(a.count-a.blocked)+" из "+(a.count-protectedCount)+" рабочих сценариев.",
    ...(protectedCount?["Контрольная проверка пройдена. Запрос отсутствующей модели остановлен."]:[]),
    ...(a.issues?["Нарушения правил выбора — "+a.rows.filter(r=>r.issues).map(r=>r.id).join(", ")]:[])]
  for(const row of a.rows){
    if(!sample[row.id])continue
    const stages=row.routes.map((ref,i)=>{
      const label=labels[row.stages[i]]
      return (label?label+" ":"")+ref.replace(/^openai\//,"").replace("#"," ")
    })
    lines.push("• "+sample[row.id]+" — "+(row.blocked?"нет допустимого маршрута":stages.join(" → ")))
  }
  lines.push("Проверен выбор по каталогу. Качество ответов и расход квоты не измерялись.",
    "Полный отчёт по команде «Astra: самотест json».")
  return lines.join("\n")
}

// Shareable diagnostics omit paths, identifiers, connection details, model
// names and user messages. Availability is a property of a plan, not uptime.
const capabilities=[
  ["translation","Текст"],["facade","Концепция"],["estimate","Сверка сметы"],
  ["debug","Работа с кодом"],["screenshot","Изображения"],["parallel","Параллельная команда"]
] as const
export function routeHealth(pool:Candidate[],p:Policy){
  const audit=routeAudit(pool,p)
  const byKey=new Map(pool.map(c=>[refKey(c.ref),c]))
  const capabilitiesChecked=capabilities.map(([id])=>{
    const row=audit.rows.find(r=>r.id===id)!
    const available=!row.blocked&&!row.issues?.length&&(id!=="parallel"||row.stages.includes("parallel"))
    const judge=row.routes[row.stages.indexOf("review")]
    const fresh=judge&&row.routes.every((key,i)=>row.stages[i]==="review"||
      byKey.get(key)?.alias!==byKey.get(judge)?.alias)
    return {id,available,review:!available||!judge?"none":fresh?"separate":"also-specialist"}
  })
  const executable=audit.rows.filter(r=>!r.blocked&&!r.issues?.length&&r.routes.some(k=>k!=="local")).length
  const warnings:string[]=[]
  if(!audit.models)warnings.push("no-models")
  else if(!executable)warnings.push("no-compatible-route")
  if(audit.issues)warnings.push("route-invariant")
  if(!capabilitiesChecked.some(c=>c.review==="separate"))warnings.push("no-separate-review-in-sample")
  if(capabilitiesChecked.some(c=>c.review==="also-specialist"))warnings.push("specialist-reused")
  if(capabilitiesChecked.some(c=>!c.available))warnings.push("limited-coverage")
  const status=audit.issues||!executable?"blocked":warnings.length?"limited":"planned"
  return {version:VERSION,mode:"route-health",status,requests:0,qualityMeasured:false,
    models:audit.models,variants:audit.variants,issues:audit.issues,maxRequests:p.maxRequests,
    checked:audit.count,capabilities:capabilitiesChecked,warnings}
}
export function renderHealth(h:ReturnType<typeof routeHealth>){
  const lines=["Astra Auto "+h.version+" · 0 генераций",
    h.status==="blocked"?"Проверка маршрутов не пройдена.":h.status==="limited"?"Есть ограничения выбора.":"Для всех шести примеров найдены маршруты.",
    "Моделей "+h.models+", вариантов "+h.variants+". Лимит первого этапа "+h.maxRequests+"."]
  for(const [id,title] of capabilities){
    const c=h.capabilities.find(row=>row.id===id)!
    lines.push(title+" — "+(!c.available?"нет маршрута":c.review==="separate"?"есть отдельная проверка":
      c.review==="also-specialist"?"проверяет один из специалистов":"есть маршрут"))
  }
  if(h.issues)lines.push("Нарушений правил выбора "+h.issues+". Проверь «Astra: самотест json».")
  if(h.status!=="planned")lines.push("Проверь «Astra: модели» и «Astra: маршрут <задача>».")
  lines.push("Способность моделей отвечать, качество и остаток квоты не проверялись.")
  return lines.join("\n")
}

// Independent expectations, including follow-ups. All inputs are synthetic.
export const creativeCases:readonly [string,boolean,string,string,string?][]=[
  ["comic-series",true,"Одна концепция серии и пять страниц","Сделай 5 комиксов из 9 картинок. Каждый комикс должен быть юморным на тему гейминга и умной клавиатуры."],
  ["comic-storyboard",true,"Сценарий без генерации изображений","Придумай смешную раскадровку про ночную смену геймера, 9 кадров. Только текст."],
  ["comic-continuity",true,"Доработка идеи с учётом предыдущих героев","Придумай двух персонажей для комикса про космопорт.","Сделай его теплее, а финал смешнее."],
  ["humor",true,"Авторский юмор","Напиши три шутки про удалёнку с неожиданной концовкой."],
  ["short-story",true,"Авторская проза","Write a short story in which a lighthouse gets lost at sea."],
  ["poetry",true,"Поэзия","Сочини стихотворение о туманном порте в восемь строк."],
  ["film",true,"Драматургия ролика","Разработай сценарий трейлера фестиваля света. Умести историю в 40 секунд."],
  ["world",true,"Игровой мир","Придумай вымышленный мир настольной игры про облачные острова."],
  ["naming",true,"Нейминг","Предложи семь названий для мастерской керамики, без англицизмов."],
  ["taglines",true,"Слоганы","Brainstorm five taglines for a cycling café near a mountain pass."],
  ["identity",true,"Визуальная идентичность бренда","Разработай айдентику и фирменный стиль школы фотографии."],
  ["campaign",true,"Рекламная идея","Придумай рекламную кампанию местного книжного магазина к первому снегу."],
  ["logo",true,"Авторский векторный знак","Создай логотип студии света в файле light.svg."],
  ["poster",true,"Арт-дирекция и выпуск изображения","Нарисуй афишу джазового вечера и сохрани как jazz.png."],
  ["illustration",true,"Иллюстрация по англоязычному заданию","Generate an illustration of a fox in a library and save it as fox.png."],
  ["photo-series",true,"Общий стиль трёх изображений","Сгенерируй три изображения ночного города в едином стиле."],
  ["deck",true,"Визуальная концепция презентации и файл","Создай презентацию launch.pptx для премьеры новой коллекции светильников."],
  ["deck-narrative",true,"Драматургия и дизайн презентации","Design a pitch deck for a public observatory. Start with a human story."],
  ["hotel",true,"Архитектура фасада","Спроектируй фасад небольшого отеля рядом с сосновым бором."],
  ["apartment",true,"Планировка жилья","Предложи две планировки кухни-гостиной для семьи с детьми."],
  ["lobby-follow",true,"Уточнение выбранного интерьера","Придумай три концепции для лобби жилого дома.","Второй вариант, но с более мягким светом."],
  ["entry",true,"Входная группа музея","Предложи входную группу для музея керамики."],
  ["design-review",true,"Аргументированный выбор дизайна","Сравни две палитры интерьера. Первая графит и ясень, вторая охра и дуб. Какая лучше подойдёт для камерной гостиной?"],
  ["ui",true,"Дизайн интерфейса","Разработай UI/UX приложения для бронирования переговорных."],
  ["web-concept",true,"Только визуальная концепция сайта","Придумай дизайн сайта галереи авторских снимков. Без кода."],
  ["web-build",true,"Дизайн перед реализацией сайта","Создай дизайн сайта для фотопринтов и реализуй его в проекте."],
  ["web-redesign",true,"Редизайн перед реализацией в React","Redesign the landing page for a film archive and implement it in React."],
  ["premium-follow",true,"Доработка визуального решения","Придумай дизайн первого экрана сайта.","Хочу более премиальную композицию, сделай акцент на фотографии."],
  ["visual-direction",true,"Образ пространства по эмоциональному заданию","Make this hotel lobby unforgettable without using bright colors."],
  ["brand-poster",true,"Один замысел для изображения и текста","Создай файлы poster.png и brief.md для фестиваля. Придумай единую визуальную концепцию."],
  ["translation",false,"Перевод цитаты","Переведи на английский «Придумай необычный фасад отеля»."],
  ["copyedit",false,"Корректура","Исправь опечатки в тексте «Концепцыя интрьера гостинной»."],
  ["extract",false,"Извлечение данных","Извлеки даты из описания выставки. Открытие 10.02, закрытие 28.02. Верни только JSON."],
  ["summary",false,"Сжатие готового текста","Summarize this design brief in one sentence. Use oak for desks and steel for lamps."],
  ["arithmetic",false,"Локальная арифметика","Вычисли: 321 × 123"],
  ["area",false,"Расчёт площади","Рассчитай площадь фасада шириной 11 м и высотой 4 м за вычетом окна 2 × 2 м."],
  ["estimate",false,"Сверка сметы","Сверь смету на дизайн интерьера. 45 часов по 2000 рублей, итог указан 92 000 рублей."],
  ["excel",false,"Проверка Excel","Проанализируй таблицу budget.xlsx и проверь формулы итоговой строки."],
  ["excel-follow",false,"Продолжение анализа таблицы","В книге lots.xlsx найди строки без цены.","Продолжай"],
  ["research",false,"Поиск и проверка данных","Исследуй рынок гостиниц и приведи первичные источники для каждого вывода."],
  ["software",false,"Проектирование программной системы","Предложи архитектуру сервиса бронирования отелей с очередью событий."],
  ["database",false,"Структура базы данных","Design a database schema for a photo gallery with albums and tags."],
  ["api",false,"Контракт API","Спроектируй API для каталога квартир с фильтрами и пагинацией."],
  ["debug",false,"Исправление кода","Исправь баг в интерфейсе сайта, кнопка не закрывает меню. Запусти тесты."],
  ["debug-follow",false,"Продолжение отладки","Исправь ошибку импорта в app.ts.","Продолжай"],
  ["approved",false,"Реализация согласованного макета","Реализуй утверждённый дизайн сайта по готовому макету без изменений."],
  ["handoff",false,"Переход от идеи к исполнению","Придумай дизайн лендинга для фотостудии.","Реализуй утверждённый вариант без редизайна."],
  ["new-topic",false,"Новая задача без старого творческого контекста","Напиши рассказ о космосе.","Новая задача. Вычисли сумму 12 и 15."],
  ["exact-file",false,"Дословная запись строки","Создай файл note.txt с точным содержимым:\nПридумай идею для логотипа"],
  ["data-file",false,"Запись готовых данных","Создай файл prices.csv со столбцами товар и цена. Единственная строка чай,1200."]
]
const expectedKinds:Record<string,string>={
  "web-build":"code","web-redesign":"code",translation:"text",copyedit:"text",extract:"extract",summary:"text",
  arithmetic:"math",area:"math",estimate:"math",excel:"spreadsheet","excel-follow":"spreadsheet",research:"research",
  software:"code",database:"code",api:"code",debug:"code","debug-follow":"code",approved:"code",handoff:"code",
  "new-topic":"math","exact-file":"code","data-file":"text"
}
const expectedImages:Record<string,number>={"comic-series":5,poster:1,illustration:1,"photo-series":3,"brand-poster":1}
export function creativeAudit(pool:Candidate[],p:Policy){
  const models=new Map(pool.map(c=>[refKey(c.ref),c]))
  const rows=creativeCases.map(([id,expectedCreative,goal,first,next])=>{
    const turns=(next?[first,next]:[first]).map(text=>({text}))
    const task=analyse(turns)
    task.bytes=Math.max(task.bytes,Buffer.byteLength(JSON.stringify(turns.map(t=>({role:"user",...t})))))
    const v=task.delivery?deliveryPreview(pool,task,p):teamPreview(pool,task,p)
    const author=v.stages.find(s=>s.stage==="execution"||s.stage==="concept"||s.stage==="parallel")
    const candidate=author&&models.get(author.route)
    const issues:string[]=[]
    if(!!task.creative!==expectedCreative)issues.push("intent")
    if(task.kind!==(expectedKinds[id]??"creative"))issues.push("kind")
    if(!v.blocked){
      const image=v.stages.find(s=>s.stage==="image")
      if((image&&"requests" in image?image.requests:0)!==(expectedImages[id]??0))issues.push("image-count")
      if(expectedImages[id]&&author?.stage!=="concept")issues.push("missing-concept")
      if(id==="exact-file"&&v.stages.at(-1)?.stage!=="readback")issues.push("missing-readback")
      if(id==="arithmetic"&&p.localExact&&v.plannedCalls)issues.push("unnecessary-call")
    }
    if(expectedCreative&&!v.blocked&&(!candidate||!isMax(candidate)))issues.push("missing-max")
    if(!v.blocked&&v.reviewRequired&&!v.stages.some(s=>s.stage==="review"))issues.push("missing-review")
    return {id,goal,expectedCreative,kind:task.kind,blocked:v.blocked,stages:v.stages,plannedCalls:v.plannedCalls,issues}
  })
  return {version:VERSION,mode:"creative-audit",requests:0,qualityMeasured:false,count:rows.length,
    blocked:rows.filter(r=>r.blocked).length,issues:rows.filter(r=>r.issues.length).length,rows}
}

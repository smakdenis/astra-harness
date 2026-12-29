import {analyse,refKey,upstream,VERSION,type Candidate,type Policy,type UserTurn} from "./core.ts"
import {teamPreview} from "./parallel.ts"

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

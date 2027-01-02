const test=require("node:test"),assert=require("node:assert/strict")
const {analyse}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
const read=(...turns)=>analyse(turns.map(text=>({text})))

test("creative briefs include humour, visual storytelling, brands and physical spaces",()=>{
  const examples={
    story:["Сделай 5 шуток про базы данных","Придумай шутку про базы данных","Write a poem for an API engineer","Сочини шутку про кота","Придумай пять юмористических гэгов","Напиши диалог между поваром и пингвином",
      "Придумай смешную историю","Сочини басню","Придумай неожиданный финал","Придумай смешной мем про игры",
      "Write a joke about books","Develop a humorous monologue","Compose a haiku","Write a 5-minute sketch",
      "Come up with a punchline","Придумай сюжет для комикса. Только текст."],
    visual:["Обнови дизайн сайта","Улучши дизайн сайта","Сделай баннер","Собери презентацию нового продукта","Создай презентацию в PowerPoint","Придумай брендбук",
      "Сделай фирменную упаковку для кофе","Design a brand identity","Generate a slide deck","Draw a logo",
      "Design packaging for a soap brand","Develop a comic strip","Create a PowerPoint for visitors",
      "Придумай дизайн лендинга для сервиса с API","Design a poster for an API conference"],
    space:["Придумай архитектурный проект по мотивам Гауди","Спроектируй музей","Придумай архитектуру музея","Разработай проект частного дома","Design a café"],
    ideas:["Придумай название для API","Разработай стратегию бренда","Сгенерируй рекламную кампанию"]
  }
  for(const [domain,rows] of Object.entries(examples))for(const text of rows){
    const t=read(text)
    assert.equal(t.creative?.domain,domain,text)
    if(!t.delivery)assert(!t.tools,text)
  }
})
test("website construction includes original design unless approval or constraints exclude it",()=>{
  for(const q of ["Build a site","Build a responsive website","Build a landing page","Собери сайт для выставки",
    "Сделай сайт с личным кабинетом и серверной частью"]){
    const t=read(q)
    assert(t.creative?.mixed&&t.tools,q)
  }
  for(const q of ["Build a website from this approved mockup","Сверстай сайт по готовому макету","Собери сайт без креатива"])
    assert(!read(q).creative,q)
})
test("technical scenarios, reporting and metadata are not creative assignments",()=>{
  for(const q of ["Напиши историю коммитов","Собери скрипт для сайта","Как создать дизайн сайта?","Создай сценарии тестирования","Напиши сценарий развёртывания","Сделай 50 разных сценариев и проверь маршрутизацию",
    "Сделай список названий файлов","Подготовь отчёт о продажах квартир","Подготовь смету фасада","Напиши инструкцию для сайта",
    "Нужно проверить презентацию на опечатки","Напиши тесты для сайта","Сделай описание изображения","Подбери квартиру по цене",
    "Generate unit tests for the website","Build a website scraper","Build a script for the website","Предложи архитектуру ПО для музея","Design a distributed architecture","Design a network architecture","Design an API interface","Create a list of file names",
    "Создай функцию для сайта","Напиши функцию для подсчёта символов","Переведи: Придумай смешную шутку","Write unit tests for the website"]){
    assert(!read(q).creative,q)
  }
})
test("short creative revisions retain relevant story and restrictions, then reset on a new topic",()=>{
  for(const [goal,change] of [["Сочини сказку про белую сову","Добавь больше юмора"],
    ["Сочини сказку про сову","Продумай финал"],["Предложи смешную раскадровку","Сделай смешнее"],
    ["Придумай визуал","Сделай премиальнее"],["Create a visual identity","Make the logo brighter"],
    ["Write a fantasy story","Add a twist"]]){
    const t=read(goal+". Без сети, без записи.",change)
    assert(t.startIndex===0&&t.creative&&t.noNetwork&&t.noWrite&&!t.tools,change)
    const next=read(goal,change,"Новая задача: Посчитай площадь квартиры")
    assert.equal(next.startIndex,2)
    assert(!next.creative)
  }
})
test('free-form brainstorming, original copy, characters and creative modelling are author work',()=>{
  for(const text of ['Идея для комикса','Придумай героя','Сделай красиво','Придумай что-нибудь интересное',
    'Пофантазируй','Создай 3D модель башни','Создай фотогалерею','Напиши рекламный текст про автомобили',
    'Напиши пост для соцсетей','Write ad copy for a bookstore','Write a song about a lighthouse','Напиши песню про кота']){
    assert(read(text).creative,text)
  }
  for(const text of ['Переведи текст песни','Проверь пост для соцсетей на опечатки','Design a database schema for a photo gallery',
    'Извлеки имя героя из текста','Какая идея для комикса была выше?'])assert(!read(text).creative,text)
})

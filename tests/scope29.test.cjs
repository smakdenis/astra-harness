'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {analyse,allowedTool,executionPrompt,needsMax}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const parse=(...texts)=>analyse(texts.map(text=>({text})))
const album=[
  'Разработай уникальный дизайн сайта и реализуй его. Создай файл index.html в отдельной папке проекта.',
  'Найди медиатеку Apple Photos. Личные фотографии обрабатывай локально. Не изменяй внешность людей.',
  'Не придумывай события, географические названия и подробности.',
  'Разрешено использовать интернет для установки необходимых\nбиблиотек и получения публичных изображений.',
  '— Полностью локальная работа без интернета.',
  '— Открытие двойным кликом по HTML.'
].join('\n')
test('an offline deliverable and photo fidelity do not revoke explicitly requested project work',()=>{
 for(const chain of [[album],[album,'Продолжай']]){
  const t=parse(...chain)
  assert.equal(t.noWrite,false)
  assert.equal(t.noNetwork,false)
  assert(t.tools&&allowedTool(t,'write')&&allowedTool(t,'shell'))
  assert(t.privatePhotos&&t.risk&&t.independent&&t.creative?.mixed&&needsMax(t))
  assert(!t.delivery)
  const prompt=executionPrompt(t,chain.map(text=>({role:'user',text})))
  assert(prompt.includes(JSON.stringify(album)))
  assert.match(prompt,/не (?:открывай|читай).*Pictures/iu)
  assert.match(prompt,/независимую часть/iu)
  assert(!/\bnoWrite\b|\bnoNetwork\b/.test(prompt))
 }
 const next=parse(album,'Новая задача: создай файл hello.js.')
 assert(!next.privatePhotos&&!next.risk)
})
test('real prohibitions survive scope analysis, in either order and across turns',()=>{
 for(const stop of ['Только чтение.','Не изменяй внешность людей и файлы.', 'Не меняй файлы.', 'Не создавай новых файлов.', 'Дождись согласования перед записью.','Без записи.']){
  for(const t of [parse(album+'\n'+stop),parse(stop+'\n'+album),parse(album+'\n'+stop,'Продолжай')]){
   assert(t.noWrite&&!allowedTool(t,'write')&&!allowedTool(t,'shell'),stop)
  }
 }
 for(const stop of ['Работай без интернета.', 'Работай офлайн.', 'Не используй сеть.', 'Без сети.', 'No network.', 'Только локально.']){
  for(const t of [parse(stop+'\n'+album),parse(album+'\n'+stop,'Продолжай')])
   assert(t.noNetwork&&!allowedTool(t,'shell'),stop)
 }
 assert(parse(album,'Теперь без интернета.').noNetwork)
 assert(!allowedTool(parse(album+'\nБез shell.'),'shell'))
 assert(!needsMax(parse(album+'\nНе придумывай дизайн.')))
 assert(!needsMax(parse(album+'\nБез креатива.')))
})
test('network scope is limited to a clear output requirement, never an ambiguous order',()=>{
 const build='Создай файл index.html. '
 const permit='Разрешено использовать интернет для получения публичных изображений. '
 for(const line of ['Готовый сайт должен работать без интернета.', 'HTML должен открываться без сети.', 'Полностью локальная работа без интернета.']){
  const t=parse(build+permit+line)
  assert(t.tools&&!t.noNetwork&&allowedTool(t,'shell'),line)
 }
 for(const line of ['Сделай сайт без интернета.', 'Работа без интернета.', 'Без интернета.','Работай без сети.']){
  assert(parse(build+permit+line).noNetwork,line)
 }
 assert(parse(build+'Без интернета.','Продолжай. '+permit+'Готовый сайт должен работать без интернета.').noNetwork)
 assert(!parse(build+'Не изменяй внешность людей.').noWrite)
 assert(parse(build+'Не изменяй внешность людей и файлы.').noWrite)
 assert(parse(build+'Не изменяй внешность людей. Не меняй файлы.').noWrite)
 assert(!parse('Создай сайт. Сначала используй локальные превью для анализа фотографий.').noWrite)
 assert(parse('Создай сайт. Сначала анализ и план.').noWrite)
})
test('local media is never bundled as an attachment to a remote author',()=>{
 const t=parse(album)
 assert(!allowedTool(t,'webfetch')&&!allowedTool(t,'websearch'))
 assert(!allowedTool(t,'question'))
 const other=parse('Обнови файл index.html.')
 assert(allowedTool(other,'question'))
})
test('a project-only HTML request retains privacy filters and review without requiring a Photos operation',()=>{
 const html='Создай файл index.html для Apple Photos. Медиатеку открывать не нужно.'
 for (const t of [parse(html),parse(html,'Продолжай')]){
  assert(t.privatePhotos&&!t.risk&&t.independent&&!t.delivery)
  assert(allowedTool(t,'write'))
 }
 assert(parse(html+' Найди личные фотографии.').risk)
 assert(parse(html+' Проведи аудит безопасности.').risk)
 assert(parse(html,'Теперь открой медиатеку.').risk)
 assert(parse(album,'Медиатеку открывать не нужно. Продолжай по плану.').risk)
})

test('visual feedback keeps the active artifact, even with an omitted noun or typo, without replaying work',()=>{
 const title='Создай сайт в index.html. Новогодняя страница. Без shell.'
 const saved='Сохранено в [Подарок](./winter/index.html).'
 for(const text of ['новогодняя должна быть как открыта','новогодняя должна выглядеть как открытка',
   'Страница должна выглядеть как открытка','Обложка должна быть светлее','да, как открытка']){
   const t=analyse([{text:title},{previousReply:saved,text}])
   assert.equal(t.startIndex,0,text)
   assert(t.visualFeedback&&t.noShell&&t.noWrite&&!t.tools&&needsMax(t)&&!t.creative.mixed,text)
   assert(!allowedTool(t,'write'))
 }
 const named=analyse([{text:'Сделай сайт'},{previousReply:'Готова зимняя страница в winter.html',text:'Зимняя должна быть как афиша'}])
 assert.equal(named.startIndex,0)
 const edit=parse(title,'Сделай новогоднюю страницу как открытку')
 assert(edit.startIndex===0&&edit.tools&&edit.noShell&&!edit.noWrite)
 const readOnly=parse(title+' Не меняй файлы.','Сделай как открытку')
 assert(readOnly.startIndex===0&&readOnly.noWrite)
 for(const q of ['Новая задача. Страница должна быть как открытка','Новогодняя поездка должна быть как в детстве',
   'Что такое открытка?','Да, как дела?','Выпускная должна быть как открытка']){
   const next=parse(title,q)
   assert.equal(next.startIndex,1,q)
   assert(!next.visualFeedback&&!next.noShell,q)
 }
 assert.equal(parse('Рассчитай 2 + 2','Страница должна выглядеть как открытка').startIndex,1)
 assert(parse('Создай новогоднюю веб-страницу').tools)
})

test('conditional file requests are clarifications and a yes does not replay a private build',()=>{
 const {answerStatus,incomplete}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 const lost='Вы имеете в виду: **новогодняя страница должна выглядеть как открытка**? Если да, уточните, какую страницу нужно изменить, и пришлите файл или ссылку на неё.'
 const task=album+' Новогодняя страница.'
 assert.equal(incomplete(lost),'требуется уточнение')
 assert.equal(incomplete('Вы имеете в виду другую страницу?'),'требуется уточнение')
 assert.equal(incomplete('Ссылка на страницу уже добавлена.'),undefined)
 assert.equal(answerStatus(parse('Переведи: Вы имеете в виду другую страницу?'),'Вы имеете в виду другую страницу?'),undefined)
 const t=analyse([{text:task},{text:'новогодняя должна быть как открыта'},{text:'да',previousReply:lost}])
 assert.equal(t.startIndex,0)
 assert(t.privatePhotos&&t.visualFeedback&&t.noWrite&&!t.tools&&needsMax(t))
 assert.match(executionPrompt(t,[{role:'user',text:task},{role:'user',text:'да'}]),/не повторяй импорт/)
})

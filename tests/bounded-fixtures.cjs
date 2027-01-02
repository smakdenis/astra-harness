// Deliberately different identifiers, commands, amounts and slide count.
const events=[
  'Напиши на JavaScript функцию bookings(stock, rows) для аудитора. Верни целиком один JS-блок CommonJS с module.exports = {bookings}. Не меняй ни один входной объект. Без файловых и сетевых операций.',
  'stock — объект ёмкостей по room. rows — массив {id,rev,ts,key,kind,room,qty}. Строки кроме rev и qty. На id выбери максимум rev, при равенстве последнюю физическую запись. Затем отсортируй по ts, при равенстве по обычному порядку строк JS (<, >) по id. Операции open, update, close или skip:',
  '- skip полностью игнорировать.',
  '- open. Сначала наличие room (BAD), затем qty > 0 (ZERO), затем key не должен быть в активных (USED), затем свободная ёмкость (FULL), иначе сохранить и списать места.',
  '- update. Сначала активность key (NONE), затем наличие room (BAD), затем qty > 0 (ZERO), затем свободная ёмкость (FULL). Если это та же room, засчитай места старой брони. Атомарно, при отказе остатки сохраняются. При успехе освободи старые места и спиши новые.',
  '- close. Другие поля игнорируются. Если нет активного key, NONE. Иначе освободи старые места, удали key, разреши новую бронь.',
  '- Ключи могут быть любыми строками. Линейная дополнительная память и сортировка только оставшихся ревизий.',
  'Верни {free,active,rejected}. По ключу брони {room,qty}. Отказы [id,код] в порядке обработки.'
].join('\n')
const program=[
  '\x60\x60\x60js',
  'function bookings(stock, rows){',
  ' const newest=new Map();',
  ' for(const row of rows){const p=newest.get(row.id); if(!p||row.rev>=p.rev)newest.set(row.id,row);}',
  ' const sorted=[...newest.values()].sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:a.id<b.id?-1:a.id>b.id?1:0);',
  ' const f=new Map(Object.entries(stock)), a=new Map(), rejected=[];',
  ' for(const {id,key,kind,room,qty} of sorted){',
  '  if(kind==="skip")continue;',
  '  const prev=a.get(key);',
  '  if(kind!=="open"&&!prev){rejected.push([id,"NONE"]);continue;}',
  '  if(kind==="close"){f.set(prev.room,f.get(prev.room)+prev.qty);a.delete(key);continue;}',
  '  const credit=prev&&prev.room===room?prev.qty:0;',
  '  if(!f.has(room))rejected.push([id,"BAD"]);',
  '  else if(qty<=0)rejected.push([id,"ZERO"]);',
  '  else if(kind==="open"&&prev)rejected.push([id,"USED"]);',
  '  else if(qty>f.get(room)+credit)rejected.push([id,"FULL"]);',
  '  else{if(prev)f.set(prev.room,f.get(prev.room)+prev.qty);f.set(room,f.get(room)-qty);a.set(key,{room,qty});}',
  ' }',
  ' return {free:Object.fromEntries(f),active:Object.fromEntries(a),rejected};',
  '} module.exports={bookings};',
  '\x60\x60\x60'
].join('\n')
const slides=[
  'Придумай содержание слайдов для комитета. Нужна ясная драматургия, замысел и связка с решением о пилоте, одна конкретная деталь на открытии и возврат к ней на финале. Аудитория знает проект.',
  'Тестовые данные.',
  'E4 — пришло 200 гостей, 40 просили о помощи, 15 оставили заявку. Пересечение неизвестно.',
  'E6 — до 50 сессий примерки. Зал 13 000 ₽, работа 20 000 ₽. Лимит бюджета 45 000 ₽.',
  'E8 — минимум 30 сессий и минимум 10 заявок за 9 дней. Добровольное согласие в каждой. Имена и телефоны больше месяца не храним. Не расширять до проверки.',
  'Ровно пять слайдов. Выведи один JSON с ключами title и sections, массив объектов heading до 60 символов и body до 225 символов. Ссылки на источники, сумма и запас. Сравнить эффект. Решение в начале и конце, обозначь владельца и стоп-условие. Без инструментов и файлов.'
].join('\n')
const idea='На столе лежит билет, переверните его в финале.'
const deck={title:'Билет на примерку',sections:[
  ['Одобрить пилот?','На столе билет. Как узнать, нужна ли примерка?'],
  ['Гостям нужна помощь','Из 200 гостей 40 просили помощи, 15 оставили заявку. Пересечение неизвестно (E4). По жребию сравним доли заявок с примеркой и в контрольной группе.'],
  ['До 50 примерок (E6)','Зал 13 000 ₽, работа 20 000 ₽. Итого 33 000 ₽, лимит 45 000 ₽, запас 12 000 ₽.'],
  ['Минимум 30 сессий и минимум 10 заявок за 9 дней (E8)','В каждой заявке добровольное согласие. Имена и телефоны храним не дольше месяца. Если любое условие не выполнено, не расширяем до проверки.'],
  ['Утвердить пилот','Переверните билет. Поручить руководителю проекта представить отчет на 10-й день после последней примерки.']
].map(([heading,body])=>({heading,body}))}
module.exports={events,program,slides,idea,deck}

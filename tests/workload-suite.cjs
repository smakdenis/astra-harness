'use strict'
// Synthetic studio work. Only task.turns goes to either arm. No private inputs,
// references in model prompts, or execution of model-generated code.
// Reuse the strict, independent JSON comparator (including duplicate-key checks).
const {grade}=require('./operations.cjs')

function generate(seed) {
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)throw RangeError('Expected unsigned 32-bit seed')
  let state=seed
  function int(min,max){
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return min+Math.floor(state/4294967296*(max-min+1))
  }
  function shuffle(items){
    const arr=items.slice()
    for(let i=arr.length-1;i>0;i--){
      const j=int(0,i)
      ;[arr[i],arr[j]]=[arr[j],arr[i]]
    }
    return arr
  }
  const tasks=[]
  function add(id,kind,text,expected,requireReview=false){
    tasks.push({id,kind,turns:[text],expected,requireReview})
  }
  function correction(text,expected){
    const t=tasks.at(-1)
    t.initial=t.expected
    t.turns.push(text)
    t.expected=expected
  }
  // Exact edge contact is legal, one centimetre of overlap is not.
  {
    const w=int(6,8)*100,d=int(4,6)*100,dx=int(13,17)*10,dy=int(6,9)*10
    const l=dx+int(2,5)*10,r=l+int(9,12)*10,h=int(10,14)*10,x=w-int(12,16)*10
    const points=shuffle([[l-dx,0],[l-dx+1,0],[l,h],[l,h-1],[x-dx,d-dy],[x-dx+1,d-dy],
      [0,d-dy+1],[-1,h],[int(0,x-dx),int(0,d-dy)]])
    const ids=points.map((_,i)=>String.fromCharCode(65+i))
    const valid=ids.filter((_,i)=>{
      const [a,b]=points[i]
      return a>=0&&b>=0&&a+dx<=x&&b+dy<=d&&(b>=h||a+dx<=l||a>=r)
    })
    add('lobby-path','architecture',
      'В лобби ось x направлена вправо, y вверх, начало в левом нижнем углу. Все размеры в см. '+
      'Границы помещения [0,'+w+'] × [0,'+d+']. Оставь свободными проход x от '+x+' до правой стены по всей высоте и вход ['+l+','+r+'] × [0,'+h+']. '+
      'Стойка шириной '+dx+' по x и глубиной '+dy+' по y должна целиком помещаться в комнате. Не поворачивай её. Касания границ допустимы, пересечения площадей запрещены. '+
      'Варианты левого нижнего угла '+ids.map((id,i)=>id+'('+points[i]+')').join(', ')+'. '+
      'Нужна независимая проверка. Верни только JSON-массив строк со всеми допустимыми буквами по алфавиту.',valid,true)
  }
  {
    const width=int(92,144)*10,panel=int(40,70),gap=int(2,5),margin=int(14,32),changed=gap+int(12,17)
    function panels(space){
      const count=Math.floor((width-2*margin+space)/(panel+space))
      return {count,free:width-count*panel-(count-1)*space}
    }
    add('facade-grid','architecture',
      'Облицовка стены длиной '+width+' см. По краям оставляем минимум по '+margin+' см свободными. По одной линии ставим максимум целых панелей шириной '+panel+' см. '+
      'Между соседями зазор ровно '+gap+' см. Верни только JSON с полями count (число панелей) и free (сумма свободных краёв в см, без межпанельных зазоров). Оба значения целые.',panels(gap))
    correction('Замени только межпанельный зазор на '+changed+' см. Остальные условия сохрани. Пересчитай максимум и оба значения в прежнем формате.',panels(changed))
  }
  // Grid auto-fit with a breakpoint, no rounding the card width before counting.
  {
    const min=int(210,265),gap=int(12,24),side=int(215,265),pad=int(15,35)
    const threshold=2*pad+side+3*min+3*gap
    const screens=shuffle([threshold-1,threshold,899,900,int(350,480)])
    const capacity=screens.map(w=>Math.floor((w-2*pad-(w>=900?side+gap:0)+gap)/(min+gap)))
    add('responsive-grid','web-design',
      'Сетка сайта занимает ширину окна за вычетом полей по '+pad+' px слева и справа. При ширине окна от 900 px включительно слева внутри сетки видна боковая панель шириной '+side+' px. '+
      'Карточка занимает минимум '+min+' px. Между карточками и между панелью и карточками по '+gap+' px. Без горизонтальной прокрутки. '+
      'Сколько полных карточек максимум в первом ряду для каждой ширины окна из '+JSON.stringify(screens)+' px? Верни только JSON-массив целых чисел в заданном порядке.',capacity)
  }
  {
    const a=1000*int(75,220),b=int(5,35)*1000,refund=int(10,30)*100,deposit=int(5,15)*1000
    const ids=shuffle(['M','K','T','S','P','B'].map(s=>s+int(10,99)))
    const rows=shuffle([[ids[0],'зачислен',a],[ids[0],'зачислен',a],[ids[1],'зачислен',b],
      [ids[2],'возвращён',refund],[ids[3],'ожидается',deposit],[ids[4],'отменён',a],[ids[5],'зачислен',b]])
    add('income-reconcile','finance',
      'Сверь журнал поступлений за месяц. Для денежного потока учитывай каждую операцию по ID один раз. Зачисления прибавь, завершённые возвраты вычти. Суммы в рублях указаны без знака. '+
      'Записи в формате ID, статус, сумма — '+rows.map(row=>row.join(', ')).join(' / ')+'. Нужна независимая проверка. '+
      'Верни только JSON с полями credited (сумма зачислений до возвратов), net (поток после возвратов), duplicate (повторяющийся ID). Суммы целые.',
      {credited:a+2*b,net:a+2*b-refund,duplicate:ids[0]},true)
  }
  {
    const count=int(45,99),rate=int(9,22)*100,markup=int(4,12),delivery=int(6,22)*500,paid=int(3,10)*1000,delta=int(3,13)
    const quote=n=>{
      const total=n*rate*(100+markup)/100+delivery
      return {total,due:total-paid}
    }
    add('finish-quote','estimate',
      'Смета отделки. Материал на '+count+' м² по '+rate+' руб. за м². Наценка '+markup+'% только на материал. Доставка '+delivery+' руб. за весь заказ. '+
      'Аванс '+paid+' руб. уже поступил. Верни только JSON с полями total (полная стоимость с наценкой и доставкой) и due (остаток к оплате), целые рубли.',quote(count))
    correction('Заказчик исключил '+delta+' м² из исходной площади. Остальные условия прежние, новых поступлений нет. Обнови обе суммы в прежнем формате.',quote(count-delta))
  }
  {
    const value=int(10,50),[a,b,c,d,e,f,g]=shuffle([...'ABCDEFG'])
    const rows=shuffle([[a,value,0],[b,value,null],[c,0,0],[d,value+1,value],[e,value,value+1],[f,value-1,value-3],[g,0,null]])
    add('inventory','data',
      'Ведомость в формате [артикул, нужно, доставлено] — '+JSON.stringify(rows)+'. Если доставлено null, остаток неизвестен. '+
      'Оставь только позиции с известной положительной недопоставкой. Отсортируй по убыванию недопоставки. Верни только JSON-массив пар [артикул, недопоставка] с целыми значениями.',
      [[a,value],[f,2],[d,1]])
  }
  // Static bug diagnosis. The only patch choices are short literal expressions.
  {
    const seq=int(8,41),labels=shuffle(['stone','glass','steel','wood']).slice(0,3)
    const options=shuffle(['id === latest','id <= latest','id < latest','id === latest - 1'])
    add('api-bug','debugging',
      'Нужна независимая проверка. Разбери JavaScript без запуска. latest — номер последнего начатого запроса.\n'+
      'let latest = '+(seq+2)+'; let shown = "empty";\nfunction done(id,value) { if (id <= latest) shown = value }\n'+
      [1,2,0].map(i=>'done('+(seq+i)+',"'+labels[i]+'")').join('\n')+'\n'+
      'Каков shown после всех вызовов сейчас? На какое условие заменить проверку, чтобы результат мог записать только последний начатый запрос? '+
      'Варианты '+options.map((expr,i)=>(i+1)+' = '+expr).join(' / ')+'. Верни только JSON с полями before (строка до правки после всех вызовов), patch (целый номер варианта) и after (строка после всех вызовов с правкой).',
      {before:labels[0],patch:options.indexOf('id === latest')+1,after:labels[2]},true)
  }
  {
    const width=int(14,20)*10,level=int(3,8),newLevel=level+1
    const rev=int(7,19),[a,b,c,d]=shuffle([...'ABCD']),widthConflict=int(0,1)===1
    const records=shuffle([
      [a,'утверждено',rev-1,width-10,level],[b,'утверждено',rev,width,newLevel],
      [c,'утверждено',rev,widthConflict?width+10:width,widthConflict?newLevel:level],
      [d,'проект',rev+1,width-20,newLevel+1]])
    add('evidence-dispute','evidence',
      'Данные источников противоречат друг другу. Для каждого поля используй только утверждённые записи максимальной утверждённой версии. '+
      'При разночтении в таком поле укажи null. Записи в формате [ID, статус, версия, ширина, этаж] — '+JSON.stringify(records)+'. '+
      'Нужна независимая проверка. Верни только JSON с полями width, floor и sources (ID использованных записей в массиве по алфавиту). Числа целые.',
      {width:widthConflict?null:width,floor:widthConflict?newLevel:null,sources:[b,c].sort()},true)
  }
  {
    const [a,b,c,u,v]=shuffle(['logo','gallery','quote','help','filter'])
    // One forward, two backward, one forward in a modal focus trap.
    add('keyboard','web-design',
      'Фокус внутри диалога циклически обходит элементы '+[a,u,b,v,c].join(', ')+' в таком порядке. '+u+' скрыт, '+v+' отключён. Их пропускаем. '+
      'Изначально выбран '+c+'. Tab идёт вперёд, Shift+Tab назад. Нажатия — Tab, Shift+Tab, Shift+Tab, Tab. '+
      'Верни только JSON-массив строк с ID фокуса после каждого нажатия, без начального ID.',[a,c,b,c])
  }
  {
    const target='P'+int(20,99),ref='P'+int(100,199),n=int(5,45),title='Зал, ось "'+int(2,9)+'"'
    const csv=['id,room,count',ref+',Вход,12',target+',"'+title.replaceAll('"','""')+'",'+n].join('\n')
    add('csv-cells','data',
      'В CSV запятая разделяет поля, двойные кавычки внутри текста удвоены. Извлеки данные по id '+target+'. Верни только JSON с полями room (строка без внешних кавычек CSV) и count (целое число).\n'+csv,
      {room:title,count:n})
  }
  {
    const draft=int(3,9),print=int(1,4),review=int(2,7),prep=int(4,15)
    const start=Math.max(draft+review,prep)
    add('critical-path','planning',
      'Две группы стартуют в момент 0. Первая готовит чертежи '+draft+' ч, затем проверяет их '+review+' ч. Вторая параллельно готовит макет '+prep+' ч. '+
      'Печать можно начать сразу после готовности и макета, и проверенных чертежей. Печать занимает '+print+' ч. '+
      'Верни только JSON с полями start (самый ранний час начала печати) и finish (час её окончания), целые числа.',{start,finish:start+print})
  }
  {
    const lots=int(12,54),views=int(2,7),bonus=int(3,12)
    add('image-count','arithmetic','Вычисли: '+lots+' × '+views+' + '+bonus+'. Только целое число.',lots*views+bonus)
  }
  return tasks
}

function gradeTurn(task,index,answer){
  if(!Number.isInteger(index)||index<0||index>=task.turns.length)return false
  if(index===task.turns.length-1)return grade(task,answer)
  return index===0&&task.initial!==undefined&&grade({expected:task.initial},answer)
}
function initialAnswers(seed){
  return new Map(generate(seed).filter(t=>t.initial!==undefined).map(t=>[t.id,t.initial]))
}
module.exports={generate,grade,gradeTurn,initialAnswers}

'use strict'
// Independent calibration exercises. The runner sends only turns to each arm.
// Grade both initial and final answers externally, without showing the oracle to the reviewer.
const {grade}=require('./blind-suite.cjs')

function generate(seed,first) {
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff) throw RangeError('Expected unsigned 32-bit seed')
  let state=seed
  function int(min,max){
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return min+Math.floor(state/4294967296*(max-min+1))
  }
  const tasks=[]
  function add(id,kind,turns,expected,requireReview=false){tasks.push({id,kind,turns,expected,requireReview})}

  // The new quantity can cross the threshold in either direction.
  {
    const threshold=int(12,30),delta=int(1,4)*(int(0,1)?1:-1)
    const qty=threshold+delta,initial=threshold-delta
    const unit=int(12,39)*100,delivery=int(6,23)*100,deposit=int(10,45)*100
    const discount=int(5,15),afterDiscount=qty*unit*(qty>=threshold?100-discount:100)/100
    const initialTotal=initial*unit*(initial>=threshold?100-discount:100)/100+delivery
    first?.set('revised-order',{total:initialTotal,due:initialTotal-deposit})
    add('revised-order','followup',[
      `В заказе для офиса ${initial} шт. светильников по ${unit} руб. При количестве от ${threshold} шт. включительно скидка ${discount}% действует на все светильники. Доставка ${delivery} руб. за весь заказ, без скидки. Уже внесено ${deposit} руб. аванса. Верни только JSON с двумя полями total (стоимость с доставкой до вычета аванса) и due (остаток к оплате), целые рубли.`,
      `Поправка. Итоговое количество заменили на ${qty} шт. Аванс уже учтён в исходных данных, второй платёж не поступал. Пересчитай по прежним условиям. Сохрани формат и поля.`
    ],{total:afterDiscount+delivery,due:afterDiscount+delivery-deposit})
  }

  // Undo the temporary reservation, preserving both the fixed and new bookings.
  {
    const capacity=int(35,65),crew=int(4,8),booked=int(11,17),hold=int(4,8),newGuests=int(2,5)
    first?.set('release-reservation',{guests:booked,free:capacity-crew-booked-hold})
    add('release-reservation','context',[
      `Вместимость зала — ${capacity} чел. Мест для команды — ${crew}, подтверждённых гостей — ${booked}. Временный резерв для партнёров — ${hold} мест. Группы не пересекаются. Верни только JSON с полями guests (только подтверждённые гости) и free (свободные места без временного резерва), целыми числами.`,
      `Отмени только временный резерв, партнёры не придут. Затем число подтверждённых гостей увеличилось на ${newGuests}. Места команды по-прежнему недоступны. Верни обновлённые значения в исходном формате.`
    ],{guests:booked+newGuests,free:capacity-crew-booked-newGuests})
  }

  // The copy of the array is shallow. shift removes an element only from b.
  {
    const x=int(4,17),y=int(20,33),z=int(36,49),step=int(2,8)
    add('shared-objects','code',[
      `Прочитай JavaScript без запуска. Какой массив возвращает последняя строка? Нужна независимая проверка. В ответе только JSON-массив целых чисел.\nconst a = [${x},${y},${z}].map(n => ({n}));\nconst b = a.slice();\nb.shift().n += ${step};\nb[0] = {n: b[0].n * 2};\nb[1].n -= ${step};\na.concat(b).map(v => v.n)`
    ],[x+step,y,z-step,2*y,z-step],true)
  }

  // A low headline price may be ineligible. In a tie, prefer the earlier date.
  {
    const hours=int(10,26),deadline=int(6,12),base=int(15,35)*100
    const bids=[
      ['A',base,int(5,22)*100,deadline],
      ['B',base+100,int(0,8)*100,deadline-1],
      ['C',base-300,0,deadline+1],
      ['D',base-100,int(19,43)*100,deadline-2]
    ]
    const eligible=bids.filter(b=>b[3]<=deadline)
      .map(([id,rate,fee,days])=>({id,total:rate*hours+fee,days}))
      .sort((a,b)=>a.total-b.total||a.days-b.days)
    const {id,total}=eligible[0]
    add('deadline-bids','procurement',[
      `Сравни подрядчиков для работы объёмом ${hours} ч. В каждой строке указаны ID, ставка за час в рублях, разовая плата за выезд в рублях и срок в днях. Предложения ${JSON.stringify(bids)}. Максимальный срок выполнения в днях — ${deadline} включительно. Работу получает один подрядчик. Выбери минимальную полную стоимость среди подходящих, при равенстве выбери с меньшим сроком. Нужна независимая проверка. Верни только JSON с полями id (строка) и total (целые рубли).`
    ],{id,total},true)
  }

  // Distinct finishes cannot share the spare tiles or one opened package.
  {
    const w=int(38,72)*10,h=int(27,36)*10,other=int(31,59)*10
    const door=int(8,12)*10,box=int(10,18)*1000
    const cartons=area=>Math.ceil(area*110/(100*box))
    const a=cartons(w*h-door*210),b=cartons(other*h)
    add('finish-packages','architecture',[
      `Две прямоугольные стены высотой ${h} см. Ширина первой ${w} см, на ней один дверной проём ${door} × 210 см. Ширина второй ${other} см, проёмов нет. Откосы не облицовываем. Для каждой стены своя плитка. Добавь к чистой площади каждой стены 10% запаса и округли вверх только число коробок. Одна коробка покрывает ${box} см². Сколько коробок купить? Верни только JSON с полями first и second для соответствующих стен, целые числа.`
    ],{first:a,second:b})
  }

  {
    const ref='T-'+int(100,999),alt='U-'+int(100,999),amount=int(215,495)*1000
    const day=int(11,24),month=int(1,9)
    const date=d=>d+'.0'+month+'.2027'
    add('signed-amendment','extract',[
      `Извлеки последнюю подписанную редакцию заявки ${ref}. Журнал от ранних записей к поздним. Подписана ${ref}, сумма ${amount} руб., срок ${date(day-2)}. Подписано изменение только суммы ${ref} до ${amount+12000} руб. Подписано изменение только срока ${ref} на ${date(day)}. Подписано изменение ${alt} до ${amount+6000} руб. на ${date(day+1)}. Проект изменения ${ref} до ${amount-8000} руб. на ${date(day+2)} отклонён. Верни только JSON с полями ref (строка), amount (целые рубли) и due (строка YYYY-MM-DD).`
    ],{ref,amount:amount+12000,due:`2027-0${month}-${day}`})
  }
  return tasks
}
// Keep initial oracles outside the serialized suite and the prompts. The
// original RC.5 suite hash remains a check on the shared inputs and final keys.
function initialAnswers(seed){
  const first=new Map()
  generate(seed,first)
  return first
}
module.exports={generate,grade,initialAnswers}

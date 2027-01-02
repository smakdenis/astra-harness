'use strict'
// Synthetic operations workload. Three structured commands and three short
// reasoning problems, one turn each. Only turns are sent to the participants.
const {isDeepStrictEqual}=require('node:util')

function generate(seed){
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)throw RangeError('Expected unsigned 32-bit seed')
  let state=seed
  function int(min,max){
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return min+Math.floor(state*(max-min+1)/4294967296)
  }
  function shuffle(items){
    const copy=items.slice()
    for(let i=copy.length-1;i>0;i--){
      const j=int(0,i)
      ;[copy[i],copy[j]]=[copy[j],copy[i]]
    }
    return copy
  }
  const tasks=[]
  function add(id,kind,text,expected){
    tasks.push({id,kind,turns:[text],expected,requireReview:false})
  }
  {
    const lines=Array.from({length:4},()=>({qty:int(2,27),price:int(120,2500)}))
    add('quote-lines','estimate','Итого сметы: '+lines.map(x=>x.qty+' × '+x.price).join(' + ')+'. Только целое число.',
      lines.reduce((s,x)=>s+x.qty*x.price,0))
  }
  {
    // A quarter percentage point of this base is always a whole number.
    const unit=int(30,420),quarters=4*int(2,24)+int(1,3)
    const rate=String(quarters/4).replace('.',',')
    add('increase','percent','Увеличь '+400*unit+' на '+rate+'%. Только целое число.',(400+quarters)*unit)
  }
  {
    const inventory=shuffle(['M','A','K','B'].map((letter,i)=>({
      bin:'P'+int(1,20),sku:letter+'-'+int(100,999),stock:i?int(1,99):0,reserved:i?int(0,1):0
    })))
    add('stock-list','projection','Извлеки поля sku, stock: '+JSON.stringify(inventory)+'. Только JSON.',
      inventory.map(({sku,stock})=>({sku,stock})))
  }
  {
    // Two branches and a distracting third branch with non-chronological IDs.
    const ids=shuffle(Array.from({length:8},(_,i)=>'R'+int(100+100*i,199+100*i)))
    const [root,base,a,b,c,d,e,other]=ids
    const branch=int(0,1)?[c,d,e]:[c,d]
    const links=shuffle([[base,root],[a,base],[b,a],[c,base],[d,c],[e,d],[other,a]])
      .map(([child,parent])=>child+' ← '+parent).join(', ')
    add('merge-base','versions',
      'Сравни редакции макета. В записи X ← Y редакция X создана из Y. Номера не задают порядок. '+
      'Исходная редакция '+root+'. Связи '+links+'. Опубликована '+b+', к выпуску предложена '+branch.at(-1)+'. '+
      'Верни только JSON с полями base (ID ближайшего общего предка обеих редакций) и changes '+
      '(массив ID на пути от этого предка до предложенной редакции, от старой к новой, без предка и включая предложенную).',
      {base,changes:branch})
  }
  {
    const t=9*60+15*int(0,6),duration=15*int(2,4)
    const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')
    // First intersection lasts 30 minutes. Second lasts 75.
    const windows=shuffle([[[0,60],[180,300]],[[15,75],[195,300]],[[30,90],[165,270]]])
    const agenda=windows.map((slots,i)=>['Ира','Лев','Яна'][i]+' '+slots.map(([a,b])=>time(t+a)+'–'+time(t+b)).join(', ')).join('. ')
    const start=t+(duration<=30?30:195)
    add('meeting','schedule',
      'Свободные интервалы трёх участников на один день в одном часовом поясе. '+agenda+'. '+
      'Найди самое раннее время общей встречи длительностью '+duration+' минут без перерыва. '+
      'Можно начать или закончить точно на границе свободного интервала. Верни только JSON с полями '+
      'start и end (начало и конец самой встречи, строки ЧЧ:ММ).',
      {start:time(start),end:time(start+duration)})
  }
  {
    const notes=shuffle([
      [true,'В чате неудобно, жду вашего звонка ближе к вечеру.'],
      [false,'Спасибо, уже перезвонили. Больше ничего не нужно.'],
      [true,'Сможете набрать меня по телефону после обеда?'],
      [false,'Хотел попросить перезвонить, но уже разобрался сам.'],
      [false,'Не звоните, ответьте в чате.'],
      [false,'Как освободится линия, я сам вам позвоню.']
    ]).map(([pending,text],i)=>({id:'C'+int(100+100*i,199+100*i),pending,text}))
    add('call-queue','inbox',
      'Разбери сообщения клиентов. Кому сотрудник ещё должен перезвонить по просьбе клиента? '+
      'Верни только JSON-массив строк с ID в порядке сообщений.\n'+notes.map(n=>n.id+' — '+n.text).join('\n'),
      notes.filter(n=>n.pending).map(n=>n.id))
  }
  return tasks
}

// Strict JSON. Object order is immaterial. Arrays, integer spelling and value
// types are part of the task. Reject duplicate keys, including escaped copies.
function grade(task,answer){
  if(typeof answer!=='string'||answer.length>4096)return false
  try{
    const parsed=JSON.parse(answer,(_,v,ctx)=>{
      if(typeof v==='number'&&(!Number.isSafeInteger(v)||String(v)!==ctx.source))throw Error('Non-canonical number')
      return v
    })
    const stack=[]
    for(const [token] of answer.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)){
      if(token==='{')stack.push(new Set())
      else if(token==='}')stack.pop()
      else if(token.endsWith(':')){
        const key=JSON.parse(token.slice(0,-1)),keys=stack.at(-1)
        if(keys.has(key))return false
        keys.add(key)
      }
    }
    return isDeepStrictEqual(parsed,task.expected)
  }catch{return false}
}

module.exports={generate,grade}

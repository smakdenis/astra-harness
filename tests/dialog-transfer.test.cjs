'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,allowedTool,requirements,fitHistory,replyExcerpt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const user=(text,previousReply)=>({role:'user',text,previousReply})
const job=user('Исправь файл stats.py. Только локально. Только JSON-объект с полями a и b.\n1. Проверь ввод\n2. Обнови вывод')
const noOps=t=>['write','read','patch','edit','shell'].every(n=>!allowedTool(t,n))
const timeline=[job,...Array.from({length:32},(_,i)=>user('Теперь уточни раздел '+i))]

test('changing only presentation cannot replay work or demand an earlier JSON schema',()=>{
  for(const [text,strict]of [['Теперь только число','number'],['Только целое число.','number'],
    ['Now just the number.','number'],['Теперь только JSON-массив','json'],['JSON only','json'],
    ['Вместо JSON дай обычным текстом'],['Ответь обычным текстом'],['В виде таблицы'],
    ['Plain text only.'],['Now show it as a table.']]){
    const turns=[...timeline,user(text,'Готово. Продолжи правки stats.py.')]
    const t=analyse(turns)
    assert(t.historyOnly&&t.startIndex===0&&t.local&&noOps(t),text)
    assert.equal(t.strict,strict,text)
    if(text.includes('массив'))assert.equal(t.container,'array')
    if(strict!=='json'||t.container==='array')assert.equal(t.requiredKeys,undefined)
    assert.deepEqual(requirements(turns),[])
  }
  for(const text of ['Теперь только число и исправь файл stats.py.','В виде таблицы сохрани данные в report.csv.','Now show it as a table and edit stats.py.'])
    assert(!analyse([job,user(text)]).historyOnly,text)
})

test('a cancellation holds across bare resume requests until the user actually changes task',()=>{
  for(const text of ['Отмена.','Отмени задачу','Не продолжай!','Прекрати работу.','Cancel that.','Do not continue.']){
    const history=[...timeline,user(text),user('Продолжай','Edit stats.py again.')]
    const t=analyse(history)
    assert(t.stopped&&t.local&&t.startIndex===0&&noOps(t),text)
    const fresh=analyse([...history,user('Новая задача. Переведи слово cancel')])
    assert(!fresh.stopped&&!fresh.local&&fresh.startIndex===history.length)
  }
  for(const text of ['Отмени только последнюю правку','Не продолжай список, объясни пункт 2','Как работает отмена?'])
    assert(!analyse([job,user(text)]).stopped,text)
})

test('number explanations bind a full grouped or signed value in the last visible reply',()=>{
  const previousReply='Общий итог 55 990 000. Доля −4,5 %. Расходы 1,230,416.25.\n\nAstra Auto · выполнено · 285'
  for(const text of ['Почему 55 990 000?', 'Почему 55990000?', 'Почему -4.5%?', 'How did you get 1,230,416.25?']){
    const t=analyse([job,user(text,previousReply)])
    assert(t.historyOnly&&t.startIndex===0&&noOps(t)&&!t.strict,text)
  }
  for(const text of ['Почему 990?', 'Почему 55?', 'Почему 4,5%?', 'Почему 285?', 'Why 416.25?', 'Почему 90 000?'])
    assert.equal(analyse([job,user(text,previousReply)]).startIndex,1,text)
})

test('a correction to the same period keeps the workbook, explicit topic boundaries clear it',()=>{
  const sheet=user('Проверь реестр за 2026 год. Только локально. Не меняй файлы.\nAttached file: \x60/project/Реестр.xlsx\x60')
  for(const text of ['Нет, я имел в виду 2025.', 'No, I meant 2025.', 'Нет, за 2025 год']){
    const t=analyse([sheet,user(text),user('Продолжай')])
    assert(t.startIndex===0&&t.local&&t.kind==='spreadsheet'&&t.noWrite,text)
  }
  for(const prefix of ['Сменим тему. ', 'Другая тема: ', 'New topic — ', 'Change of topic: ']){
    const t=analyse([sheet,user(prefix+'Где упомянут Реестр.xlsx?')])
    assert.equal(t.startIndex,1,prefix)
    assert(!t.tools&&!t.historyOnly&&!t.local&&!t.strict,prefix)
  }
  assert.equal(analyse([user('Объясни явление дифракции.'),user('Нет, я имел в виду 2025.')]).startIndex,1)
})

test('held-out grouped figures remain discoverable in the 2000-character OpenCode turn window',()=>{
  for(let i=1;i<=48;i++){
    const digits=String(10000123+314159*i)
    const printed=digits.replace(/\B(?=(\d{3})+(?!\d))/gu,[' ','\u00a0','\u202f'][i%3])
    const figure=(i%2?'−':'')+printed
    const query=(i%2?'А почему именно -':'Where did the ')+digits+(i%2?'?':' come from?')
    const source='Начало. '+'ЛОТ-4321 без цены. '.repeat(430+i)+'ИТОГ '+figure+' руб. '+'Проверены данные в memo.csv. '.repeat(380-i)+'Конец.'
    const recent=replyExcerpt(source,query,2000)
    assert(recent.length<=2000&&recent.includes(figure),query)
    assert(analyse([job,user(query,recent)]).historyOnly)
    const material=fitHistory([job,{role:'assistant',text:source},user(query)],query)
    assert(material[1].text.includes(figure),query)
    assert.equal(analyse([job,user('Почему '+digits.slice(-3)+'?',recent)]).startIndex,1)
  }
})

test('a passage boundary must not split the queried amount',()=>{
  const figure='55 990 000'
  for(let offset=0;offset<=figure.length;offset++){
    for(const start of [500-offset,3500-offset]){
      const source=' '.repeat(start)+figure+' '.repeat(4000-start-figure.length)
      const excerpt=replyExcerpt(source,'Почему 55990000?',2000)
      assert(excerpt.length<=2000&&excerpt.includes(figure),'split at '+start)
    }
  }
})

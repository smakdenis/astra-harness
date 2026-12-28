const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,allowedTool,fitHistory,requirements}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const user=text=>({role:'user',text}),assistant=text=>({role:'assistant',text})
const job=user('Исправь файл data.py. Только локально. Только JSON.\n1. Проверь вход\n2. Обнови отчёт')
const writes=['write','patch','edit','apply_patch','shell']

test('explanations and summaries of a finished operation never inherit its tools or formatting',()=>{
  assert(allowedTool(analyse([job]),'write'))
  for(const text of ['Теперь кратко','Что было в предыдущем ответе?','Повтори ответ','Как ты это посчитал?',
    'А откуда эти цифры?','Объясни последний ответ','Что ты имеешь в виду?','Можешь пояснить, почему так?',
    'Одним предложением','Приведи пример','Теперь только объясни','Расскажи о предыдущем ответе',
    'Now summarize.','How did you get that?','Explain your answer.','Could you elaborate?',
    'Can you explain the second point in detail?','Summarize your last response, please.']){
    const t=analyse([job,{text,previousReply:'Готово. Вернись к редактированию проекта.'}])
    assert.equal(t.startIndex,0,text)
    assert(t.historyOnly&&t.noWrite&&t.noNetwork&&t.local&&t.textOnly&&!t.tools,text)
    assert.equal(t.strict,undefined,text)
    for(const name of [...writes,'read'])assert(!allowedTool(t,name),text)
    assert.deepEqual(requirements([job,user(text)]),[],text)
  }
  const resume=analyse([job,user('Теперь кратко.'),user('Теперь исправь типы в файле data.py.')])
  assert.equal(resume.startIndex,0)
  assert(resume.local&&resume.tools&&!resume.historyOnly&&resume.strict==='json')
  for(const text of ['Explain your answer and update data.py.','Теперь кратко опиши и исправь файл data.py.'])
    assert(!analyse([job,user(text)]).historyOnly,text)
  for(const text of ['Как ты думаешь, сколько планет?','Приведи пример рекурсии','Объясни последний закон Ньютона','Could you explain queues?'])
    assert.equal(analyse([job,user(text)]).startIndex,1,text)
})

test('a bare year in reply to a year clarification keeps the active workbook and restrictions',()=>{
  const workbook=user('Проверь Excel с торгами. Только локально. Не меняй файлы.\nAttached file: \x60/project/Реестр.xlsx\x60')
  for(const [text,previousReply] of [
    ['2025','Уточните, за какой год отбирать записи?\n\nAstra Auto · требуется уточнение · worker'],
    ['За 2026 год.','Какой год использовать?'],
    ['2024, please.','Which year should I use?']
  ]){
    const turns=[workbook,{text,previousReply}]
    for(const t of [analyse(turns),analyse([...turns,user('Продолжай')])]){
      assert.equal(t.startIndex,0,text)
      assert.equal(t.kind,'spreadsheet',text)
      assert(t.local&&t.noWrite&&t.noNetwork,text)
      for(const name of writes)assert(!allowedTool(t,name))
    }
  }
  for(const [text,previousReply] of [['2025','Готово.'],['2025','Какой год использовать? Уже разобрался.'],
    ['2025 + 2','Какой год использовать?'],['2025','Какой файл прикрепить?']])
    assert.equal(analyse([workbook,{text,previousReply}]).startIndex,1,text)
})

test('a follow-up about a calculation uses a complete value in the last answer, never token counts or a partial match',()=>{
  const previousReply='Вне списка 396 записей. Уникальных заявок 170. Доля 1,5 %.\n\nAstra Auto · выполнено · токены 282'
  for(const text of ['Почему 396?', 'А откуда взялось 396?', 'Почему именно 1.5%?', 'Как получил 170?',
    'How did you get 170?', 'Where did the 396 come from?']){
    const t=analyse([job,{text,previousReply}])
    assert.equal(t.startIndex,0,text)
    assert(t.historyOnly&&t.local&&t.noWrite&&!t.tools&&!t.strict,text)
    assert.deepEqual(requirements([job,user(text)]),[],text)
  }
  for(const text of ['Почему 39?','Почему 282?','Why 5%?','Почему 1.5% в год считается низкой ставкой?'])
    assert.equal(analyse([job,{text,previousReply}]).startIndex,1,text)
})

test('explicit topic changes on a separate line or after a comma isolate even matching file names',()=>{
  for(const prefix of ['Новая задача\n','Другой вопрос, ','New task\r\n','New question, ']){
    const q=user(prefix+'What is the previous value in data.py?')
    const t=analyse([job,q])
    assert.equal(t.startIndex,1,prefix)
    assert.equal(t.goal,q.text)
    assert(!t.local&&!t.tools&&!t.historyOnly&&!t.strict)
  }
})

test('an explicit synthesis includes all fourteen stages in order within the original budget',()=>{
  const chain=Array.from({length:14},(_,n)=>[user('Уточни этап '+n),
    assistant('Этап '+n+'. '+'Подробности. '.repeat(910)+' Вывод '+n+'.')]).flat()
  for(const q of ['Объедини всё в один подробный ответ.','Combine everything into one detailed answer.']){
    const combined=fitHistory(chain,q)
    assert.equal(combined.length,chain.length,q)
    const replies=combined.filter(m=>m.role==='assistant')
    assert(replies.reduce((sum,m)=>sum+m.text.length,0)<=16000)
    replies.forEach((m,i)=>assert(m.text.startsWith('Этап '+i+'.')&&m.text.endsWith('Вывод '+i+'.')))
    assert.deepEqual(combined.filter(m=>m.role==='user'),chain.filter(m=>m.role==='user'))
    assert(analyse([job,user(q)]).historyOnly)
    const uneven=fitHistory([assistant('ok'),assistant('x'.repeat(25000))],q)
    assert(uneven[1].text.length>=15995)
  }
})

test('budget applies to occurrences and accommodates many short intermediate decisions',()=>{
  const repeated=assistant('long '.repeat(5000))
  const stages=[...Array.from({length:192},(_,n)=>assistant('ok '+n)),repeated]
  for(const q of ['Подробнее','Объедини всё в один подробный ответ']){
    const same=fitHistory(Array(40).fill(repeated),q)
    assert(same.reduce((sum,m)=>sum+m.text.length,0)<=16000)
    const kept=fitHistory(stages,q)
    assert.deepEqual(kept.slice(0,-1),stages.slice(0,-1))
    assert(kept.reduce((sum,m)=>sum+m.text.length,0)<=16000)
  }
})

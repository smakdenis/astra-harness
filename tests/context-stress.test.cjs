const test=require('node:test'),assert=require('node:assert/strict')
const {analyse,allowedTool,fitHistory,requirements}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const user=text=>({role:'user',text}),assistant=text=>({role:'assistant',text})
const job=user('Исправь файл data.py. Только локально. Только JSON.\n1. Проверь вход\n2. Обнови отчёт')
const writes=['write','patch','edit','apply_patch','shell']

test('recall works with visible turns and as the first user message after a native compaction',()=>{
  const {executionPrompt,contextMissing,incomplete}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const previousReply='Обновление с версии 9 до 14 завершено.'
  for(const text of ['видишь что выше в чате делали?', 'А ты видишь историю чата?', 'Помнишь, что мы обсуждали?',
    'Что делали выше?', 'На чём мы остановились?', 'Напомни, что мы уже сделали и на чём остановились.',
    'Ты видишь контекст этого чата?', 'О чём шла речь?', 'Что было в этом чате?', 'Ты помнишь наш диалог?',
    'Can you see the chat history?', 'Where did we leave off?', 'What did we discuss earlier?']){
    for(const turns of [[job,{text,previousReply}],[{text,previousReply}],[{text}]]){
      const t=analyse(turns)
      assert.equal(t.startIndex,0,text)
      assert(t.historyOnly&&t.noWrite&&t.noNetwork&&t.textOnly&&!t.tools&&!t.strict,text)
      assert.equal(t.local,turns.length>1)
      for(const name of [...writes,'read'])assert(!allowedTool(t,name))
      assert.deepEqual(requirements([job,user(text)]),[])
      assert.match(executionPrompt(t,[assistant(previousReply),user(text)]),/версии 9 до 14/)
    }
  }
  const denial='Нет, предыдущую историю чата и выполненные действия я здесь не вижу — только текущее сообщение и системный контекст. Не буду делать вид, что помню.'
  for(const answer of [denial,'Я не вижу историю чата.', 'В этом чате нет предыдущих сообщений.', 'I cannot see the previous messages.']){
    assert(contextMissing(answer),answer)
    assert.equal(incomplete(answer),'требуется уточнение')
  }
  for(const answer of ['Вижу сводку. Полной истории чата у меня нет.', 'Не вижу историю платежей.', 'Нет сообщений об ошибках.', 'Пользователь написал «Я не вижу историю чата».'])
    assert(!contextMissing(answer),answer)
  for(const text of ['Как хранить историю чата?', 'Что делали древние римляне?', 'Ты видишь ошибку в коде?', 'Новая задача: видишь что выше в чате делали?','What is chat history?']){
    const t=analyse([job,{text}])
    assert.equal(t.startIndex,1,text)
    assert(!t.historyOnly&&!t.local,text)
  }
  assert(!analyse([job,user('Напомни, что сделали, и исправь файл data.py.')]).historyOnly)
  assert(analyse([{text:'Повтори ответ',hasSummary:true}]).historyOnly)
  assert(!analyse([{text:'Новый вопрос. Повтори ответ',hasSummary:true}]).historyOnly)
  assert(!analyse([{text:'Почему небо голубое?',hasSummary:true}]).historyOnly)
})

test('questions about results work directly after native answers without re-running the writer',()=>{
  const previousReply='Обновили до версии 14. Прошли 317 тестов. В первом срезе 800 строк.'
  for(const text of ['Сколько тестов прошло?', 'До какой версии обновили?', 'Сколько строк было в первом срезе?']){
    for(const sequence of [[job,{text,previousReply}],[{text,previousReply}]]){
      const t=analyse(sequence)
      assert.equal(t.startIndex,0,text)
      assert(t.historyOnly&&t.noWrite&&!t.tools&&!t.strict,text)
    }
    assert.deepEqual(requirements([job,assistant(previousReply),user(text)]),[])
  }
  for(const text of ['Сколько лет было Пушкину?', 'Новая задача: сколько тестов прошло?', 'Какие тесты были и запусти их снова?'])
    assert(!analyse([job,{text,previousReply}]).historyOnly,text)
})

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
test('recall with a request for specific details remains read-only after compaction',()=>{
  const {chatRecall,contextMissing,historicalImageQuestion,recalledTopic}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const question='На чём мы остановились? Напомни согласованные процент, срок, номер согласования и кто должен сделать следующий шаг. До 55 слов.'
  const t=analyse([{text:question,hasSummary:true}])
  assert(t.historyOnly&&t.noWrite&&!t.tools)
  assert(!chatRecall('На чём мы остановились? Напомни сроки и запусти сборку.'))
  assert(!chatRecall('Новая задача. Напомни историю чата.'))
  assert(contextMissing('В доступной мне переписке нет данных о согласованных сроках. Пришлите предыдущую переписку.'))
  const imageQuestion='На первом скриншоте какая надпись у кнопки?'
  assert(historicalImageQuestion(imageQuestion))
  assert(analyse([{text:imageQuestion,hasSummary:true}]).historyOnly)
  assert(!historicalImageQuestion('На первом скриншоте какая надпись у кнопки? Исправь файл.'))
  assert.equal(recalledTopic('Вернёмся к проекту «Фонарь», о котором говорили выше. Какие последние процент и срок были согласованы?'),'Фонарь')
  assert(!recalledTopic('Вернёмся к проекту «Фонарь». Когда выполнишь? Запусти сборку.'))
})

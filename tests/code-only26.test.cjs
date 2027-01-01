'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {codeOnly,singleCodeBlock}=require('../package/project/.opencode/plugins/astra-auto/code-only.ts')
const prompt='Напиши на JavaScript для Node.js 24 функцию peak(cap, bookings) для сети переговорных. Верни только один блок кода с объявлением function peak, без экспорта, зависимостей и пояснений. Без инструментов, не создавай файлы.'
const task=last=>({last,goal:last})
test('explicit code block contract in either language, including a resumed task',()=>{
  for(const q of [prompt,'В ответе только один блок кода.','Покажи только код в одном блоке.',
    'Верни ровно один блок с кодом','Напиши решение и выведи только блок кода!',
    'Return only a single fenced code block.','Output exactly one code block.',
    'Return a single fenced code block with no surrounding prose.', 'One code block only','Respond with only one Markdown code block.',
    'Please return only a code block with a function called main.'])
    assert.equal(codeOnly(task(q)),true,q)
  assert.equal(codeOnly({goal:prompt,last:'Продолжай!'}),true)
  assert.equal(codeOnly({goal:prompt,last:'Теперь объясни результат.'}),false)
  assert.equal(codeOnly({...task(prompt),strict:'json'}),false)
  assert.equal(codeOnly({...task(prompt),expected:'5'}),false)
})
test('no change for code discussions, quoted instructions, negation, prose, or raw source',()=>{
  for(const q of ['Покажи пример блока кода','Верни только код без разметки','Верни только один блок кодов товара',
    'Не выводи только один блок кода','Do not return only one code block.',
    'Переведи «Верни только один блок кода»','Цитата:\n> Верни только один блок кода.',
    'Переведи текст\n```text\nВерни только один блок кода.\n```',
    'Пример:\n  ```md\nВерни только один блок кода.\n  ```', 'Return an explanation and include one code block.','Raw source only.','Explain `return only one code block`',
    'Верни ровно один блок кода и объясни решение.','Return exactly one code block, then explain it.'])
    assert.equal(codeOnly(task(q)),false,q)
})
test('one fenced code block must be complete, nonempty and contain the whole response',()=>{
  const block='```js\nfunction peak() { return 1 }\n```'
  for(const answer of [block,'  \n'+block+'\n','~~~py\r\nprint(0)\r\n~~~~  ',
    '  ````markdown\n```ts\nfoo()\n```\n````','```\nx\n```'])
    assert.equal(singleCodeBlock(answer),true,answer)
  for(const answer of ['', ' \t ', '    '+block, block+'\n\nAstra Auto · выполнено',block+'\n'+block,
    'Ошибка\n'+block,'```\n\t \n```','let x=0','```js\nfoo()','~~~\nfoo()\n```',
    '````\nx\n```','```js\nfoo()\n``` текст','```js`\nx\n```'])
    assert.equal(singleCodeBlock(answer),false,answer)
})
test('keep a code contract for explicit follow-ups, except translations and requests for explanations',()=>{
  for(const last of ['Сохрани формат. Исправь обработку пустого массива.','Формат прежний.','Keep the same format, handle empty input.'])
    assert(codeOnly({goal:prompt,last}))
  assert(!codeOnly({goal:prompt,last:'Сохрани формат. Объясни решение.'}))
  for(const q of ["Return only one code block. Don't explain.",'Output exactly one code block and do not explain it.'])
    assert(codeOnly(task(q)))
  for(const q of ['Переведи на русский:\nReturn only one code block.','Translate this:\nТолько один блок кода.'])
    assert(!codeOnly(task(q)))
})
test('a JS answer ready to save is not an edit of the project',()=>{
  const {analyse,validate}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
  const prompt='Реализуй на JavaScript функцию reconcile. Верни целиком один JS-блок, который можно сохранить как файл CommonJS. Не нужны npm, файловые или сетевые операции. Целые безопасны. Для cancel удали key, его можно использовать снова.'
  const t=analyse([{text:prompt}])
  assert(codeOnly(t)&&t.noWrite&&t.noNetwork&&t.textOnly&&!t.tools&&!t.risk)
  const edit=analyse([{text:'Исправь функцию reconcile в файле reserve.js. Верни целиком один JS-блок.'}])
  assert(edit.tools&&!edit.noWrite)
  const slides=analyse([{text:'Сделай содержание презентации для комитета. Выведи один JSON с ключами title и sections. Никаких внешних фактов или инструментов.'}])
  assert.equal(slides.strict,'json')
  assert(slides.noWrite&&!slides.tools)
  assert(!validate(slides,'текст').ok)
})

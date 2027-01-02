const {test}=require("node:test"),assert=require("node:assert/strict")
const {specialistRole,analyse,usageAudit,wantsReview,exact}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
const read=text=>analyse([{text}])
const head="Аудит затрат. Можно ли сэкономить 30%, сократив токены рецензирования на 50%? Данные ниже: id тип статус(a=принято,u=без подтверждения,r=в работе) полныйСчётчик totalБезКэша изНихReview причинаОстановки. Все завершённые ходы с полным счётчиком, включая нули. Без файлов."
const rows="\n1 spreadsheet u 1 200 30 review\n2 code a 1 100 10 -\n3 text r 0 90 8 -\n4 creative u 1 0 0 -"
test("usage metrics and row labels do not imply credentials or an Excel job",()=>{
  const t=read(head+rows)
  assert(!t.tools&&!t.risk&&t.textOnly&&t.kind==="math")
  assert.equal(specialistRole(t),"sol")
  assert.deepEqual(usageAudit(t).metrics,[300,40,200,90,200,20,70])
  assert(!usageAudit(read(head+rows+"\n1 code u 1 80 10 -")))
  assert(!usageAudit(read(head+rows.replace("200 30","10 30"))))
  assert(!usageAudit(read(head+" Нужна независимая проверка."+rows)))
  assert(read(head+" Покажи токен доступа."+rows).risk)
  assert.equal(read("Измени таблицу в report.xlsx").kind,"spreadsheet")
})
test("bounded analysis skips optional review, explicit review is retained",()=>{
  const q="Сравни данные ниже без файлов. Только в чате."
  const t=read(q+rows)
  assert(!wantsReview(t)&&!t.tools)
  assert(wantsReview(read(q+" Обязательна независимая проверка."+rows)))
  assert.equal(exact("Сколько 25% от 360?"),"90")
  assert.equal(exact("25% от 13"),"3.25")
})
test("the controller schedules the requested reviewer, not the code author",()=>{
  const {executionPrompt,reviewPrompt}=require("../package/project/.opencode/plugins/astra-auto/core.ts")
  const text="Разработай чистую JS функцию. Только один блок кода CommonJS. Без файлов, shell и сети. Гарантированы безопасные суммы. Нужна независимая проверка другой моделью."
  const t=read(text),material=[{role:"user",text}]
  assert(t.independent&&wantsReview(t)&&t.noShell&&t.noNetwork&&!t.tools&&!t.risk)
  assert.match(executionPrompt(t,material),/Контроллер передаст результат/)
  assert.match(reviewPrompt(material,"module.exports = () => 1"),/рецензию сейчас/)
  assert(read(text+" Не выводи пароль.").risk)
})

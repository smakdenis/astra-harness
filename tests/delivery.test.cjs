const test=require('node:test'),assert=require('node:assert/strict')
const {completeAnswer,analyse,needsDelivery,roundStatus}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const model={providerID:'fixture',id:'writer',variant:'high'}
const reply=(text,finish='stop')=>({type:'assistant',finish,model,content:[{type:'text',text}]})
const more={type:'synthetic',text:'Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces.'}
const cut=text=>reply(text,'length')
const idle={type:'idle',outcome:'succeeded'}

test('one visible delivery includes each native length fragment once and preserves whitespace',()=>{
  const first=cut('# Report\n\nНачало разбора и сере')
  first.content.unshift({type:'text',native:{phase:'commentary'},text:'working'})
  const mid=cut('дина.\n\n```ts\n  const question = ')
  const end=reply('42\n```')
  assert.equal(completeAnswer([first,more,mid,more,end,idle]),'# Report\n\nНачало разбора и середина.\n\n```ts\n  const question = 42\n```')
  const tail='Вторая часть начинается с полного предложения и важной оговорки.'
  assert.equal(completeAnswer([cut('Первая часть.\n'+tail),more,reply(tail+'\nИтог.')]),'Первая часть.\n'+tail+'\nИтог.')
  const draft='An entire initial section could be repeated by the model. '.repeat(60)
  assert.equal(completeAnswer([cut(draft),more,reply(draft+'Second.')]),draft+'Second.')
})
test('never join tool data, errors, reviewer messages, other models or ordinary chat turns',()=>{
  for(const barrier of [{...more,type:'user'},{type:'synthetic',text:'Job finished',metadata:{source:'shell'}},idle,reply('previous turn')]){
    assert.equal(completeAnswer([cut('old'),barrier,reply('new')]),'new')
  }
  for(const old of [reply('old'),{...cut('old'),model:{...model,variant:'low'}},{...cut('old'),error:{type:'aborted'}},
    {...cut('old'),content:[{type:'tool',name:'read'},{type:'text',text:'old'}]}]){
    assert.equal(completeAnswer([old,more,reply('new')]),'new')
  }
  assert.equal(completeAnswer([cut('unconfirmed'),more,idle]),'')
  const pending='[ASTRA_CONTINUE] Начало готово. Осталось обновить счётчик.'
  const control=completeAnswer([cut('Проверяю'),more,reply(pending),idle])
  assert.equal(control,pending)
  assert.equal(roundStatus(control),'more')
})
test('delivery guard distinguishes a promise from requested prose and an actual result',()=>{
  const task=text=>analyse([{text}])
  assert(needsDelivery(task('Дай подробный разбор причин простоя.'),'Изучу и подготовлю подробный разбор.'))
  assert(!needsDelivery(task('Переведи на русский «I will check».'),'Проверю.'))
  assert(!needsDelivery(task('Напиши короткое сообщение партнёру о проверке.'),'Проверю и отпишусь.'))
  assert(!needsDelivery(task('Ответь дословно. Проверю.'),'Проверю.'))
  assert(!needsDelivery(task('Что означает жёлтая лампа?'),'Проверю. Она показывает заряд.'))
})

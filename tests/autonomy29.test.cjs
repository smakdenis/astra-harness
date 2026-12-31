'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {analyse,wantsReview}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
const task=(...texts)=>analyse(texts.map(text=>({text})))
test('initiative does not suppress required checks or cause a false delegation conflict',()=>{
 for(const phrase of ['Реализуй всё самостоятельно, от поиска фотографий до проверки.', 'Самостоятельно найди активную версию.','Самостоятельно открой публичную карточку товара.','Действуй самостоятельно. Не проси меня выбирать фотографии.','Собери инструкцию для самостоятельного запуска.', 'Сделай обложку для песни Solo.']){
   const t=task('ЗАДАЧА СРОЧНАЯ. '+phrase+'\nОбнови файл каталога и проверь результат.')
   assert(!t.solo,phrase)
   assert(t.independent&&wantsReview(t),phrase)
 }
 const request=task('Действуй самостоятельно. Нужна независимая рецензия.')
 assert(request.independent&&!request.solo)
})
test('explicit solo mode and prohibitions are still binding across follow-ups',()=>{
 for(const mode of ['Самостоятельно:', 'Без делегирования.', 'Не делегируй.', 'Без субагентов.', 'Solo:', 'Do not delegate.', 'No subagents.']){
   const t=task(mode+' Обнови файл отчёта.','Продолжай')
   assert(t.solo&&t.independent,mode)
 }
})

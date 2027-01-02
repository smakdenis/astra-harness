'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {planLayout}=require('../package/project/.opencode/plugins/astra-auto/layout.ts')

const works={Y:[61,11,'лужа'],J:[52,12,'мост'],P:[73,16,'канал'],K:[40,7,'лодка'],M:[78,14,'волна'],W:[89,19,'брызги']}
const table=Object.entries(works).map(([id,[width,cost,title]])=>[id,width,cost,'—',title].join(' ')).join('\n')
const brief=`Придумай мини-выставку фотографий о воде с поворотом за угол.
После буквы указаны ширина рамы в см и полная цена в тысячах рублей.
${table}

Выбери пять разных работ до 62 тысяч включительно. На стене I длиной 275 см размести три, на стене II длиной 198 см две. Между соседними рамами ровно 12 см, группа на каждой стене строго по центру, у каждого края не менее 25 см. Центры на высоте 157 см. Для каждой работы укажи горизонтальную координату центра в см от начала своей стены по ходу движения.

Дай название, порядок и координаты, точную стоимость, объясни историю. Только текст, без инструментов и файлов.`
const marker=order=>'[[LAYOUT '+order+']]'

test('all ordered selections agree with direct width and cost checks',()=>{
 const plan=planLayout(brief)
 assert.ok(plan?.hint)
 let valid=0,checked=0
 // Enumerate the ordered five-tuples, including permutations within both walls.
 function visit(ids){
  if(ids.length<5){
   for(const id of Object.keys(works))if(!ids.includes(id))visit([...ids,id])
   return
  }
  const [a,b,c,d,e]=ids.map(id=>works[id][0])
  const price=ids.reduce((sum,id)=>sum+works[id][1],0)
  const ok=a+b+c+24+50<=275&&d+e+12+50<=198&&price<=62
  const order=ids.slice(0,3).join('')+'/'+ids.slice(3).join('')
  const result=plan.expand(marker(order))
  checked++
  if(!ok)return assert.equal(result,undefined,order)
  valid++
  assert.equal(result.match(/\b[YJPKMW]\b/g)?.join(''),ids.join(''),order)
  assert.ok(result.replace(/\s/g,'').includes(String(price*1000)),order)
 }
 visit([])
 assert.deepEqual([checked,valid],[720,72])
})

test('equality at the budget and both edges is allowed, half centimeters survive',()=>{
 const text=brief.replace('пять','5').replace('три,','3,').replace('две.','2.')
  .replace('275 см','260 см').replace('198 см','180 см').replace('62 тысяч','60 тысяч')
 const result=planLayout(text).expand('Вода\n'+marker('YJP/KM')+'\nПоворот')
 assert.ok(result.startsWith('Вода\n')&&result.endsWith('\nПоворот'))
 assert.doesNotMatch(result,/LAYOUT/)
 assert.match(result,/Y\D*55,5[\s\S]*J\D*124\b[\s\S]*P\D*198,5[\s\S]*K\D*45\b[\s\S]*M\D*116\b/)
 assert.match(result,/\b25\b/)
 assert.match(result,/\b157\b/)
 assert.match(result,/\b60\s?000\b/)
})

test('changed group sizes and shuffled inventory keep the author’s order',()=>{
 const text=brief.replace(table,table.split('\n').reverse().join('\n'))
  .replace('пять','шесть').replace('две.','три.').replace('198 см','310 см').replace('62 тысяч','79 тысяч')
 const result=planLayout(text).expand(marker('PJK/WMY'))
 assert.equal(result.match(/\b[YJPKMW]\b/g)?.join(''),'PJKWMY')
 assert.match(result,/\b79\s?000\b/)
})

test('marker expansion rejects duplicates, unknown IDs, wrong wall sizes and multiple plans',()=>{
 const plan=planLayout(brief)
 const plain='Кураторский текст без маркера.'
 assert.equal(plan.expand(plain),plain)
 // The last ID uses a Cyrillic M, absent from the Latin inventory.
 for(const order of ['YYP/KM','YJP/KY','YJP/KZ','YJ/PKM','YJP/K','YJPKM','YJP/K\u041c'])
  assert.equal(plan.expand(marker(order)),undefined,order)
 assert.equal(plan.expand(marker('YJP/KM')+'\n'+marker('JPY/MK')),undefined)
 assert.equal(plan.expand('Строка '+marker('YJP/KM')),undefined)
 assert.equal(plan.expand('[[LAYOUT YJP/KM'),undefined)
})

test('excessive variant counts fall back without offering a truncated selection',()=>{
 const crowded=[...'ABCDEFGHIJ'].map(id=>id+' 20 1 — этюд').join('\n')
 assert.equal(planLayout(brief.replace(table,crowded)),undefined)
 assert.equal(planLayout(brief+'\n'+'я'.repeat(8000)),undefined)
})

test('missing units, ambiguous rows and impossible constraints leave the normal route intact',()=>{
 for(const [from,to] of [
  ['тысячах рублей','евро'],['ширина рамы в см','ширина рамы в мм'],
  ['W 89 19','M 89 19'],['W 89 19','W 89'],['W 89 19','W'],['62 тысяч','62 тысяч долларов'],['на высоте 157 см','на разной высоте'],
  ['строго по центру','прижата к углу'],['ровно 12 см','не менее 12 см'],
  ['пять разных','шесть разных'],['до 62 тысяч','до 10 тысяч'],['275 см','100 см']
 ])assert.equal(planLayout(brief.replace(from,to)),undefined,from)
})

test('symmetry is a shortcut for the writer and never a new acceptance rule',()=>{
 const rows=[...'JKMPWY'].map((id,i)=>id+' '+(40+i*10)+' '+(10+i)+' — кадр').join('\n')
 const text=brief.replace(table,rows).replace('275 см','250 см').replace('198 см','220 см')
   .replace('62 тысяч','70 тысяч').replace('12 см','10 см')
 const plan=planLayout(text)
 assert.match(plan.hint,/одинаковыми полями/)
 assert.doesNotMatch(plan.hint,/JKM\/PW/)
 const expanded=plan.expand(marker('JKM/PW'))
 assert.match(expanded,/Поля по 40 см/)
 assert.match(expanded,/Поля по 30 см/)
 assert.match(expanded,/60 000 ₽/)
 assert.equal(plan.expand('LAYOUT JKM/PW'),undefined)
})

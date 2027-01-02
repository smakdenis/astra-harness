'use strict'
const rules='Сверь синтетические данные для Excel за март 2025. Для ID бери максимальную ревизию, при равенстве последнюю. Затем отбрось VOID и другие месяцы. SALE увеличивает, REF уменьшает оборот. Используй цену операции. Возврат не делает остаток отрицательным. По дате и затем ID. Причины QTY, PRICE, SKU, OVER. Остатки до начала месяца T=2.'
const plan={month:'2025-03',opening:{T:2},revision:'max',tie:'last',filter:'after',order:['date','id'],reject:['QTY','PRICE','SKU','OVER'],sale:1,ref:-1,price:'transaction',includeOpening:false}
const task=rules+'\n\nID;rev;date;type;sku;qty;price\n'+Array.from({length:45},(_,i)=>
  'unit'+i+';1;2025-03-15;SALE;T;1;8').join('\n')+'\n\nТолько JSON с ключами sku, totals и rejected. Поля inc, dec, units, net. Без инструментов.'
module.exports={plan,task,rules}

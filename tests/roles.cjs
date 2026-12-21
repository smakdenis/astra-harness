'use strict'
// Manual local comparison. Generated source is displayed, never evaluated.
const {target}=require('../package/project/.opencode/helpers/local.cjs')
const prompt='Тест без инструментов и делегирования. Только JSON: {"facts":[код,количество,дней],"sum":число,"boxes":[[x,y,w,h],...],"js":"выражение"}. Заявка K-07: 80 шт, 12 дней. Правка только количества: 75. Цена 100 руб/шт, скидка 8% только на товар, доставка 450. sum — итог. Независимое ТЗ дизайнера: три равных прямоугольника подряд слева направо в холсте 1000x600, отступы слева и справа по 30, сверху и снизу 60, зазоры 20. js — чистая JS стрелка (a)=>... возвращающая первый не-null элемент массива или null, сохранять 0 и false, без внешнего состояния.'
async function compare(id){
  const {baseURL,model}=target(id)
  const native=id==='ollama',start=Date.now()
  const r=await fetch(native?'http://127.0.0.1:11434/api/chat':baseURL+'/chat/completions',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),
    headers:{'content-type':'application/json'},
    body:JSON.stringify({model,messages:[{role:'user',content:prompt}],stream:false,
      ...(native?{think:false,keep_alive:0,options:{num_gpu:0,num_predict:1024,temperature:0}}:
        {max_tokens:1536,temperature:0,reasoning_effort:'low'})})})
  if(!r.ok) throw Error(String(r.status))
  const d=await r.json()
  const answer=native?d.message.content:d.choices[0].message.content
  console.log({id,ms:Date.now()-start,tokens:d.usage?.total_tokens??d.prompt_eval_count+d.eval_count,answer})
}
compare(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1})

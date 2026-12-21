// Standalone synthetic benchmark. Requires the local Muse server.
const assert=require('node:assert/strict')
const worker=require('../package/project/.opencode/helpers/worker.cjs')
const {target}=require('../package/project/.opencode/helpers/local.cjs')
const raw=`01 1040 0 14 24 50 0;02 960 2000 15 36 30 0;03 1000 1200 12 24 50 5;04 920 5000 10 12 40 0;05 990 900 14 36 60 2;06 980 1200 11 24 30 3;07 950 900 13 24 0 0;08 910 6000 12 36 50 0;09 925 0 16 24 20 1;10 1020 0 9 36 50 7;11 1000 0 14 24 50 4;12 925 500 14 23 10 0;13 945 2100 12 24 40 0;14 990 600 14 36 50 5;15 940 0 10 24 51 3;16 995 0 12 24 50 5;17 960 900 14 24 40 2;18 930 100 15 36 20 2;19 1000 0 10 36 50 6;20 965 2000 14 12 10 5;21 920 2600 12 24 40 0;22 970 0 14 24 50 2;23 940 0 13 36 40 0;24 955 1000 12 24 50 2;25 900 0 14 24 55 0;26 998 0 13 36 30 4;27 930 400 14 24 50 0;28 950 700 11 24 20 2;29 1010 1000 13 24 30 7;30 920 1100 14 36 50 0`
const amendments='02 срок 14; 05 аванс 50; 19 срок 15; 23 доставка 1500; 27 цена 970; 30 гарантия 18; 12 гарантия 24; 12 затем срок 16; 28 доставка 1080.'
const prompt=`Заказ 120 шт., срок <= 14, гарантия >=24 мес, предоплата <=50%. Строки id цена/шт доставка/партию дней гарантия аванс% скидка% (только на товар). Все цены с НДС. Сначала применить поправки. Верни только JSON массив всех допущенных [id,итого] по возрастанию итога, при равенстве по меньшему сроку затем id. ${raw}. Поправки: ${amendments}`
const cloud=[["28",112800],["21",113000],["24",113308],["16",113430],["14",113460],["29",113716],["17",113796],["10",113832],["22",114072],["23",114300],["07",114900],["26",114969.6],["03",115200],["08",115200],["11",115200],["06",115272],["13",115500],["27",116800],["02",117200],["05",117324],["01",124800]]
function compute(changes) {
  const rows=raw.split(';').map(s=>s.split(' ').map(Number))
  for(const [id,col,value] of changes) rows[id-1][col]=value
  return rows.filter(([,,,d,w,a])=>d<=14&&w>=24&&a<=50)
    .map(([id,p,f,d,,,s])=>[id,(120*p*(100-s)+100*f)/100,d])
    .sort((a,b)=>a[1]-b[1]||a[2]-b[2]||a[0]-b[0]).map(([id,n])=>[String(id).padStart(2,'0'),n])
}
const gold=compute([[2,3,14],[5,5,50],[19,3,15],[23,2,1500],[27,1,970],[30,4,18],[12,4,24],[12,3,16],[28,2,1080]])
function grade(rows) {
  const a=rows.map(([id,n])=>[String(id).padStart(2,'0'),Number(n)])
  return {count:a.length,correct:gold.filter(([id,n])=>a.some(([i,x])=>i===id&&x===n)).length,
    exact:JSON.stringify(a)===JSON.stringify(gold),first:a[0]}
}
async function main(){
  const {baseURL,model}=target('muse10')
  const count=async content=>(await(await fetch('http://127.0.0.1:8081/tokenize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content})})).json()).tokens.length
  console.log({gold,cloud:grade(cloud),inputMuseUnits:await count(prompt)})
  const t=Date.now()
  const response=await worker.rpc('auto',{method:'tools/call',params:{name:'worker',arguments:{task:'extract',text:'Поправки к предложениям (номер, поле, новое значение): '+amendments}}})
  const text=response.content[0].text
  console.log({text,ms:Date.now()-t})
  const fields=['','цена','доставка','срок','гарантия','аванс']
  const changes=[...text.toLowerCase().matchAll(/(?:^|[^\d])(\d{1,2})[^\d\n]{0,25}?(цена|доставка|срок|гарантия|аванс)[^\d\n]{0,12}(\d+)/g)].map(([,id,f,x])=>[+id,fields.indexOf(f),+x])
  if(changes.length===9 && changes.every(([id])=>id>=1&&id<=30)){
    const result=compute(changes)
    console.log({hybrid:grade(result),outputMuseUnits:await count(JSON.stringify(result))})
  } else console.log('FAIL CLOSED: unparsed amendments',changes.length)
  const start=Date.now()
  const r=await(await fetch(baseURL+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content:prompt}],max_tokens:3072,temperature:0,reasoning_effort:'low'})})).json()
  assert.ok(r.choices,r.error?.message)
  const answer=r.choices[0].message.content||''
  console.log({ms:Date.now()-start,usage:r.usage,stop:r.choices[0].finish_reason,answer:answer.slice(0,600)})
  try {console.log('Muse',grade(JSON.parse(answer.replace(/```json|```/g,'').trim())))} catch {console.log('No usable JSON')}
}
main().catch(e=>{console.error(e);process.exitCode=1})

// A bounded constraint solver for two centred rows of framed works.
// Supply all feasible partitions or none. Never rank the creative choices.
type Frame={width:number,price:number,description:string}
type Wall={label:string,length:number,count:number}
export type Layout={hint:string,subjects:(order:string)=>string[],expand:(answer:string)=>string|undefined}

const counts:Record<string,number>={одна:1,одну:1,один:1,две:2,два:2,три:3,четыре:4,пять:5,шесть:6,семь:7,восемь:8,девять:9,десять:10,одиннадцать:11,двенадцать:12}
function count(s:string){return /^[1-9]\d?$/u.test(s)?Number(s):counts[s.toLowerCase()]}
function unique(text:string,re:RegExp){
  const found=[...text.matchAll(re)]
  if(found.length===1)return found[0]
}
function parse(text:string){
  if(text.length>8000||/\[\[|\x60{3}|[{}]|(?:таблиц|в формате|вариант[аыов]|альтернатив|скидк|наценк|доставк|пересчит|вместо|исключи работ|миллиметр|доллар|евро|USD|EUR|[$€])/iu.test(text))return
  const lines=text.trim().split(/\r?\n/u).map(s=>s.trim().replace(/[ \t\u00a0\u202f]+/gu," "))
  const header=lines.findIndex(s=>/ширина (?:рамы|рам|работы) (?:в см|\(см\)),? и (?:полная )?(?:цена|стоимость) (?:в тысячах рублей|в тыс\.? руб(?:лей|\.)?|\(тыс\.? руб\.?\))[.:]?$/iu.test(s))
  if(header<0||lines.some((s,i)=>i!==header&&/ширина (?:рамы|рам|работы)/iu.test(s)))return
  const frames=new Map<string,Frame>()
  let i=header+1
  while(!lines[i]&&i<lines.length)i++
  for(;i<lines.length;i++){
    const row=/^([A-Z]) ([1-9]\d{0,3}) ([1-9]\d{0,5}) [—–-] (.+)$/u.exec(lines[i])
    if(!row)break
    if(frames.has(row[1]))return
    frames.set(row[1],{width:+row[2],price:+row[3],description:row[4]})
  }
  if(frames.size<2||frames.size>12||lines.slice(i).some(s=>/^(?:[a-z][\s,:;—–-]|\p{L}[\s,:;]+\d)/iu.test(s)))return
  const rules=lines.slice(i).join(" ")
  const total=unique(rules,/(?:выбери|подбери|отбери) (\p{L}+|\d+) (?:разных |различных )?(?:работ[уы]?|фотографи[ий]|снимк(?:а|ов)) (?:до|на сумму до|не дороже) ([1-9]\d{0,6}) (?:тысяч[иу]?|тыс\.?)(?: руб(?:лей|\.)?)?(?: включительно)?(?=[.,!;]|$)/giu)
  const walls:Wall[]=[]
  for(const w of rules.matchAll(/(?:на стене|стена) ([a-z0-9]{1,4}) (?:длиной )?([1-9]\d{0,4}) см[, :] *(?:(?:размести|повесь|расположи|[—–-]) )?(\d+|\p{L}+)(?![\p{L}\d])/giu)){
    walls.push({label:w[1],length:+w[2],count:count(w[3])})
  }
  const gap=unique(rules,/(?:между (?:соседними )?(?:рамами|работами)|зазор|интервал) (?:ровно |[—–-] )?(\d{1,4}) см(?!\p{L})/giu)
  const edge=unique(rules,/(?:у каждого края|от каждого края|с каждого края|по краям) (?:не менее|минимум) ([1-9]\d{0,3}) см(?!\p{L})/giu)
  const height=unique(rules,/(?:центры|центры работ|центры рам) на высоте ([1-9]\d{0,3}) см(?!\p{L})/giu)
  if(!total||!gap||!edge||!height||walls.length!==2||walls[0].label.toUpperCase()===walls[1].label.toUpperCase()||
     !walls.every(w=>w.count>0)||walls[0].count+walls[1].count!==count(total[1])||count(total[1])>frames.size||
     !/на каждой стене (?:строго )?по центру/iu.test(rules)||
     !/координат\p{L}* центр\p{L}* (?:в см |в сантиметрах )?от начала (?:своей |каждой )?стены по ходу движения/iu.test(rules))return
  if((lines.join(" ").match(/\d[ ]*см(?!\p{L})/giu)??[]).length!==5)return
  return {frames,walls,gap:+gap[1],margin:+edge[1],height:+height[1],budget:+total[2]}
}
const cm=(x:number)=>String(x).replace(".",",")
const key=(ids:string)=>[...ids].sort().join("")
export function planLayout(text:string):Layout|undefined{
  const spec=parse(text)
  if(!spec)return
  const {frames,walls,gap,margin,height,budget}=spec
  const ids=[...frames.keys()].sort(),allowed=new Map<string,string[]>()
  let visits=0,size=0
  function group(which:number,from:number,chosen:string,first:string,width:number,price:number):boolean{
    if(++visits>20000)return false
    const wall=walls[which]
    if(chosen.length===wall.count){
      if(!which)return group(1,0,"",chosen,0,price)
      if(++size>120)return false
      const matches=allowed.get(first)??[]
      matches.push(chosen)
      allowed.set(first,matches)
      return true
    }
    for(let i=from;i<=ids.length-wall.count+chosen.length;i++){
      const id=ids[i]
      if(first.includes(id))continue
      const f=frames.get(id)!
      const next=width+f.width+(chosen?gap:0)
      if(next+2*margin>wall.length||price+f.price>budget)continue
      if(!group(which,i+1,chosen+id,first,next,price+f.price))return false
    }
    return true
  }
  if(!group(0,0,"","",0,0)||!size)return
  // Prefer symmetry as a visual starting point when it leaves a genuine
  // choice and every feasible work is still represented. It is not a rule.
  const extent=(ids:string)=>[...ids].reduce((n,id)=>n+frames.get(id)!.width,0)+(ids.length-1)*gap
  const pairs=[...allowed].flatMap(([a,others])=>others.map(b=>[a,b]))
  const even=pairs.filter(([a,b])=>walls[0].length-extent(a)===walls[1].length-extent(b))
  const coverage=(rows:string[][])=>new Set(rows.flat().join("")).size
  const balanced=even.length>=2&&even.length<=8&&even.length*2<=pairs.length&&coverage(even)===coverage(pairs)
  const map=balanced?even.map(x=>x.join("/")).join(", "):[...allowed].map(([a,b])=>a+":"+b.join(",")).join(";")
  if(map.length>600)return
  const options=balanced?"С одинаковыми полями на обеих стенах подходят "+map+". Можно и другое допустимое сочетание.":
    "Подходящие наборы (первая стена:варианты второй) — "+map+"."
  const anchor=/(?:за угол|поворот|после угла)/iu.test(text)?
    "Свяжи два соседних снимка на повороте видимой деталью, которая изменит смысл первого. ":""
  const hint=anchor+"Остановись на первом выразительном решении без перебора и выдуманных событий. "+options+
    "\nПорядок внутри стен свободный. Вместо расчётов дай отдельную строку [[LAYOUT буквы/буквы]] по ходу движения. Контроллер сам вставит координаты, поля, высоту, зазор и цену (около 45 слов)."
  function expand(answer:string){
    if(!answer.includes("[["))return /\bLAYOUT [A-Z]+\//iu.test(answer)?undefined:answer
    const marker=/^[ \t]*\[\[LAYOUT ([A-Z]+)\/([A-Z]+)\]\][ \t]*$/mu.exec(answer)
    if(!marker||answer.split("[[").length!==2||answer.split("]]").length!==2||
       !allowed.get(key(marker[1]))?.includes(key(marker[2])))return
    let price=0
    const rows=walls.map((wall,i)=>{
      const items=[...marker[i+1]].map(id=>({id,...frames.get(id)!}))
      const edge=(wall.length-items.reduce((w,f)=>w+f.width,0)-(items.length-1)*gap)/2
      let x=edge
      const order=items.map(f=>{
        const center=x+f.width/2
        x+=f.width+gap
        price+=f.price
        return f.id+" — "+cm(center)
      })
      return "Стена "+wall.label+". "+order.join(", ")+". Поля по "+cm(edge)+" см."
    })
    return answer.replace(marker[0],["Центры от начала каждой стены по ходу движения, см",...rows,
      "Высота центров — "+height+" см. Зазор — "+gap+" см. Стоимость — "+price+" 000 ₽."].join("\n\n"))
  }
  return {hint,expand,subjects:(order:string)=>[...order].map(id=>frames.get(id)?.description??"")}
}

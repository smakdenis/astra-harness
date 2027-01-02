// One bounded, tool-free answer with locally checkable evidence. This is
// not an independent model's opinion. The reserved reviewer handles doubts.
import type {Task,Policy} from "./core.ts"
import type {DepthPlan} from "./review-depth.ts"
import {planLayout,type Layout} from "./layout.ts"
import {checkCases} from "./js-cases.ts"
import {singleCodeBlock} from "./code-only.ts"

export type ProPlan=
  | {kind:"examples";name:string;params:string[];guide:string}
  | {kind:"layout";layout:Layout;limit:number;card:number;guide:string}
export type ProResult={kind:ProPlan["kind"];checks:number}
const explicit=/(?:независим|втор\p{L}* (?:модел|мнени|оценк|проверк|реценз)|отдельн\p{L}* (?:модел|агент|проверк|реценз)|(?:друг|ещ[её] одн)\p{L}* (?:модел|агент)|реценз|проверяющ|ревью|перепроверь|аудит|обязательн\p{L}* провер|independent|review|audit|second (?:opinion|model|check)|another (?:agent|model))/iu
const casesGuide="Для локальной проверки после единственного блока отдельная служебная строка ASTRA_CASES=[[[аргументы],результат],…] (строгий JSON). Три разных коротких числовых примера по условию: граница, обычный, нетривиальное совпадение. Строка будет удалена. Предпочти простые циклы, массивы, явные ; без вспомогательных функций."
const designGuide="Пусть за углом зритель увидит то, чего ему недоставало в предыдущем кадре. Замкни ряд перекличкой с первым снимком. Название в кавычках «», в тексте назови видимую деталь каждого фото. Заверши строкой Карточка — «фраза»."
export function proPlan(t:Task,p:Policy,depth:DepthPlan|undefined):ProPlan|undefined{
  if(!depth||depth.mode!=="standard"||!p.localExact||p.research===false||p.adaptiveRouting===false||
     !t.autoMerit||!t.independent||!t.textOnly||!t.noNetwork||!t.noWrite||t.goal!==t.last||t.startIndex||
     t.choice||t.avoid||t.solo||t.stopped||t.statusOnly||t.historyOnly||t.implementation||t.risk||t.tools||
     t.modalities.length||t.fullLog||t.strict||t.createExact||t.delivery||t.diagnostic||t.creative?.mixed||
     t.expected!==undefined||t.pairedBrief||t.splitBrief||t.bytes>4096||explicit.test(t.last)||
     !/(?:без инструментов|without tools|no tools)/iu.test(t.last)||/ASTRA_CASES|\x60{3}/u.test(t.last))return
  if(depth.family==="algorithm"&&t.kind==="code"&&!t.creative&&/\b(?:javascript|js)\b/iu.test(t.last)&&
     /(?:массив|array)/iu.test(t.last)&&/(?:целы|integer|числ|numbers?)/iu.test(t.last)&&
     !/(?:не запускай|без (?:запуска|выполнения|тестов)|do not (?:run|test|execute)|без провер|не проверяй|асинхрон|строк[аиу]|график|регулярн\p{L}* выражен|\b(?:eval|import|require|async|file|network|string|json|bigint|process|fetch|unsafe)\b)/iu.test(t.last)){
    const signatures=[...t.last.matchAll(/(?:функци[яию]|function)\s+([A-Za-z_]\w{0,47})\s*\(\s*([A-Za-z_]\w{0,47}(?:\s*,\s*[A-Za-z_]\w{0,47}){0,4})\s*\)/giu)]
    if(signatures.length!==1)return
    const [,name,params]=signatures[0]
    return {kind:"examples",name,params:params.split(/\s*,\s*/u),guide:casesGuide}
  }
  if(depth.family==="design"&&t.creative&&/(?:выставк|развеск)/iu.test(t.last)&&
     /названи/iu.test(t.last)&&/(?:поворот|за угол)/iu.test(t.last)&&
     !/(?:второй вариант|несколько|логотип|контакт|прайс|точн\p{L}* текст|обязательно (?:используй|включи)|запрети|исключи)/iu.test(t.last)){
    const limits=[...t.last.matchAll(/(?:до|не более)\s+(\d{1,3})\s+слов/giu)]
    const card=/карточк\p{L}* [^.!?\n]{0,80}(?:фраз\p{L}*|слоган) (?:до|не более) (\d{1,2}) слов/iu.exec(t.last)
    const total=/(?:до|не более)\s+(\d{2,3}) слов (?:во вс[её]м ответе|всего)/iu.exec(t.last)
    if(!total||!card||limits.length!==2||+total[1]<95||+total[1]>350||+card[1]<3||+card[1]>30)return
    const layout=planLayout(t.last)
    if(layout)return {kind:"layout",layout,limit:+total[1],card:+card[1],guide:designGuide}
  }
}

// Private suffixes are recognized only for our own exact worker protocol.
// Never send them back as answers, even on a separate review or a retry.
export function proPayload(raw:string){
  const pos=raw.search(/(?:^|\r?\n)[ \t]*ASTRA_CASES\b/u)
  if(pos<0)return {answer:raw}
  const answer=raw.slice(0,pos).trimEnd()
  const data=/^ASTRA_CASES\s*=\s*(\[[^\r\n]*\])$/u.exec(raw.slice(pos).trim())?.[1]
  return {answer,data}
}
export function restoredProBrief(source:string,text:string,layout?:Layout){
  const from=(prefix:string)=>source.startsWith(prefix+"\n\n")&&source.slice(prefix.length).trimStart().startsWith(text)
  if(from(casesGuide))return "examples"
  if(layout&&from(layout.hint+"\n"+designGuide))return "layout"
}
function verifyExamples(plan:Extract<ProPlan,{kind:"examples"}>,raw:string,compile:(s:string)=>void):ProResult|undefined{
  const {answer,data}=proPayload(raw)
  if(!data||data.length>3000||answer.length>9000||!singleCodeBlock(answer))return
  const lines=answer.trim().split(/\r?\n/u)
  if(!/^(?:\x60{3}|~{3})(?:js|javascript)?\s*$/iu.test(lines[0]))return
  const src=lines.slice(1,-1).join("\n").trim()
  if(!/^function\s/u.test(src)||!/\breturn\b/u.test(src))return
  const rows=JSON.parse(data)
  if(!Array.isArray(rows)||rows.length!==3)return
  const keys=new Set<string>(),outputs=new Set<string>()
  const cases=[]
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==2||!Array.isArray(row[0])||row[0].length!==plan.params.length||
       !row[0].some(Array.isArray))return
    keys.add(JSON.stringify(row[0]));outputs.add(JSON.stringify(row[1]))
    cases.push({args:row[0],expected:row[1]})
  }
  if(keys.size!==3||outputs.size<2||!cases.some(c=>c.args.some((v:unknown)=>Array.isArray(v)&&v.length>=2)))return
  compile(src) // Parse only. The host never evaluates model-generated JS.
  if(checkCases(src,plan.name,plan.params,cases)===true)return {kind:"examples",checks:cases.length}
}

const tokens=(s:string)=>s.toLowerCase().replace(/ё/g,"е").match(/[\p{L}\d]+/gu)??[]
const nouns=(s:string)=>tokens(s).filter(w=>w.length>=4).map(w=>w.slice(0,Math.min(5,w.length===4?4:w.length-1)))
function verifyGallery(plan:Extract<ProPlan,{kind:"layout"}>,raw:string,final:string):ProResult|undefined{
  const marker=/^\s*\[\[LAYOUT ([A-Z]+)\/([A-Z]+)\]\]\s*$/mu.exec(raw)
  if(!marker||plan.layout.expand(raw)!==final||raw===final||final.includes("[[")||tokens(final).length>plan.limit)return
  const plain=raw.replace(marker[0],"\n").replace(/[*_#]/gu,"").trim()
  const title=/^«([^«»\n]{2,80})»[. ]*\r?\n/u.exec(plain)
  const card=/\nКарточка(?: покупателя)?\s*[:—-]?\s*«([^«»\n]+)»[.!]?\s*$/iu.exec(plain)
  if(!title||!card||tokens(card[1]).length>plan.card||tokens(card[1]).length<2||
     /[0-9₽$€]|рубл|цен[аыу]|стоимост|куп[иь]|покупа|закаж|приобрет|[.!?]\s+\p{L}/iu.test(card[1]))return
  const story=plain.slice(title[0].length,card.index)
  if(!/(?:поворот|за углом|после угла|повернув|за поворотом|за стеной|свернув)/iu.test(story)||
     /(?:\d+\s*(?:см|руб|₽|тыс)|подсвет|экран|проектор|надпис|баннер|не могу|не удалось|планирую|следующий шаг)/iu.test(plain))return
  const words=tokens(story),labels=plan.layout.subjects(marker[1]+marker[2])
  // Require a separate visible detail from each selected description.
  // This checks grounding, not the artistic value of the story.
  const used=new Set<number>()
  for(const label of labels){
    const stems=nouns(label)
    const at=words.findIndex((w,i)=>!used.has(i)&&stems.some(stem=>w.startsWith(stem)))
    if(at<0)return
    used.add(at)
  }
  if(words.length<3*labels.length||new Set(words).size<12)return
  return {kind:"layout",checks:labels.length}
}
export function verifyPro(plan:ProPlan,raw:string,final:string,compile:(s:string)=>void):ProResult|undefined{
  try{
    if(plan.kind==="examples")return proPayload(raw).answer===final?verifyExamples(plan,raw,compile):undefined
    return verifyGallery(plan,raw,final)
  }catch{return}
}

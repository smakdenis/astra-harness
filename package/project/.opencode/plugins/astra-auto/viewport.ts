// Static hints only. Browser geometry, dynamic styles and nested layout still
// need visual review. Never run page code or resolve external styles here.
// Scan forward once. A partial page can end inside an SVG, so only report
// a literal closing tag for which there was no opening tag.
export function siteSvgIssues(html:string):string[]{
  if(!html||html.length>500000)return []
  const token=/<!--|<!\[CDATA\[|<(\/?)([a-z][\w:.-]*)(?=[\s/>])/gi
  let depth=0
  for(let m;m=token.exec(html);){
    if(!m[2]){
      const end=html.indexOf(m[0]==="<!--"?"-->":"]]>",token.lastIndex)
      if(end<0)return []
      token.lastIndex=end+3
      continue
    }
    const name=m[2].toLowerCase(),start=token.lastIndex
    let i=start
    for(;i<html.length&&html[i]!==">";i++){
      if(html[i]==="<")return []
      if(html[i]==="'"||html[i]==='"'){
        i=html.indexOf(html[i],i+1)
        if(i<0)return []
      }
    }
    if(i===html.length)return []
    token.lastIndex=i+1
    if(!m[1]&&/^(script|style|textarea|title)$/.test(name)){
      if(depth&&html[i-1]==="/")continue
      const close=new RegExp("</"+name+"\\s*>","ig")
      close.lastIndex=token.lastIndex
      if(!close.exec(html))return []
      token.lastIndex=close.lastIndex
    }else if(name==="svg"){
      if(!m[1]){if(html[i-1]!=="/")depth++}
      else if(html.slice(start,i).trim())return []
      else if(depth)depth--
      else{
        const line=html.slice(0,m.index).split(/\r\n?|\n/).length
        return ["Строка "+line+" — лишний </svg>. Удали непарный закрывающий тег."]
      }
    }
  }
  return []
}

const widths=[320,390,768,1440]
type Style=Map<string,string>
const label=/^(?:[.#][A-Za-z_][\w-]{0,62}|[a-z][\w-]{0,30})$/
const px=(v?:string)=>v&&/^\d{1,5}(?:\.\d+)?px$/.test(v)?parseFloat(v):0

function media(query:string,width:number){
  return query.replace(/^(?:only\s+)?screen\s+and\s+/i,"").split(/\s+and\s+/i).every(q=>{
    const m=/^\(\s*(min|max)-width\s*:\s*(\d{1,5})px\s*\)$/i.exec(q)
    return !!m&&(m[1].toLowerCase()==="min"?width>=+m[2]:width<=+m[2])
  })
}

function issue(style:Style,width:number){
  const get=(k:string)=>style.get(k)
  if(get("display")==="none"||get("display")==="inline"||/^(absolute|fixed)$/.test(get("position")??"")||get("transform"))return
  const min=px(get("min-width"))
  if(min>width)return "min-width:"+min+"px"
  if(get("max-width")&&get("max-width")!=="none")return
  const fixed=px(get("width"))
  if(fixed>width)return "width:"+fixed+"px"
  if(get("width")&&get("width")!=="auto")return
  const ratio=/^(\d{1,5}(?:\.\d+)?)(?:\s*\/\s*(\d{1,5}(?:\.\d+)?))?$/.exec(get("aspect-ratio")??"")
  const h=px(get("min-height"))
  if(!ratio||!h||Number(ratio[2])===0)return
  const derived=h*Number(ratio[1])/Number(ratio[2]??1)
  if(derived>width+.5)return "min-height:"+h+"px × aspect-ratio "+ratio[0]+" ≈ "+Math.round(derived)+"px"
}

export function siteWidthIssues(html:string):string[]{
  if(html.length>500000)return []
  const source=html.replace(/<!--[\s\S]*?-->|<(script|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,"")
  const css=[...source.matchAll(/<style\s*>([\s\S]*?)<\/style\s*>/gi)].map(m=>m[1]).join("\n")
  if(!css||css.length>120000)return []
  const markup=source.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi,"")
  const used=new Set<string>()
  for(const [tag,name] of markup.matchAll(/<([a-z][\w-]*)\b[^<>]*>/gi)){
    if(/^(?:svg|path|circle|rect|symbol|canvas|img|video|picture|defs|use|g)$/i.test(name))continue
    used.add(name.toLowerCase())
    for(const [,key,,value] of tag.matchAll(/\s(class|id)\s*=\s*(["'])(.*?)\2/gi)){
      if(key.toLowerCase()==="id")used.add("#"+value)
      else for(const n of value.split(/\s+/))used.add("."+n)
    }
  }
  const parts=css.replace(/\/\*[\s\S]*?\*\//g,"").split(/([{}])/)
  const found=new Map<string,string>()
  for(const width of widths){
    const stack=[true],rules=new Map<string,Style>()
    for(let i=1;i<parts.length;i+=2){
      if(parts[i]==="}"){
        if(stack.length===1)return []
        stack.pop()
        continue
      }
      const active=stack[stack.length-1],head=parts[i-1].trim()
      stack.push(active&&/^@media\b/i.test(head)&&media(head.slice(6).trim(),width))
      if(!active||head.startsWith("@")||parts[i+2]!=="}")continue
      const body=parts[i+1].split(";")
      const selectors=head.split(",")
      if(selectors.length>32)continue
      for(const token of selectors){
        const key=token.trim()
        if(!label.test(key)||!used.has(key))continue
        let style=rules.get(key)
        if(!style){style=new Map();rules.set(key,style)}
        for(const entry of body){
          const [k,v]=entry.split(":",2)
          if(v)style.set(k.trim().toLowerCase(),v.trim().toLowerCase())
        }
      }
    }
    if(stack.length>1)return []
    for(const [key,style] of rules){
      const risk=issue(style,width)
      if(!risk||found.has(key))continue
      found.set(key,"При "+width+"px проверь "+key+" ("+risk+"). Ограничь ширину по контейнеру с учётом полей без обрезки содержимого.")
      if(found.size===3)return [...found.values()]
    }
  }
  return [...found.values()]
}

function luminance(value:string){
  if(value==="white")return 1
  if(value==="black")return 0
  if(!/^#(?:[\da-f]{3}|[\da-f]{6})$/.test(value))return NaN
  const hex=value.length===4?value.slice(1).replace(/./g,"$&$&"):value.slice(1)
  const [r,g,b]=[0,2,4].map(i=>{
    const c=parseInt(hex.slice(i,i+2),16)/255
    return c<=.04045?c/12.92:((c+.055)/1.055)**2.4
  })
  return .2126*r+.7152*g+.0722*b
}

// Only opaque literals and explicit stops. The painted area under each
// glyph, interpolation, inherited colours and dynamic styles need review.
function contrast(text:string,background:string){
  const fg=luminance(text)
  const gradient=/^linear-gradient\(([^()]+)\)$/.exec(background)
  const stops=gradient?gradient[1].split(",").map(s=>s.trim()):[background]
  if(gradient){
    if(/^(?:-?[\d.]+deg|to (?:left|right|top|bottom))$/.test(stops[0]))stops.shift()
    if(stops.length<2||stops.length>12)return NaN
  }
  return Math.min(...stops.map(s=>{
    const bg=luminance(gradient?s.replace(/\s+[\d.]+%$/,""):s)
    return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)
  }))
}

export function siteContrastIssues(html:string):string[]{
  if(!html||html.length>500000)return []
  if((html.match(/<style\b/gi)?.length??0)>64)return []
  const source=html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|template|svg|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,"")
  const css=[...source.matchAll(/<style\s*>([\s\S]*?)<\/style\s*>/gi)].map(m=>m[1]).join("\n")
  if(css.length>120000||(css.match(/\/\*/g)?.length??0)>512)return []
  const markup=source.replace(/<style\b[^<>]*>[\s\S]*?<\/style\s*>/gi,"")
  const parts=css.replace(/\/\*[\s\S]*?\*\//g,"").split(/([{}])/)
  const rules:{key:string;body:string;rank:number}[]=[]
  let depth=0
  for(let i=1;i<parts.length;i+=2){
    if(parts[i]==="}"){if(--depth<0)return [];continue}
    if(depth++||parts[i+2]!=="}")continue
    const body=parts[i+1]
    if(!/\b(?:color|background|background-image|display|opacity|visibility)\s*:/i.test(body))continue
    for(const key of parts[i-1].split(",").map(s=>s.trim())){
      if(label.test(key))rules.push({key,body,rank:key[0]==="#"?2:key[0]==="."?1:0})
      if(rules.length>512)return []
    }
  }
  if(depth)return []
  rules.sort((a,b)=>a.rank-b.rank)
  const found=new Map<string,string>()
  let budget=500000,count=0
  for(const [,name,attrs,content] of markup.matchAll(/<(button|a)(?=[\s>])([^<>]*)>([\s\S]{0,2048}?)<\/\1\s*>/gi)){
    if(++count>128)break
    if(!content.replace(/<[^<>]*>|&nbsp;/gi,"").trim()||/\shidden\b/i.test(attrs))continue
    const tag=name.toLowerCase(),keys=new Set([tag])
    let inline=""
    for(const [,attr,,value] of attrs.matchAll(/\s(class|id|style)\s*=\s*(["'])(.*?)\2/gi)){
      if(attr.toLowerCase()==="style")inline=value
      else if(attr.toLowerCase()==="id")keys.add("#"+value)
      else for(const n of value.split(/\s+/))keys.add("."+n)
    }
    const matched=rules.filter(r=>keys.has(r.key))
    if(inline)matched.push({key:tag,body:inline,rank:3})
    const style:Style=new Map()
    let target=tag
    for(const {key,body} of matched){
      if((budget-=body.length)<0)return [...found.values()]
      for(const entry of body.toLowerCase().split(";")){
        const [k,v]=entry.split(":",2).map(s=>s.trim())
        if(!v)continue
        if(k==="background"||k==="background-color"||k==="background-image")target=key
        if(k==="background"){
          style.set("background-color",v)
          style.set("background-image",Number.isFinite(luminance(v))?"none":v)
        }else style.set(k,v)
      }
    }
    if(style.get("display")==="none"||style.get("visibility")==="hidden"||Number(style.get("opacity")??1)!==1)continue
    const image=style.get("background-image")
    const ratio=contrast(style.get("color")??"",image&&image!=="none"?image:style.get("background-color")??"")
    if(ratio<4.5)found.set(target,"Проверь контраст текста "+target+" на фоне. По цветам CSS минимум ≈ "+ratio.toFixed(2)+":1, ориентир для обычного текста 4.5:1.")
    if(found.size===3)break
  }
  return [...found.values()]
}

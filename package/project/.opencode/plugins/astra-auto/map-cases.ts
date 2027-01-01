// Interpreter for nonrecursive CommonJS functions operating on JSON rows.
// Model text is never evaluated by the host. There are no JS call targets,
// imports, prototype lookups, field writes, recursion or ambient globals.
import {isDeepStrictEqual} from "node:util"
type Value=string|number|boolean|null|undefined|Row|Value[]|Map<string,Value>
type Row={[k:string]:Value}
type Eval=()=>Value
type Step=()=>void|"break"|"continue"|{result:Value}
class InvalidAccess extends Error{}
export type Case={args:unknown[];expected:unknown;sortLimit:number}
function need(x:unknown):asserts x{if(!x)throw Error("unsupported map program")}
const numeric=(v:Value)=>{need(typeof v==="number"&&Number.isSafeInteger(v));return v}
const key=(v:Value)=>{need(typeof v==="string");return v}
const list=(v:Value)=>{need(Array.isArray(v));return v}
const row=(v:Value)=>{
  if(v===undefined||v===null)throw new InvalidAccess()
  need(typeof v==="object"&&!Array.isArray(v)&&!(v instanceof Map));return v
}
const map=(v:Value)=>{need(v instanceof Map);return v}
const precedence=["||","&&","=== !==","< > <= >=","+ -"].map(t=>t.split(" "))
function op(k:string,a:Value,b:Value):Value{
  if(k==="===")return a===b
  if(k==="!==")return a!==b
  if(k==="+"||k==="-")return numeric(numeric(a)+(k==="+"?1:-1)*numeric(b))
  need(typeof a==="string"&&typeof b==="string"||typeof a==="number"&&typeof b==="number")
  switch(k){
    case "<":return a<b
    case ">":return a>b
    case "<=":return a<=b
    case ">=":return a>=b
  }
  throw Error("unsupported comparison")
}
export function checkMapCases(source:string,name:string,params:string[],cases:Case[]){
  try{
    need(source.length<=12000&&cases.length>0&&cases.length<=160&&params.length<=6)
    need(!/<!--|-->/u.test(source)&&!/^(?:Object|Array|Map|module|exports|undefined|arguments|eval|this|__proto__)$/u.test(name))
    const token=/\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|[a-zA-Z_$][\w$]*|"[\w -]*"|'[\w -]*'|(?:0|[1-9]\d*)|===|!==|=>|&&|\|\||\.\.\.|<=|>=|\+=|-=|[{}()[\],;:.?!+<>=-]/uy
    const tokens:string[]=[],nl=new Set<number>()
    for(let i=0;i<source.length;){
      const s=token.exec(source)?.[0]
      need(s&&tokens.length<2000);i+=s.length
      need(!((s==="-"||s==="+")&&source[i]===s))
      if(/^\s|^\/[/*]/u.test(s)){
        if(/[\r\n\u2028\u2029]/u.test(s))nl.add(tokens.length)
      }else tokens.push(s)
    }
    let pos=0,depth=0,steps=0,space=0,loop=0,comparing=false,sorts=0,limit=0
    const tick=(n=1)=>need((steps-=n)>=0)
    const reserve=(n=1)=>need(n<=256&&(space-=n+1)>=0)
    const peek=()=>tokens[pos]??""
    const take=(s:string)=>peek()===s?(pos++,true):false
    const expect=(s:string)=>need(take(s))
    const end=()=>{if(!take(";"))need(!peek()||peek()==="}")}
    const id=()=>{const s=peek();need(/^[a-zA-Z_$][\w$]*$/u.test(s));pos++;return s}
    let names=new Set<string>()
    const mutable=new Set<string>()
    const bind=(s:string,variable=false)=>{
      need(!/^(?:Object|Array|Map|module|exports|undefined|arguments|eval|this|__proto__)$/u.test(s))
      need(!names.has(s)&&s!==name)
      names.add(s)
      mutable.delete(s)
      if(variable)mutable.add(s)
    }
    const vars=new Map<string,Value>()
    const inputs=new WeakSet<object>()
    function input(x:unknown,d=0):Value{
      need(d<8)
      if(x===null||typeof x==="string"||typeof x==="number"||typeof x==="boolean")return x
      need(typeof x==="object")
      const v:Value=Array.isArray(x)?x.map(y=>input(y,d+1)):Object.fromEntries(Object.entries(x).map(([k,y])=>[k,input(y,d+1)]))
      inputs.add(v);return v
    }
    const exprList=()=>{
      const values:Eval[]=[]
      if(peek()!==")")do{values.push(expr())}while(take(",")&&peek()!==")")
      expect(")");return values
    }
    function sort(base:Eval):Eval{
      need(!comparing&&loop===0&&++sorts===1)
      const outer=names;names=new Set(outer)
      expect("(");const a=id();bind(a);expect(",");const b=id();bind(b)
      expect(")");expect("=>");comparing=true
      const body=peek()==="{"?statement():undefined
      const value=body?undefined:expr()
      comparing=false;names=outer;expect(")")
      return ()=>{
        const items=list(base());need(!inputs.has(items)&&items.length<=limit)
        return items.sort((x,y)=>{
          tick();vars.set(a,x);vars.set(b,y)
          if(value)return numeric(value())
          const out=body!()
          need(out&&typeof out==="object")
          return numeric(out.result)
        })
      }
    }
    function member(base:Eval):Eval{
      if(take("[")){
        const prop=expr();expect("]")
        return ()=>{const v=row(base()),k=key(prop());need(Object.hasOwn(v,k));return v[k]}
      }
      expect(".");const prop=id()
      if(prop==="values"){
        const prefix=tokens.slice(Math.max(0,pos-7),pos-3).join("")
        need(!loop&&((prefix.endsWith("[...")&&tokens[pos+2]==="]")||
          (prefix==="Array.from("&&tokens[pos+2]===")")))
      }
      if(!take("("))return ()=>{
        const v=base()
        if(Array.isArray(v)&&prop==="length")return v.length
        const r=row(v);need(Object.hasOwn(r,prop));return r[prop]
      }
      if(prop==="sort")return sort(base)
      const args=exprList()
      need(!comparing&&["push","set","has","get","delete","values"].includes(prop))
      need(args.length===(prop==="set"?2:prop==="values"?0:1))
      return ()=>{
        tick()
        const v=base(),k=args[0]?.()
        if(prop==="push"){const t=list(v);need(!inputs.has(t)&&t.length<256);reserve();return t.push(k)}
        const m=map(v)
        if(prop==="values"){reserve(m.size);return Array.from(m.values())}
        const s=key(k)
        if(prop==="has")return m.has(s)
        if(prop==="get")return m.get(s)
        if(prop==="delete")return m.delete(s)
        need(m.size<256);reserve();return m.set(s,args[1]())
      }
    }
    function atom():Eval{
      const k=peek()
      if(take("!")){const v=expr(6);return ()=>!v()}
      if(take("-")){const v=expr(6);return ()=>-numeric(v())}
      if(take("(")){const v=expr();expect(")");return v}
      if(take("true")||take("false"))return ()=>k==="true"
      if(take("undefined"))return ()=>undefined
      if(take("null"))return ()=>null
      if(/^['"]/u.test(k)){pos++;return ()=>k.slice(1,-1)}
      if(/^\d/u.test(k)){pos++;const n=numeric(+k);return ()=>n}
      if(take("[")){
        if(take("...")){
          need(!loop&&!comparing)
          const items=expr();expect("]")
          return ()=>{const a=list(items());reserve(a.length);return [...a]}
        }
        const items:Eval[]=[]
        if(peek()!=="]")do{items.push(expr())}while(take(",")&&peek()!=="]")
        expect("]");return ()=>{reserve(items.length);return items.map(f=>f())}
      }
      if(take("{")){
        const entries:[string,Eval][]=[]
        if(peek()!=="}")do{
          const field=id();need(field!=="__proto__"&&!entries.some(([x])=>x===field))
          if(take(":"))entries.push([field,expr()])
          else{need(names.has(field));entries.push([field,()=>vars.get(field)])}
        }while(take(",")&&peek()!=="}")
        expect("}");return ()=>{reserve(entries.length);return Object.fromEntries(entries.map(([n,f])=>[n,f()]))}
      }
      if(take("new")){
        need(!loop&&!comparing)
        expect("Map");expect("(")
        const arg=peek()===")"?undefined:expr();expect(")")
        return ()=>{
          if(!arg){reserve();return new Map()}
          const a=list(arg());reserve(a.length)
          return new Map(a.map(v=>{const pair=list(v);need(pair.length===2);return [key(pair[0]),pair[1]]}))
        }
      }
      if(take("Object")){
        need(!loop&&!comparing)
        expect(".");const method=id();expect("(");const get=expr();expect(")")
        need(["keys","entries","fromEntries","getOwnPropertyNames"].includes(method))
        return ()=>{
          const value=get()
          if(method==="fromEntries"){const m=map(value);reserve(m.size);return Object.fromEntries(m)}
          const r=row(value);reserve(Object.keys(r).length)
          return method==="entries"?Object.entries(r):Object.keys(r)
        }
      }
      if(take("Array")){
        need(!loop&&!comparing)
        expect(".");expect("from");expect("(");const values=expr();expect(")")
        return ()=>{const a=list(values());reserve(a.length);return [...a]}
      }
      const variable=id();need(names.has(variable));return ()=>vars.get(variable)
    }
    function expr(p=0):Eval{
      need(++depth<48)
      let f:Eval
      if(p>=precedence.length){
        f=atom()
        while(peek()==="."||peek()==="[")f=member(f)
      }else{
        f=expr(p+1)
        while(precedence[p].includes(peek())){
          const a=f,k=tokens[pos++],b=expr(p+1)
          f=k==="&&"?()=>a()&&b():k==="||"?()=>a()||b():()=>op(k,a(),b())
        }
      }
      if(!p&&take("?")){
        const cond=f,yes=expr();expect(":");const no=expr()
        f=()=>cond()?yes():no()
      }
      depth--;const run=f;return ()=>{tick();return run()}
    }
    function declaration(variable:boolean,iter=false){
      const fields:string[]=[]
      const object=take("{")
      if(object){do{fields.push(id())}while(take(",")&&peek()!=="}");expect("}")}
      else fields.push(id())
      const initialized=iter?take("of"):take("=")
      need(initialized||variable&&!object)
      const value=initialized?expr():()=>undefined
      for(const field of fields)bind(field,variable)
      return {value,assign:(v:Value)=>{
        for(const field of fields){
          if(object)need(Object.hasOwn(row(v),field))
          vars.set(field,object?row(v)[field]:v)
        }
      }}
    }
    function statement():Step{
      need(++depth<48)
      const f=stmt();depth--
      return ()=>{tick();return f()}
    }
    function stmt():Step{
      if(take("{")){
        const outer=names,body:Step[]=[];names=new Set(names)
        while(!take("}"))body.push(statement())
        names=outer
        return ()=>{for(const f of body){const out=f();if(out)return out}}
      }
      if(take("if")){
        expect("(");const cond=expr();expect(")")
        const yes=statement(),no=take("else")?statement():undefined
        return ()=>cond()?yes():no?.()
      }
      if(take("for")){
        need(!comparing&&!loop)
        const outer=names;names=new Set(names)
        expect("(");expect("const")
        const {value,assign}=declaration(false,true);expect(")")
        loop++;const run=statement();loop--;names=outer
        return ()=>{
          const values=list(value())
          for(const v of values){
            tick();assign(v);const out=run()
            if(out==="break")break
            if(out&&out!=="continue")return out
          }
        }
      }
      if(take("continue")){need(loop>0);end();return ()=>"continue"}
      if(take("break")){need(loop>0);end();return ()=>"break"}
      if(take("return")){
        need(!nl.has(pos));const get=expr();end()
        return ()=>({result:get()})
      }
      const constant=take("const")
      if(constant||take("let")){
        const decls=[declaration(!constant)]
        while(take(","))decls.push(declaration(!constant))
        end();return ()=>{for(const d of decls)d.assign(d.value())}
      }
      if(names.has(peek())&&mutable.has(peek())&&["=","+=","-="].includes(tokens[pos+1])){
        need(!comparing)
        const target=id(),assign=tokens[pos++],value=expr();end()
        return ()=>{vars.set(target,assign==="="?value():op(assign[0],vars.get(target),value()))}
      }
      const run=expr();end();return ()=>{run()}
    }
    if(take("'use strict'")||take('"use strict"'))expect(";")
    expect("function");expect(name);expect("(")
    for(const [i,param]of params.entries()){if(i)expect(",");expect(param);bind(param)}
    expect(")");need(peek()==="{")
    const run=statement();take(";")
    expect("module");expect(".");expect("exports");expect("=");expect("{");expect(name);take(",");expect("}");take(";")
    need(pos===tokens.length&&sorts===1)
    for(const c of cases){
      steps=40000;space=8192;limit=c.sortLimit;vars.clear();need(c.args.length===params.length)
      params.forEach((s,i)=>vars.set(s,input(c.args[i])))
      const out=run()
      need(out&&typeof out==="object")
      if(!isDeepStrictEqual(out.result,c.expected))return false
    }
    return true
  }catch(error){if(error instanceof InvalidAccess)return false}
}

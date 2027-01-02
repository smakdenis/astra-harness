// Deliberately small numeric language. Parse the entire source before checking
// any examples. No generated JS, imports, callbacks or property names reach the
// host. Unsupported programs and exhausted budgets require a separate reviewer.
type Value=number|boolean|null|Value[]
type Expr={():Value;loc?:()=>{read:Expr;write:(v:Value)=>void}}
type Statement=()=>"break"|"continue"|{value:Value}|undefined
type Example={args:unknown[];expected:unknown}
const changed=Symbol()
function reject():never{throw Error("unsupported numeric case")}
function requireCase(ok:unknown):asserts ok{if(!ok)reject()}
const number=(v:Value)=>typeof v==="number"?v:reject()
const array=(v:Value)=>Array.isArray(v)?v:reject()
const levels=[[],["=","+=","-=","*=","/=","%="],["?"],["||"],["&&"],["===","!=="],["<","<=",">",">="],["+","-"],["*","/","%"]]
function binary(op:string,left:Value,right:Value):Value{
  if(op==="===")return left===right
  if(op==="!==")return left!==right
  const a=number(left),b=number(right)
  switch(op){
    case "+":return a+b
    case "-":return a-b
    case "*":return a*b
    case "/":return a/b
    case "%":return a%b
    case "<":return a<b
    case ">":return a>b
    case "<=":return a<=b
    case ">=":return a>=b
    default:return reject()
  }
}

export function checkCases(source:string,name:string,params:string[],cases:Example[]):boolean|undefined{
  try{
    requireCase(source.length<=10000&&cases.length>0&&cases.length<=8&&params.length<=12)
    // Classic scripts can parse these sequences as line comments (Annex B).
    requireCase(!source.includes("<!--")&&!source.includes("-->"))
    const token=/\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|[a-zA-Z_$][\w$]*|(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|===|!==|=>|\+\+|--|&&|\|\||[-+*/%<>]=|[{}()[\],;:.?!+*/%<>=-]/uy
    const tokens:string[]=[],newline=new Set<number>()
    for(let n=0;n<source.length;){
      const s=token.exec(source)?.[0]
      requireCase(s&&tokens.length<2000)
      n+=s.length
      if(/^\s|^\/[/*]/u.test(s)){
        if(/[\r\n\u2028\u2029]/u.test(s))newline.add(tokens.length)
      }else tokens.push(s)
    }
    let pos=0,depth=0,steps=80000,cells=12000
    const peek=()=>tokens[pos]??""
    const take=(s:string)=>peek()===s?(pos++,true):false
    const need=(s:string)=>requireCase(take(s))
    const tick=(n=1)=>requireCase((steps-=n)>=0)
    function reserve(n:number){
      requireCase(Number.isSafeInteger(n)&&n>=0&&n<=2048&&(cells-=n+1)>=0)
    }
    function id(){
      const s=peek()
      requireCase(/^[A-Za-z_$][\w$]{0,80}$/u.test(s)&&
        !/^(?:Math|Array|Int32Array|Float64Array|Uint32Array|Infinity|NaN|arguments|eval|this|null|true|false|constructor|prototype|__proto__)$/u.test(s))
      pos++
      return s
    }
    const input=new WeakSet<Value[]>(),signed=new WeakSet<Value[]>(),unsigned=new WeakSet<Value[]>(),typed=new WeakSet<Value[]>()
    function mutable(a:Value[]){
      if(input.has(a))throw changed
    }
    function copy(x:unknown,d=0):Value{
      requireCase(d<12)
      if(Array.isArray(x)){
        reserve(x.length)
        const a:Value[]=[]
        for(const v of x)a.push(copy(v,d+1))
        input.add(a)
        return a
      }
      requireCase(x===null||typeof x==="boolean"||typeof x==="number"&&Number.isFinite(x))
      return x
    }
    function equal(a:Value,b:Value,d=0):boolean{
      tick()
      requireCase(d<12)
      if(!Array.isArray(a))return a===b
      requireCase(!typed.has(a))
      if(!Array.isArray(b)||a.length!==b.length)return false
      for(let j=0;j<a.length;j++)if(!equal(at(a,j),b[j],d+1))return false
      return true
    }
    function at(a:Value[],i:number){
      requireCase(Number.isInteger(i)&&i>=0&&i<a.length&&Object.hasOwn(a,i))
      return a[i]
    }
    function ref(get:NonNullable<Expr["loc"]>):Expr{
      const read:Expr=()=>get().read()
      read.loc=get
      return read
    }
    let scope=new Map<string,number>(),slots:Value[]=[]
    const fixed=new Set<number>()
    let next=0,initializing=Infinity
    function bind(s:string,constant:boolean){
      requireCase(!scope.has(s)&&next<160)
      const i=next++
      if(constant)fixed.add(i)
      scope.set(s,i)
      return i
    }
    function variable(s:string){
      const i=scope.get(s)
      requireCase(i!==undefined&&i<initializing)
      return ref(()=>({read:()=>at(slots,i),write:v=>{requireCase(!fixed.has(i));slots[i]=v}}))
    }
    function stored(a:Value[],v:Value){
      return signed.has(a)?number(v)|0:unsigned.has(a)?number(v)>>>0:typed.has(a)?number(v):v
    }
    function index(base:Expr,key:Expr){
      return ref(()=>{
        const a=array(base()),k=number(key())
        requireCase(Number.isInteger(k)&&k>=0&&k<=a.length)
        return {read:()=>at(a,k),write:v=>{
          mutable(a)
          if(k===a.length){requireCase(!typed.has(a)&&k<2048);reserve(1)}
          a[k]=stored(a,v)
        }}
      })
    }
    function list(end:string){
      const entries:Expr[]=[]
      if(!take(end)){do{entries.push(expression())}while(take(","));need(end)}
      return entries
    }
    function member(base:Expr):Expr{
      if(take("length"))return ()=>array(base()).length
      if(take("fill")){
        need("(");const value=expression();need(")")
        return ()=>{
          const a=array(base()),v=number(value())
          mutable(a);tick(a.length)
          return a.fill(stored(a,v))
        }
      }
      if(take("push")){
        need("(")
        const args=list(")")
        return ()=>{
          const a=array(base()),values=args.map(f=>f())
          mutable(a);requireCase(!typed.has(a)&&a.length+values.length<=2048)
          reserve(values.length)
          return a.push(...values)
        }
      }
      // Only a syntactically exact numeric comparator. It cannot run any
      // source-provided callback or modify an element during sorting.
      need("sort");need("(");need("(")
      const x=id();need(",");const y=id()
      requireCase(x!==y)
      need(")");need("=>");need(x)
      const key=take("[")?peek():undefined
      if(key!==undefined){requireCase(/^(?:0|[1-9]\d?)$/u.test(key));need(key);need("]")}
      need("-");need(y)
      if(key!==undefined){need("[");need(key);need("]")}
      need(")")
      const read=(v:Value)=>number(key===undefined?v:at(array(v),+key))
      return ()=>{
        const a=array(base());mutable(a);tick(a.length)
        for(let i=0;i<a.length;i++)requireCase(Number.isFinite(read(at(a,i))))
        a.sort((l,r)=>{tick();return read(l)-read(r)})
        return a
      }
    }
    function primary():Expr{
      const s=peek()
      if(/^\d/u.test(s)){pos++;requireCase(Number.isFinite(+s));return ()=>+s}
      if(take("true")||take("false"))return ()=>s==="true"
      if(take("null"))return ()=>null
      if(take("Infinity"))return ()=>Infinity
      if(take("(")){const e=expression();need(")");return e}
      if(take("[")){const args=list("]");return ()=>{reserve(args.length);return args.map(f=>f())}}
      const allocate=take("new")
      const type=peek()
      if(["Array","Int32Array","Uint32Array","Float64Array"].includes(type)){
        pos++
        if(!allocate){need(".");need("from")}
        need("(");const n=expression()
        let negate=false
        if(!allocate&&take(",")){
          const paren=take("("),param=id()
          if(paren)need(")")
          need("=>");negate=take("-");need(param)
        }
        need(")")
        return ()=>{
          const v=n(),src=allocate?undefined:array(v)
          const size=src?src.length:number(v)
          reserve(size)
          const a=new Array<Value>(size)
          if(type!=="Array"){
            typed.add(a);a.fill(0)
            if(type==="Int32Array")signed.add(a)
            if(type==="Uint32Array")unsigned.add(a)
          }
          if(src)for(let i=0;i<size;i++){
            const item=at(src,i)
            a[i]=stored(a,negate?-number(item):item)
          }
          return a
        }
      }
      requireCase(!allocate)
      if(take("Math")){
        need(".")
        const fn=take("max")?Math.max:take("min")?Math.min:reject()
        need("(");const args=list(")")
        return ()=>fn(...args.map(f=>number(f())))
      }
      return variable(id())
    }
    function update(target:Expr,op:string,post:boolean):Expr{
      const address=target.loc
      requireCase(address)
      return ()=>{
        const cell=address(),old=number(cell.read()),value=old+(op==="++"?1:-1)
        cell.write(value)
        return post?old:value
      }
    }
    function combine(left:Expr,op:string,right:Expr):Expr{
      if(op==="||")return ()=>left()||right()
      if(op==="&&")return ()=>left()&&right()
      if(levels[1].includes(op)){
        const address=left.loc
        requireCase(address)
        return ()=>{
          const cell=address(),value=op==="="?right():binary(op[0],cell.read(),right())
          cell.write(value)
          return value
        }
      }
      return ()=>binary(op,left(),right())
    }
    function expression(min=1):Expr{
      requireCase(++depth<48)
      let e:Expr
      const op=peek()
      if(take("!")||take("-")||take("+")||take("++")||take("--")){
        const f=expression(9)
        e=op==="!"?()=>!f():op==="-"?()=>-number(f()):op==="+"?()=>number(f()):update(f,op,false)
      }else{
        e=primary()
        for(let n=0;peek()==="["||peek()===".";n++){
          requireCase(n<12)
          if(take("[")){e=index(e,expression());need("]")}
          else{need(".");e=member(e)}
        }
        if(!newline.has(pos)&&(peek()==="++"||peek()==="--"))e=update(e,tokens[pos++],true)
      }
      for(let n=0;;n++){
        const s=peek(),level=levels.findIndex(group=>group.includes(s))
        if(level<min)break
        requireCase(n<64);pos++
        if(s==="?"){
          const test=e,yes=expression()
          need(":");const no=expression()
          e=()=>test()?yes():no()
        }else e=combine(e,s,expression(level===1?level:level+1))
      }
      depth--
      const result=e
      const bounded:Expr=()=>{tick();return result()}
      bounded.loc=result.loc
      return bounded
    }
    function pattern(constant:boolean){
      if(!take("[")){
        const slot=bind(id(),constant)
        return (v:Value)=>{slots[slot]=v}
      }
      const ids:number[]=[]
      do{ids.push(peek()===","?-1:bind(id(),constant))}while(take(","))
      need("]")
      return (v:Value)=>{
        const a=array(v)
        for(let i=0;i<ids.length;i++)if(ids[i]>=0)slots[ids[i]]=at(a,i)
      }
    }
    function declaration(constant:boolean,loop=false){
      const actions:(()=>void)[]=[]
      do{
        // A binding cannot observe a stale slot from a previous loop iteration.
        initializing=next
        const assign=pattern(constant)
        const iterable=loop&&!actions.length&&take("of")
        if(!iterable)need("=")
        const value=expression()
        initializing=Infinity
        if(iterable)return {over:value,assign}
        actions.push(()=>assign(value()))
      }while(take(","))
      return {init:()=>{for(const run of actions)run()}}
    }
    function condition(){
      need("(");const e=expression();need(")")
      return e
    }
    function loop(kind:string):Statement{
      const outer=scope
      scope=new Map(scope)
      let init:(()=>void)|undefined,step:Expr|undefined,test:Expr|undefined
      if(kind==="for"){
        need("(")
        const constant=take("const")
        if(constant||take("let")){
          const d=declaration(constant,true)
          if(d.over){
            const {over,assign}=d
            need(")")
            const body=statement()
            scope=outer
            return ()=>{
              const values=array(over())
              for(let i=0;i<values.length;i++){
                tick();assign(at(values,i))
                const r=body()
                if(r==="break")break
                if(r&&r!=="continue")return r
              }
            }
          }
          init=d.init
        }
        need(";")
        if(peek()!==";")test=expression()
        need(";")
        if(peek()!==")")step=expression()
        need(")")
      }else if(kind==="while")test=condition()
      const body=statement()
      if(kind==="do"){need("while");test=condition();take(";")}
      scope=outer
      return ()=>{
        init?.()
        let first=kind==="do"
        while(first||!test||test()){
          tick();first=false
          const r=body()
          if(r==="break")break
          if(r&&r!=="continue")return r
          step?.()
        }
      }
    }
    function end(){if(peek()!=="}")need(";")}
    function statement():Statement{
      requireCase(++depth<48)
      const run=parseStatement()
      depth--
      return ()=>{tick();return run()}
    }
    function parseStatement():Statement{
      if(take("{")){
        const outer=scope,body:Statement[]=[]
        scope=new Map(scope)
        while(!take("}"))body.push(statement())
        scope=outer
        return ()=>{for(const run of body){const flow=run();if(flow)return flow}}
      }
      if(take("if")){
        const test=condition(),yes=statement(),no=take("else")?statement():undefined
        return ()=>test()?yes():no?.()
      }
      const s=peek()
      if(take("for")||take("while")||take("do"))return loop(s)
      if(take("return")){
        requireCase(!newline.has(pos))
        const get=expression();end()
        return ()=>({value:get()})
      }
      if(take("break")||take("continue")){end();return ()=>s==="break"?"break":"continue"}
      if(take("let")||take("const")){
        const init=declaration(s==="const").init!
        end()
        return ()=>{init();return undefined}
      }
      const action=expression()
      end()
      return ()=>{action();return undefined}
    }
    need("function");requireCase(id()===name);need("(")
    for(const p of params){
      if(next)need(",")
      requireCase(id()===p)
      bind(p,false)
    }
    need(")");requireCase(peek()==="{")
    const run=statement()
    take(";")
    requireCase(pos===tokens.length)
    for(const c of cases){
      requireCase(Array.isArray(c.args)&&c.args.length===params.length)
      slots=c.args.map(v=>copy(v))
      const expected=copy(c.expected)
      const out=run()
      requireCase(out&&typeof out==="object")
      if(!equal(out.value,expected))return false
    }
    return true
  }catch(e){return e===changed?false:undefined}
}

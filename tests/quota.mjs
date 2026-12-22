import assert from "node:assert/strict"
import fs from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import * as p from "../package/project/.opencode/plugins/team-quota/policy.ts"

const now=Date.now(), reset=new Date(now+7200000).toISOString()
const fixture=(remaining, used)=>({balance:"999.00",token_pass:{remaining,resets_at:new Date(now+86400000).toISOString(),window:{limit:"4.00",used,started_at:new Date(now-10800000).toISOString(),resets_at:reset}}})
const healthy=p.parseVercel(fixture("12.34","1.25"),now)
const chat={id:"openai",status:"unknown"}
const spare={id:"xiaomi-token-plan-sgp",status:"reported",percent:80}
const pick=(pass,open=chat,usage=p.emptyTaskUsage(),starts={})=>
  p.poolRoute([open,pass,spare],usage,starts,now).audit
assert.equal(pick(healthy),"team-vercel-pro")
assert.equal(pick({...healthy,status:"stale"}),"team-analysis")
assert.equal(pick({...healthy,cooldownUntil:now+60000}),"team-analysis")
assert.equal(pick({...healthy,percent:20}),"team-analysis")
assert.equal(pick(healthy,{...chat,status:"reported",percent:99}),"team-analysis")
assert.equal(pick({...healthy,percent:40,windows:[{resetAt:now+900000}]}),"team-vercel-pro")
assert.equal(pick({...healthy,percent:40},{...chat,status:"reported",percent:18}),"team-vercel-pro")
assert.equal(pick({...healthy,percent:0},{...chat,status:"reported",percent:0}),"team-pro")
assert.equal(pick(healthy,chat,p.emptyTaskUsage(),{vercel:4}),"team-analysis")
assert.equal(pick(healthy,chat,{...p.emptyTaskUsage(),vercel:{uncached:31000,total:40000}}),"team-analysis")
assert.equal(healthy.total,20)
assert.equal(healthy.remaining,12.34)
assert.ok(Math.abs(healthy.monthlyPercent-61.7)<1e-8)
assert.equal(healthy.windows[0].percent,68.75)
assert.ok(Math.abs(healthy.percent-61.7)<1e-8)
const low=p.parseVercel(fixture("12.34","3.80"),now)
assert.ok(Math.abs(low.percent-5)<1e-8)
assert.ok(p.denyDelegation("team-vercel-dev",low,"Сделай код",0,p.emptyUsage()))
assert.ok(p.denyDelegation("team-bulk",low,"Сводка",0,p.emptyUsage()))
assert.equal(p.denyDelegation("team-bulk",low,"Вызови team-bulk.",0,p.emptyUsage()),undefined)
assert.ok(p.denyDelegation("team-bulk",p.parseVercel(fixture("12.34","4"),now),"Вызови team-bulk.",0,p.emptyUsage()))
assert.ok(p.denyDelegation("team-bulk",p.parseVercel(fixture("0","0"),now),"Вызови team-bulk.",0,p.emptyUsage()))
assert.ok(p.denyDelegation("team-vercel-flash",p.parseVercel({balance:"999",token_pass:null}),"Вызови team-vercel-flash.",0,p.emptyUsage()))
const noWindow=p.parseVercel({balance:"1000",token_pass:{remaining:"2.15",window:null}})
assert.equal(noWindow.remaining,2.15)
assert.equal(noWindow.percent,undefined)
assert.equal(p.denyDelegation("team-vercel-dev",noWindow,"Сделай",0,p.emptyUsage()),undefined)
assert.equal(p.parseVercel({balance:"100",token_pass:{remaining:null,window:null}}).status,"unknown")
assert.equal(p.parseVercel({balance:"100"}),undefined)
assert.ok(p.denyDelegation("team-vercel-pro",noWindow,"Сделай",0,p.emptyUsage()))
assert.ok(p.denyDelegation("team-vercel-flash",healthy,"Сделай",4,p.emptyUsage()))
assert.ok(p.denyDelegation("team-vercel-dev",healthy,"Сделай",0,{uncached:50000,total:60000}))
assert.match(p.report([healthy]),/\$12\.34/)
const mimo=p.parseMimo({quota:{total_credits:100,remaining_credits:10,used_credits:90}})
assert.ok(p.denyDelegation("team-extract",mimo,"Сделай",0,p.emptyUsage()))
assert.equal(p.denyDelegation("team-extract",mimo,"Вызови team-extract.",0,p.emptyUsage()),undefined)

const source=fs.readFileSync(new URL("../package/project/.opencode/plugins/team-quota/index.ts",import.meta.url),"utf8")
const raw=source.replace(/^import\s+\{[\s\S]*?\}\s+from\s+"[^"]+"\r?\n/gm,"").replace("export default Plugin.define(","const plugin = Plugin.define(")
const code=stripTypeScriptTypes("const {"+Object.keys(p).join(",")+"}=policy;\n"+raw)+"\nreturn plugin"
const calls=[], sessionHooks={},toolHooks={}
let handler,pass=fixture("12.34","1.25"),connection="fixture-vercel",userID="task1"
const fakeSecret="fixture-key-never-log"
const getJSON=async(url, options)=>{
  assert.equal(options.method,"GET")
  assert.equal(options.redirect,"error")
  assert.match(options.headers.authorization,/^Bearer /)
  calls.push(url)
  if(url==="https://ai-gateway.vercel.sh/v1/credits")return Response.json({...pass,sensitive:fakeSecret})
  if(url==="https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan")return Response.json({quota:{total_credits:100,remaining_credits:81,used_credits:19}})
  assert.fail("Unexpected quota endpoint")
}
const plugin=new Function("Plugin","Rpc","ToolError","policy","fetch",code)({define:v=>v},{define:v=>v},class extends Error{constructor(o){super(o.message)}},p,getJSON)
const store=new Map()
const fixtureRows=[]
const rootSteps=[]
let request='Сделай работу'
await plugin.setup({
  location:{directory:'fixture'},
  storage:{get:k=>store.get(k),set:(k,v)=>store.set(k,v),remove:k=>store.delete(k),scan:({prefix})=>({entries:[...store].filter(([k])=>k.startsWith(prefix)).map(([key,value])=>({key,value}))})},
  integration:{connection:{
    active: async id => id==="vercel"?(connection?{type:"credential",id:connection}:undefined):{type:"credential",id},
    resolve:async connection=>({type:"key",key:connection.id==="xiaomi-token-plan-sgp"?"tp-fixture":fakeSecret}),
  }},
  provider:{get:async()=>({data:{settings:{baseURL:"https://api.openai.com/v1"}}})},
  rpc:{register:async(_,h)=>handler=h.status},
  tool:{hook:async(k,cb)=>toolHooks[k]=cb},
  session:{
    hook:async(k,cb)=>sessionHooks[k]=cb,
    context:async({sessionID})=>sessionID==="root"?[{type:"user",id:userID,text:request},...rootSteps]:fixtureRows,
    get:async()=>undefined
  }
})
const status=await handler()
fixtureRows.push({type:'user'},{id:'step1',type:'assistant',agent:'team-lead',time:{completed:Date.now()},model:{providerID:'openai',id:'test'},tokens:{input:120,output:12,reasoning:6,cache:{read:400,write:3}}})
await sessionHooks['experimental.idle']({sessionID:'fixture'})
await sessionHooks['experimental.idle']({sessionID:'fixture'})
assert.ok((await handler()).report.includes('| Всего | 120 | 12 | 6 | 138 | 403 | 138 |'))
assert.doesNotMatch(JSON.stringify(status),/fixture-key-never-log/)
assert.equal(calls.length,2)
await handler()
assert.equal(calls.length,2,"successful snapshots cached")
const delegate=role=>toolHooks["execute.before"]({agent:"team-lead",tool:"subagent",sessionID:"root",input:{agent:role}})
await delegate("team-vercel-flash")
await delegate("team-vercel-dev")
await delegate("team-bulk")
await delegate("team-vercel-pro")
await assert.rejects(()=>delegate("team-vercel-flash"),/локальный бюджет Vercel/)
await delegate("team-dev") // Independent pool budget.
rootSteps.push({type:'assistant',model:{providerID:'openai'},tokens:{input:19998,output:1,reasoning:1}})
await assert.rejects(()=>delegate('team-analysis'),/бюджет OpenAI/)
await delegate('team-review')
await delegate('team-critical')
request='Команда: проведи проверку'
await delegate('team-analysis')
await assert.rejects(()=>delegate('team-vercel-flash'),/локальный бюджет Vercel/)
rootSteps.length=0
request='Сделай работу'
connection="fixture-vercel2";userID="task2";pass=fixture("12.34","4")
await assert.rejects(()=>delegate("team-bulk"),/лимит исчерпан/)
await delegate("team-extract")
connection=undefined;userID="task3"
await assert.rejects(()=>delegate("team-vercel-flash"),/нет активного/)
assert.equal(JSON.parse((await handler()).providers).find(s=>s.id==="vercel").status,"disconnected")
console.log("PASS: Vercel quota formats, monthly/window limit, reserve, independent pools, API errors/disconnection, redaction and snapshot cache")

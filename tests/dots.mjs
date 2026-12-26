import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source=fs.readFileSync(new URL('../package/ui/team-dots/init.template.js',import.meta.url),'utf8')
for(const root of ['C:\\Projects\\Team','/home/example/Team']){
  const other=root+'/Other'
  const sessions=[
    {id:'a',directory:root,agent:'team-lead',title:'Закупка',status:'idle'},
    {id:'b',directory:other,agent:'astra-auto',title:'Разработка',status:'idle'},
    {id:'c',directory:other,agent:'team-sol',parentId:'b',title:'Исполнитель',status:'busy'},
    {id:'d',directory:root,agent:'build',title:'Другой агент'},
    {id:'e',directory:other,agent:'astra-auto',title:'Архивный тест'},
    {id:'f',directory:root,agent:'astra-auto',title:'Автовыбор',status:'idle'},
    {id:'g',directory:root,agent:'astra-auto',title:'Вложенный',parentId:'a'}
  ]
  const signal={Connect(){},Fire(){}}
  const stores=new Map()
  const specs={}
  let directory=root, draft, query=''
  const services={
    Sessions:{List:()=>sessions,Routed:()=>sessions[0],Changed:signal,RoutedChanged:signal},
    Server:{Resource(url){const id=url.split('/').pop();return {status:'ready',json:{data:{id,time:id==='e'?{archived:1}:{}}}}}},
    Composer:{Directory:()=>directory},Tabs:{Open(){}},
    Layout:{OpenDraft(s){draft=s},OpenProject(){}},
    Dialog:{Open(){},Close(){},IsOpen:()=>false},
    Store:{Value(name,initial){stores.set(name,initial);return {Get:()=>stores.get(name),Set:value=>stores.set(name,value)}}}
  }
  const register=spec=>specs[spec.id]=spec
  const ctx={
    GetService:name=>services[name],CreateSignal:()=>signal,
    CreateEditor:()=>({Text:()=>query,SetText:value=>query=value,Changed:signal}),
    AddSlot:register,AddDialog:register,AddPanel:register,AddTitlebarItem:register,AddCommand(){}
  }
  const ui={frame:(props,children)=>({...props,children}),text:(text,props)=>({...props,text}),button:props=>props,field:props=>props}
  vm.runInNewContext(source.replace('"__AI_TEAM_PROJECT_DIR__"',JSON.stringify(root)),{
    module:{},require:name=>name==='@opencode/plugin'?{defineWindow:fn=>fn(ctx)}:ui
  })
  const flatten=node=>[node,...(node.children||[]).flatMap(flatten)]
  const render=()=>flatten(specs.inbox.render({Handler:handler=>handler},false))
  assert.ok(render().some(n=>n.label==='Team'))
  assert.ok(render().some(n=>n.label==='Other'))
  assert.ok(render().some(n=>n.text==='Закупка'))
  assert.ok(render().some(n=>n.text==='Разработка'))
  assert.ok(render().some(n=>n.text==='Автовыбор'))
  assert.ok(render().some(n=>n.text==='Astra Auto'))
  assert.ok(!render().some(n=>['Исполнитель','Другой агент','Архивный тест','Вложенный'].includes(n.text)))
  assert.ok(specs.chats.show().busy)
  assert.ok(render().some(n=>n.text==='В работе · sol'))
  render().find(n=>n.help==='Новый чат в Other').onPress()
  assert.equal(draft.directory,other)
  render().find(n=>n.label==='Other').onPress()
  assert.ok(!render().some(n=>n.text==='Разработка'))
  query='Разработка'
  assert.ok(render().some(n=>n.text==='Разработка'))
  query=''
  directory=other
  render().find(n=>n.text==='+  Новый чат').onPress()
  assert.equal(draft.directory,other)
}
console.log('PASS Dots projects, collapse, search, folder-specific draft and worker status')

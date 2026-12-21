import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source=fs.readFileSync(new URL('../package/ui/team-dots/init.template.js',import.meta.url),'utf8')
for(const root of ['C:\\Projects\\Team','/home/example/Team']){
  const other=root+'/Other'
  const sessions=[
    {id:'a',directory:root,agent:'team-lead',title:'Закупка',status:'idle'},
    {id:'b',directory:other,agent:'team-lead',title:'Разработка',status:'idle'},
    {id:'c',directory:other,agent:'team-sol',parentId:'b',title:'Исполнитель',status:'busy'},
    {id:'d',directory:root,agent:'build',title:'Другой агент'},
    {id:'e',directory:other,agent:'team-lead',title:'Архивный тест'}
  ]
  const signal={Connect(){},Fire(){}}
  const stores=new Map()
  const specs={}
  let directory=root, draft, tab, query=''
  const serverRoots=[
    ...sessions.map(s=>({id:s.id,title:s.title,agent:s.agent,parentID:s.parentId,location:{directory:s.directory},time:s.id==='e'?{archived:1}:{}})),
    {id:'f',title:'Старый диалог',agent:'build',location:{directory:other},time:{}},
    {id:'g',title:'Скрытый тестовый проект',agent:'team-lead',location:{directory:root+'/test'},time:{}}
  ]
  const services={
    Sessions:{List:()=>sessions,Routed:()=>sessions[0],Changed:signal,RoutedChanged:signal},
    Server:{Resource(url){
      if(url==='/api/project')return {status:'ready',json:[{canonical:root,name:'Работа'},{canonical:other,name:'Разработка проекта'}]}
      if(url.startsWith('/api/session?'))return {status:'ready',json:{data:serverRoots}}
      const id=url.split('/').pop();return {status:'ready',json:{data:{id,time:id==='e'?{archived:1}:{}}}}
    }},
    Composer:{Directory:()=>directory},Tabs:{Open(s){tab=s}},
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
  assert.ok(render().some(n=>n.label==='Работа'))
  assert.ok(render().some(n=>n.label==='Разработка проекта'))
  assert.ok(render().some(n=>n.text==='Закупка'))
  assert.ok(render().some(n=>n.text==='Разработка'))
  assert.ok(!render().some(n=>['Исполнитель','Архивный тест','Скрытый тестовый проект'].includes(n.text)))
  assert.ok(render().some(n=>n.text==='Другой агент'))
  assert.ok(render().some(n=>n.text==='Старый диалог'))
  render().find(n=>n.text==='Команда').onPress()
  assert.ok(!render().some(n=>n.text==='Другой агент'||n.text==='Старый диалог'))
  render().find(n=>n.text==='Все').onPress()
  render().find(n=>n.label==='Старый диалог').onPress()
  assert.equal(tab.sessionId,'f')
  assert.ok(specs.chats.show().busy)
  assert.ok(render().some(n=>n.text==='В работе · sol'))
  render().find(n=>n.help==='Новый чат в Разработка проекта').onPress()
  assert.equal(draft.directory,other)
  render().find(n=>n.label==='Разработка проекта').onPress()
  assert.ok(!render().some(n=>n.text==='Разработка'))
  query='Разработка'
  assert.ok(render().some(n=>n.text==='Разработка'))
  query=''
  directory=other
  render().find(n=>n.text==='+  Новый чат').onPress()
  assert.equal(draft.directory,other)
}
console.log('PASS Dots projects, collapse, search, folder-specific draft and worker status')

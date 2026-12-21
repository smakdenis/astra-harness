const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow((ctx) => {
  const sessions = ctx.GetService("Sessions")
  const tabs = ctx.GetService("Tabs")
  const layout = ctx.GetService("Layout")
  const dialog = ctx.GetService("Dialog")
  const server = ctx.GetService("Server")
  const pins = ctx.GetService("Store").Value("pins", [])
  const collapsed = ctx.GetService("Store").Value("collapsedProjects", [])
  const query = ctx.CreateEditor("")
  const signal = ctx.CreateSignal()
  const dir = "__AI_TEAM_PROJECT_DIR__"
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(dir)
  const slash = s => windows ? s.replace(/\\/g,"/") : s
  const norm = s => {
    const path = slash(s || "").replace(/\/+$/,"")
    return windows ? path.toLowerCase() : path
  }
  const current = () => ctx.GetService("Composer").Directory() || dir
  let projectRevision=0
  let sessionRevision=0
  let lastProjects=null
  let lastRoots=null
  function projectCatalog(){
    const result=server.Resource("/api/project",projectRevision,false,{server:"local"})
    const list=Array.isArray(result.json)?result.json:result.json?.data
    if(result.status==="ready"&&Array.isArray(list))lastProjects=list.filter(p=>!p.time?.archived)
    return lastProjects
  }
  function projectName(folder){
    const project=projectCatalog()?.find(p=>norm(p.canonical||p.worktree)===norm(folder))
    return project?.name || slash(folder).replace(/\/+$/,"").split("/").pop() || folder
  }
  const isLead = s => !s.parentId && (!s.agent || s.agent === "team-lead")
  const busy = s => s.busy || s.status === "busy"
  const attention = s => s.status === "waiting-permission" || s.status === "waiting-question"
  const colors = ["#7256D9","#128A80","#CD6942","#4079D3","#A94A8E"]
  const archiveStates = new Map()
  let filter = 0
  function isVisible(s){
    // The host's Sessions.List also holds recently viewed archived sessions.
    // Consult the authoritative server record before showing a root conversation.
    const result=server.Resource("/api/session/"+encodeURIComponent(s.id),s.version??0,false,{server:"local"})
    if(result.status==="ready" && result.json?.data?.id===s.id){
      archiveStates.set(s.id,!result.json.data.time?.archived)
    }
    return archiveStates.get(s.id)===true
  }
  function chats(){
    const all=sessions.List({server:"local"})
    const live=new Map(all.map(s=>[s.id,s]))
    const projects=projectCatalog()
    // Load the full user-facing history from the server. Sessions.List is
    // only the sessions Desktop currently knows and can include archives.
    const records=[]
    let url="/api/session?parentID=null&archived=false&limit=1000"
    let complete=true
    for(let page=0;page<20;page++){
      const response=server.Resource(url,sessionRevision,false,{server:"local"})
      const items=response.json?.data
      if(response.status!=="ready"||!Array.isArray(items)){complete=false;break}
      records.push(...items)
      const next=response.json.cursor?.next
      if(items.length<1000||!next)break
      url="/api/session?cursor="+encodeURIComponent(next)
    }
    if(complete)lastRoots=records
    let roots
    if(lastRoots&&projects){
      const visibleIDs=new Set(projects.map(p=>p.id).filter(Boolean))
      const visibleFolders=new Set(projects.map(p=>norm(p.canonical||p.worktree)))
      roots=lastRoots.filter(s=>!s.parentID&&!s.time?.archived&&
        (visibleIDs.has(s.projectID)||visibleFolders.has(norm(s.location?.directory)))).map(s=>({
        ...live.get(s.id), id:s.id, title:s.title, directory:s.location?.directory,
        agent:s.agent??live.get(s.id)?.agent, created:s.time?.created, updated:s.time?.updated
      }))
    }else{
      roots=all.filter(s=>!s.parentId&&isVisible(s))
    }
    return roots.map(s=>{
      const kids=all.filter(c=>c.parentId===s.id && (busy(c)||attention(c)))
      const waiting=kids.find(attention)
      const roles=kids.map(c=>(c.agent||"").replace(/^team-/,"")).filter(Boolean)
      return Object.assign({},s,{busy:!!(busy(s)||kids.length),status:!attention(s)&&waiting?waiting.status:s.status,
        workers:roles.filter((x,i)=>roles.indexOf(x)===i).join(", ")})
    })
  }
  function status(s){
    if (s.status === "waiting-permission") return ["Нужно разрешение","status-warning"]
    if (s.status === "waiting-question") return ["Нужен ответ","status-warning"]
    if (s.status === "error") return ["Ошибка","status-danger"]
    if (busy(s)) return [s.workers?"В работе · "+s.workers:"В работе","status-success"]
    return ["","text-weak"]
  }
  function close(){
    if (dialog.IsOpen("inbox")) dialog.Close()
  }
  function visit(s){
    close()
    tabs.Open({server:"local",sessionId:s.id,focus:true})
  }
  function create(prompt,folder=current()){
    close()
    layout.OpenDraft({serverKey:"local",directory:folder,prompt:prompt || ""})
  }
  function open(){
    filter=0
    projectRevision++
    sessionRevision++
    query.SetText("")
    dialog.Open("inbox")
  }
  function toggleProject(folder){
    const key=norm(folder)
    const values=collapsed.Get()
    collapsed.Set(values.includes(key)?values.filter(value=>value!==key):values.concat(key))
    signal.Fire()
  }
  function toggle(id) {
    const ids=pins.Get()
    pins.Set(ids.includes(id) ? ids.filter(x=>x!==id) : [id].concat(ids))
    signal.Fire()
  }
  const dot=(color,size)=>ui.frame({w:size,h:size,radius:size,fill:color})
  const label=(text)=>ui.text(text,{size:12,color:"text-weak",truncate:true})
  const row=(props,kids)=>ui.frame(Object.assign({direction:"row",align:"center",gap:8},props),kids)
  function badge() {
    return ui.frame({w:36,h:36,fill:"#6454D7",radius:12,center:true},[
      row({gap:3},[dot("#C1B8FF",5),dot("#FFFFFF",7),dot("#C1B8FF",5)])
    ])
  }
  function render(view, panel){
    const all=chats()
    const ids=pins.Get()
    const routed=sessions.Routed()
    const q=query.Text().trim().toLowerCase()
    const shown=all.filter(s=>(filter===0 || (filter===1 ? isLead(s) : filter===2 ? ids.includes(s.id) : busy(s)||attention(s))) &&
      (s.title || "").toLowerCase().includes(q))
    shown.sort((a,b)=> Number(ids.includes(b.id))-Number(ids.includes(a.id)) || (b.updated||b.created||0)-(a.updated||a.created||0))
    const button=(text,handler,variant)=>ui.button({text,variant:variant||"ghost",size:"small",onPress:view.Handler(handler)})
    const chatRow=s=>{
      const pinned=ids.includes(s.id)
      const active=!!routed && s.id===routed.id
      const st=status(s)
      const children=[ui.text(s.title||"Без названия",{color:"text-strong",size:14,truncate:true,noWrap:true,weight:active?"semibold":"medium"})]
      let sub=st[0] || (active ? "Открыт" : isLead(s)?"Team-lead":(s.agent||"Чат"))
      if(s.messages) sub+="   ·   "+s.messages+" сообщ."
      children.push(ui.text(sub,{size:12,color:st[1],truncate:true}))
      const color=colors[(s.id.charCodeAt(s.id.length-1)||0)%colors.length]
      return row({key:s.id,h:55,px:8,radius:10,fill:active?"surface-selected":undefined,hover:"surface-hover"},[
        row({grow:1,minW:0,h:53,gap:12,cursor:"pointer",role:"button",label:s.title,help:s.title,onPress:view.Handler(()=>visit(s))},[
          dot(color,9),ui.frame({direction:"col",grow:1,minW:0,gap:3},children)
        ]),
        ui.button({text:pinned?"★":"☆",size:"small",variant:"ghost",help:pinned?"Открепить":"Закрепить",onPress:view.Handler(()=>toggle(s.id))})
      ])
    }
    // Display working directories separately, including the current empty draft.
    // A project heading and its add button always refer to the same folder.
    const projects=new Map()
    const folder=current()
    if(filter===0 && !q)projects.set(norm(folder),{folder,chats:[]})
    for(const s of shown){
      if(!s.directory)continue
      const key=norm(s.directory)
      if(!projects.has(key))projects.set(key,{folder:s.directory,chats:[]})
      projects.get(key).chats.push(s)
    }
    const nodes=[]
    for(const project of projects.values()){
      const key=norm(project.folder)
      const expanded=!!q || filter!==0 || !collapsed.Get().includes(key)
      nodes.push(row({h:32,px:4,gap:4},[
        row({grow:1,minW:0,h:30,cursor:"pointer",role:"button",label:projectName(project.folder),help:project.folder,onPress:view.Handler(()=>toggleProject(project.folder))},[
          ui.text(expanded?"▾":"▸",{size:12,color:"text-weak"}),
          ui.text(projectName(project.folder),{size:13,weight:"semibold",truncate:true,grow:1,color:"text-strong"})
        ]),
        ui.button({text:"+",size:"small",variant:"ghost",help:"Новый чат в "+projectName(project.folder),onPress:view.Handler(()=>create("",project.folder))})
      ]))
      if(expanded){
        if(!project.chats.length)nodes.push(ui.text("Пока нет чатов",{size:12,color:"text-weak",px:20}))
        else nodes.push(...project.chats.map(chatRow))
      }
    }
    if (!nodes.length) nodes.push(ui.text(q?"Совпадений нет":filter===2?"Нажмите звезду рядом с чатом":filter===3?"Нет активных задач":"Пока нет чатов",{size:13,color:"text-weak",pad:16,wrap:true}))
    return ui.frame({direction:"col",gap:12,pad:panel?12:18,w:"full",h:panel?"full":510},[
      row({gap:10},[badge(),ui.frame({direction:"col",grow:1,gap:2},[
        ui.text("Мои чаты",{size:17,weight:"semibold",color:"text-strong"}),label("Проекты и чаты команды")
      ]),button("+  Новый чат",()=>create(""),"contrast")]),
      ui.field({editor:query,placeholder:"Поиск по названию",variant:"filter",clearable:true}),
      row({gap:3},["Все","Команда","Закреплены","В работе"].map((t,i)=>button(t,()=>{filter=i;signal.Fire()},filter===i?"neutral":"ghost"))),
      ui.frame({direction:"col",grow:1,minH:0,scrollY:true,gap:2},nodes),
      row({justify:"between"},[button("+ Проект",()=>{close();layout.OpenProject("local")},"outline"),label("Чатов  ·  "+shown.length),button("Рейтинг команды",()=>create("Рейтинг команды"),"outline")])
    ])
  }
  query.Changed.Connect(()=>signal.Fire())
  sessions.Changed.Connect(()=>signal.Fire())
  sessions.RoutedChanged.Connect(()=>{projectRevision++;sessionRevision++;signal.Fire()})
  if(server.OnEvent){
    server.OnEvent("project.updated",{server:"local"}).Connect(()=>{projectRevision++;signal.Fire()})
    for(const event of ["session.created","session.updated","session.deleted"]){
      server.OnEvent(event,{server:"local"}).Connect(()=>{sessionRevision++;signal.Fire()})
    }
  }
  ctx.AddSlot({id:"activity",at:"sidebar.header",render:(v,p)=>{
    if(p.compact || (p.server && p.server!=="local")) return null
    const working=chats().filter(s=>busy(s)||attention(s))
    const waiting=working.some(attention)
    const hue=waiting?"status-warning":working.length?"status-success":"text-weak"
    const nodes=[row({h:32,px:6,radius:7,hover:"surface-hover",cursor:"pointer",role:"button",label:"Мои чаты",onPress:v.Handler(open)},[
      dot(hue,8),ui.text("Мои чаты",{size:14,weight:"semibold",color:"text-strong",grow:1}),
      ui.text(working.length?"В работе · "+working.length:"Нет задач",{size:12,color:hue})
    ])]
    working.forEach(s=>{
      const st=status(s)
      nodes.push(ui.frame({key:s.id,direction:"col",gap:3,px:7,py:6,radius:7,hover:"surface-hover",cursor:"pointer",role:"button",label:s.title,help:s.title,onPress:v.Handler(()=>visit(s))},[
        ui.text(s.title||"Без названия",{size:13,weight:"medium",truncate:true,noWrap:true}),
        ui.text(st[0],{size:12,color:st[1],truncate:true,noWrap:true})
      ]))
    })
    return ui.frame({w:"full",direction:"col",px:7,py:3,maxH:208,scrollY:true,gap:2},nodes)
  }})
  ctx.AddDialog({id:"inbox",title:"Мои чаты",size:"medium",render:view=>render(view,false)})
  ctx.AddCommand({id:"chats",title:"Мои чаты",keywords:"dots astra team lead чат оркестратор проект",editable:true,bind:"mod+shift+j",run:open})
  ctx.AddCommand({id:"new",title:"Мои чаты · Новый чат",run:()=>create("")})
  ctx.AddPanel({id:"chats-panel",title:"Мои чаты",icon:"team-dots:mark",description:"Проекты и диалоги команды",render:view=>render(view,true)})
  const activeChats=()=>chats().filter(s=>busy(s)||attention(s)).sort((a,b)=>Number(attention(b))-Number(attention(a)))
  ctx.AddTitlebarItem({id:"chats",show:()=>{
    const active=activeChats()
    return {icon:"team-dots:mark",label:"Мои чаты",busy:active.length>0,title:active.length?active.map(s=>status(s)[0]+" — "+s.title).join("  ·  "):"Мои чаты · Нет активных задач"}
  },run:open})
  ctx.AddSlot({id:"live",at:"window.bottom",render:v=>{
    const active=activeChats()
    const links=active.map(s=>row({key:s.id,maxW:360,h:26,px:8,radius:6,cursor:"pointer",role:"button",label:s.title,help:s.title,hover:"surface-hover",onPress:v.Handler(()=>visit(s))},[
      ui.text(s.title||"Без названия",{truncate:true,noWrap:true,size:12,color:"text-strong",shrink:true}),
      ui.text(status(s)[0],{size:12,color:status(s)[1]})
    ]))
    const summary=active.length?"Мои чаты · В работе "+active.length:"Мои чаты · Нет активных задач"
    return row({h:32,px:12,w:"full",fill:"bg-weak",scrollX:true},[
      row({cursor:"pointer",role:"button",label:summary,onPress:v.Handler(open),h:28},[
        dot(active.some(attention)?"status-warning":active.length?"status-success":"text-weak",7),
        ui.text(summary,{size:12,weight:"medium",color:"text-base"})
      ])
    ].concat(links))
  }})
  ctx.AddSlot({id:"start",at:"new-session.composer.after",render:(v,p)=>{
    const directory=p.directory || ctx.GetService("Composer").Directory()
    if(!directory)return null
    return row({py:8,justify:"center"},[
      ui.button({text:"Мои чаты",icon:"team-dots:mark",variant:"ghost",onPress:v.Handler(open)}),
      ui.button({text:"Рейтинг команды",variant:"ghost",onPress:v.Handler(()=>create("Рейтинг команды",directory))})
    ])
  }})
})

/* Team config migration. Plain JavaScript for Node/Bun and macOS JXA. */
function parseConfig(text) {
  var i=0;
  function fail(message){throw new Error(message+" (offset "+i+")");}
  function skip(){
    while(i<text.length){
      var c=text.charAt(i), next=text.charAt(i+1);
      if(/\s/.test(c)){i++;continue;}
      if(c==="/"&&next==="/"){i+=2;while(i<text.length&&text.charAt(i)!=="\n"&&text.charAt(i)!=="\r")i++;continue;}
      if(c==="/"&&next==="*"){
        var end=text.indexOf("*/",i+2);
        if(end<0)fail("Unterminated comment");
        i=end+2;continue;
      }
      break;
    }
  }
  function stringToken(){
    var start=i++;
    while(i<text.length){
      var c=text.charAt(i++);
      if(c==="\\"){i++;continue;}
      if(c==='"'){
        try{return {start:start,end:i,value:JSON.parse(text.slice(start,i))};}
        catch(e){fail("Invalid JSON string");}
      }
    }
    fail("Unterminated JSON string");
  }
  function value(depth){
    if(depth>128)fail("JSON nesting too deep");
    skip();
    var start=i,c=text.charAt(i),props=[],elements=[],result,child,key;
    if(c==="{"){
      result=Object.create(null);i++;skip();
      while(text.charAt(i)!=="}"){
        if(text.charAt(i)!=='"')fail("Expected property name");
        key=stringToken();skip();if(text.charAt(i++)!==":")fail("Expected colon");
        child=value(depth+1);
        props.push({key:key.value,keyStart:key.start,node:child});
        result[key.value]=child.value;skip();
        if(text.charAt(i)==="}")break;
        if(text.charAt(i++)!==",")fail("Expected comma");
        skip();
        if(text.charAt(i)==="}"){i++;return {type:"object",start:start,end:i,props:props,value:result,trailing:true};}
      }
      if(text.charAt(i++)!=="}")fail("Expected object closing brace");
      return {type:"object",start:start,end:i,props:props,value:result,trailing:false};
    }
    if(c==="["){
      result=[];i++;skip();
      while(text.charAt(i)!=="]"){
        child=value(depth+1);elements.push(child);result.push(child.value);skip();
        if(text.charAt(i)==="]")break;
        if(text.charAt(i++)!==",")fail("Expected comma");
        skip();
        if(text.charAt(i)==="]"){i++;return {type:"array",start:start,end:i,elements:elements,value:result,trailing:true};}
      }
      if(text.charAt(i++)!=="]")fail("Expected array closing bracket");
      return {type:"array",start:start,end:i,elements:elements,value:result,trailing:false};
    }
    if(c==='"'){child=stringToken();child.type="scalar";return child;}
    var match=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if(!match)fail("Expected JSON value");
    i+=match[0].length;
    try{result=JSON.parse(match[0]);}catch(e){fail("Invalid scalar");}
    if(typeof result==="number"&&!isFinite(result))fail("Invalid number");
    return {type:"scalar",start:start,end:i,value:result};
  }
  var root=value(0);skip();
  if(i!==text.length)fail("Unexpected trailing content");
  return root;
}
function has(obj,key){return obj!==null&&typeof obj==="object"&&Object.prototype.hasOwnProperty.call(obj,key);}
function isObject(obj){return obj!==null&&typeof obj==="object"&&!Array.isArray(obj);}
function property(node,key){
  if(!node||node.type!=="object")return undefined;
  for(var i=node.props.length-1;i>=0;i--)if(node.props[i].key===key)return node.props[i];
}
function nodeAt(root,path){
  var node=root;
  for(var i=0;i<path.length;i++){
    var prop=property(node,path[i]);
    if(!prop)return undefined;
    node=prop.node;
  }
  return node;
}
function same(a,b){
  if(a===b)return true;
  if(a===null||b===null||typeof a!==typeof b||typeof a!=="object")return false;
  if(Array.isArray(a)!==Array.isArray(b))return false;
  var ak=Object.keys(a),bk=Object.keys(b);
  if(ak.length!==bk.length)return false;
  for(var i=0;i<ak.length;i++)if(!has(b,ak[i])||!same(a[ak[i]],b[ak[i]]))return false;
  return true;
}
function indentAt(text,pos){
  var lineStart=text.lastIndexOf("\n",Math.max(0,pos-1))+1;
  return /^[ \t]*/.exec(text.slice(lineStart,pos))[0];
}
function formatValue(value,indent,nl){
  return JSON.stringify(value,null,2).replace(/\n/g,nl+indent);
}
function change(state,start,end,replacement){
  state.text=state.text.slice(0,start)+replacement+state.text.slice(end);
}
function insertProperty(state,parent,key,value){
  var indent=indentAt(state.text,parent.start);
  var last=parent.props[parent.props.length-1];
  var childIndent=last?indentAt(state.text,last.keyStart):indent+"  ";
  if(childIndent.length<=indent.length)childIndent=indent+"  ";
  var close=parent.end-1;
  var insertion=state.nl+childIndent+JSON.stringify(key)+": "+formatValue(value,childIndent,state.nl)+state.nl+indent;
  change(state,close,close,insertion);
  if(last&&!parent.trailing)change(state,last.node.end,last.node.end,",");
  state.edits++;
}
function setValue(state,path,value){
  var node=parseConfig(state.text);
  for(var j=0;j<path.length;j++){
    if(node.type!=="object")throw new Error("Expected an object at "+path.slice(0,j).join("."));
    var found=property(node,path[j]);
    if(!found){
      var nested=value;
      for(var k=path.length-1;k>j;k--){var wrapper=Object.create(null);wrapper[path[k]]=nested;nested=wrapper;}
      insertProperty(state,node,path[j],nested);
      return;
    }
    if(j===path.length-1){
      if(!same(found.node.value,value)){
        var newText=formatValue(value,indentAt(state.text,found.keyStart),state.nl);
        change(state,found.node.start,found.node.end,newText);
        state.edits++;
      }
      return;
    }
    node=found.node;
  }
}
function getValue(state,path){
  var n=nodeAt(parseConfig(state.text),path);
  return n?n.value:undefined;
}
// Remove only a managed property and its separating comma. Keep nearby
// comments, other properties and any trailing comma.
function commaBetween(text,start,end){
  var cursor=start;
  while(cursor<end){
    if(text.charAt(cursor)===",")return cursor;
    if(text.slice(cursor,cursor+2)==="//"){
      cursor+=2;while(cursor<end&&text.charAt(cursor)!=="\n"&&text.charAt(cursor)!=="\r")cursor++;
    }else if(text.slice(cursor,cursor+2)==="/*"){
      cursor=text.indexOf("*/",cursor+2)+2;
      if(cursor<2)throw new Error("Unterminated comment");
    }else cursor++;
  }
  throw new Error("Missing property separator");
}
function removeValue(state,path){
  var parent=nodeAt(parseConfig(state.text),path.slice(0,-1));
  if(!parent||parent.type!=="object")return;
  var found=property(parent,path[path.length-1]);
  if(!found)return;
  var i=parent.props.indexOf(found);
  if(i<parent.props.length-1 || parent.trailing){
    var following=i<parent.props.length-1?parent.props[i+1].keyStart:parent.end-1;
    var comma=commaBetween(state.text,found.node.end,following);
    change(state,comma,comma+1,"");
    change(state,found.keyStart,found.node.end,"");
  }else{
    change(state,found.keyStart,found.node.end,"");
    if(i>0){
      var comma=commaBetween(state.text,parent.props[i-1].node.end,found.keyStart);
      change(state,comma,comma+1,"");
    }
  }
  state.edits++;
  removeValue(state,path); // Also handles duplicate keys in JSONC.
}
function fillMissing(state,path,template){
  var existing=getValue(state,path);
  if(existing===undefined){setValue(state,path,template);return;}
  if(isObject(existing)&&isObject(template)){
    Object.keys(template).forEach(function(k){fillMissing(state,path.concat(k),template[k]);});
  }
}
function prependRule(state,path,rule){
  var node=nodeAt(parseConfig(state.text),path);
  if(!node||node.type!=="array")throw new Error("Expected a permission array");
  var indent=indentAt(state.text,node.start), childIndent=indent+"  ";
  var extra=state.nl+childIndent+formatValue(rule,childIndent,state.nl);
  extra+=node.elements.length?",":state.nl+indent;
  change(state,node.start+1,node.start+1,extra);
  state.edits++;
}

function migrateTeamConfig(currentText,latestText,globalMode,enableAuto){
  if(currentText.length>4*1024*1024||latestText.length>4*1024*1024)throw new Error("Configuration too large");
  var original=parseConfig(currentText).value,latest=parseConfig(latestText).value;
  if(!isObject(original)||(!globalMode&&(!isObject(original.agents)||!isObject(original.agents["team-lead"]))))return null;
  if(!isObject(latest)||!isObject(latest.agents)||!isObject(latest.providers)||!latest.providers["astra-auto"]||
     latest.default_agent!=="astra-auto"||latest.model!=="astra-auto/auto"||
     !isObject(latest.agents["astra-auto"])||latest.agents["astra-auto"].model!==latest.model)
    throw new Error("Unexpected migration template");
  var state={text:currentText,nl:currentText.indexOf("\r\n")>=0?"\r\n":"\n",edits:0};
  var originalStandard=Object.keys(latest.agents).filter(function(k){return has(original.agents,k)}).length;
  // Leave personal and inherited choices alone, including absent global keys.
  Object.keys(latest).forEach(function(k){
    if(k==="model"||k==="default_agent"||(globalMode&&k==="permissions"))return;
    if(k==="agents"){
      Object.keys(latest.agents).forEach(function(role){
        var a=latest.agents[role];
        if(globalMode)a=Object.assign({},a,{permissions:(latest.permissions||[]).concat(a.permissions||[])});
        // Never hide an existing default agent during an additive upgrade.
        if(original.default_agent===role && a.hidden){
          a=Object.assign({},a);
          delete a.hidden;
        }
        // Preserve inheritance. Adding a missing lead model could make a custom
        // project look like the previous preset on the next upgrade.
        if(!globalMode && role==="team-lead" && !has(original.agents[role],"model")){
          a=Object.assign({},a);
          delete a.model;
        }
        fillMissing(state,["agents",role],a);
      });
    }else if(k!=="compaction"||getValue(state,[k])===undefined)fillMissing(state,[k],latest[k]);
  });
  // Rename only exact factory defaults. Keep custom descriptions, prompts,
  // model and provider names, and the IDs referenced by existing sessions.
  var presetNames=["Astra Auto 2.0 RC","Astra Auto 2.1 RC","Astra Auto 2.1 RC.24 Pro","Astra Auto 2.1 RC.25 Pro","Astral Harness 2.1 RC.25","Astral Harness 2.1 RC.26","Astral Harness 2.1 RC.27","Astral Harness 2.1 RC.28","Astral Harness 2.1 RC.29 Pro","Astral Harness 2.2 RC.1","Astral Harness 2.2 RC.2","Astral Harness 2.2 RC.3","Astral Harness 2.3 RC.1","Astral Harness 2.3 RC.2","Astral Harness 2.4 RC.1","Astral Harness 2.4 RC.2","Astral Harness 2.4 RC.3","Astral Harness 2.5 RC.1"];
  function refreshPreset(path,previous){
    var current=getValue(state,path);
    if(previous.indexOf(current)===-1)return;
    var updated=getValue({text:latestText},path);
    if(typeof updated==="string"&&updated.indexOf("Astral Harness")!==-1)setValue(state,path,updated);
  }
  refreshPreset(["providers","astra-auto","models","auto","name"],presetNames);
  refreshPreset(["providers","astra-auto","name"],["Astra Auto (local controller)"]);
  refreshPreset(["agents","astra-auto","description"],presetNames.map(function(name){
    return name+" — выбор подключённой модели и контролируемая проверка";
  }));
  refreshPreset(["agents","astra-auto","system"],["Astra Auto: ввод сохранён, выполнение и проверка осуществляются контроллером."]);
  refreshPreset(["agents","astra-worker","description"],["Внутренний исполнитель Astra Auto; не выбирать вручную"]);
  // Change defaults together, only by explicit opt-in on a stock project.
  var previousModel="openai/gpt-6.3-astra#high";
  var auto=getValue(state,["agents","astra-auto"]);
  var switchDefaults=enableAuto===true && !globalMode && original.default_agent==="team-lead" &&
    original.model===previousModel && original.agents["team-lead"].model===previousModel &&
    isObject(auto) && auto.model===latest.model && auto.mode==="primary" && !auto.disable;
  if(switchDefaults){
    setValue(state,["model"],latest.model);
    setValue(state,["default_agent"],latest.default_agent);
    if(latest.agents["team-lead"].hidden)fillMissing(state,["agents","team-lead","hidden"],true);
  }
  var result=parseConfig(state.text).value;
  var standard=Object.keys(latest.agents).filter(function(k){return has(result.agents,k)}).length;
  if(standard!==Object.keys(latest.agents).length)throw new Error("Role verification failed");
  return {text:state.text,summary:{originalStandardRoles:originalStandard,standardRoles:standard,totalRoles:Object.keys(result.agents).length,edits:state.edits,switchedToAuto:switchDefaults,addedPermissions:[],updatedCustomRoles:[]}};
}

function executeMigration(args,read,write,enableAuto){
  if(args.length!==3)throw new Error("Usage: merge-team-config.js CURRENT LATEST STAGED_OUTPUT");
  var migrated=migrateTeamConfig(read(args[0]),read(args[1]),false,enableAuto);
  if(!migrated)return "NO_TEAM";
  write(args[2],migrated.text);
  return JSON.stringify(migrated.summary);
}

// The macOS fallback uses the system JavaScript interpreter and Foundation for UTF-8.
function run(argv){
  ObjC.import("Foundation");
  function read(file){
    var data=$.NSString.stringWithContentsOfFileEncodingError(file,$.NSUTF8StringEncoding,null);
    if(!data)throw new Error("Cannot read configuration");
    return ObjC.unwrap(data);
  }
  function write(file,text){
    if(!$(text).writeToFileAtomicallyEncodingError(file,true,$.NSUTF8StringEncoding,null))throw new Error("Cannot write staging configuration");
  }
  var enableAuto=ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("ASTRA_ENABLE_AUTO"))==="1";
  return executeMigration(argv,read,write,enableAuto);
}

if(typeof module!=="undefined"&&module.exports){
  module.exports={migrateTeamConfig:migrateTeamConfig,parseConfig:parseConfig};
  if(require.main===module){
    try{
      var fs=require("fs");
      console.log(executeMigration(process.argv.slice(2),function(f){return fs.readFileSync(f,"utf8");},function(f,t){fs.writeFileSync(f,t,"utf8");},process.env.ASTRA_ENABLE_AUTO==="1"));
    }catch(error){console.error("Migration config error: "+error.message);process.exitCode=1;}
  }
}

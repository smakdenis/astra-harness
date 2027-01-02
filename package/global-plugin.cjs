'use strict'
// The offline installation check and the installer must compare the same bytes.
module.exports=function globalPlugin(name,text,file){
 if(file==='index.ts'){
  text=text.replace(/(Plugin.define\(\{\s*id:\s*")/,'$1global-')
  // Guard every installed project plugin, not just the first lab path.
  text='import { existsSync as astraExists } from "node:fs"\nimport { join as astraJoin } from "node:path"\n'+text
  const guard='if(astraExists(astraJoin(ctx.location.directory,".opencode","plugins",'+JSON.stringify(name)+',"index.ts")))return'
  text=text.replace(/async setup\(ctx\)\s*\{/,'async setup(ctx){\n    '+guard)
  if(name==='team-memory')text=text.replace('const hint = sceneHint(user.text)','const hint = ""')
 }
 return text
}

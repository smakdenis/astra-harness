import { Plugin } from "@opencode/plugin"

// Never transfer attachments to another model or replace the original prompt.
// Explicit native vision selection is handled by the host or Astra Auto.
export default Plugin.define({
 id:"astra-images",
 async setup(ctx){
  await ctx.session.hook("context", e=>{
    if(e.agent==="team-vision") for(const k of Object.keys(e.tools)) delete e.tools[k]
  })
 }
})

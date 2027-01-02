import { Plugin } from "@opencode/plugin"

import {passModels as allowed,passOptions,passRequest} from "../astra-auto/catalog"
function blocked(reason: string) {
  return new Response(JSON.stringify({error:{message:reason,type:"invalid_request_error"}}), {
    status:403, headers:{"content-type":"application/json"},
  })
}

export default Plugin.define({
  id: "vercel-token-pass",
  async setup(ctx) {
    await ctx.model.transform(editor => {
      for (const model of editor.list("vercel")) if (!allowed.has(model.id)) editor.remove("vercel",model.id)
      // Legacy accounts may remain connected at application scope.
      for (const model of editor.list("zidos-flash")) editor.remove("zidos-flash",model.id)
    })
    await ctx.session.hook("context", event => {
      event.options.gateway = passOptions(event.options.gateway)
    }, {providerID:"vercel"})
    await ctx.session.hook("http.request", async event => {
      if(event.model.providerID==="zidos-flash") {
        event.response=blocked("TEAM_QUOTA: Zidos отключён в проекте. Выбери Astra или Vercel Token Pass.")
        return
      }
      if(event.model.providerID!=="vercel")return
      try {
        event.request=await passRequest(event.request,event.model.id)
      } catch {
        event.response=blocked("TEAM_QUOTA: Не удалось подтвердить маршрут Token Pass.")
      }
    })
  },
})

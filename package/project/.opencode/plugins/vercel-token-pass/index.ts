import { Plugin } from "@opencode/plugin"

// Models listed for Token Pass on 2026-12-20. A scoped Token Pass key remains
// the server-side safeguard if the provider's list or client changes.
const allowed = new Set([
  "zai/glm-5.3-flash",
  "zai/glm-5.3",
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-flash-1017",
  "deepseek/deepseek-v4.1-flash-1214",
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k3.1-pro",
  "amazon/ergo-1.0",
])
function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {}
}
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
      const current = record(event.options.gateway)
      delete current.models
      delete current.order
      delete current.fast
      event.options.gateway = { ...current, only:["token-pass"] }
    }, {providerID:"vercel"})
    await ctx.session.hook("http.request", async event => {
      if(event.model.providerID==="zidos-flash") {
        event.response=blocked("TEAM_QUOTA: Zidos отключён в проекте. Выбери Astra или Vercel Token Pass.")
        return
      }
      if(event.model.providerID!=="vercel")return
      try {
        const request=event.request
        const url=new URL(request.url)
        if(url.origin!=="https://ai-gateway.vercel.sh" || request.method!=="POST" ||
            !allowed.has(event.model.id)) {
          event.response=blocked("TEAM_QUOTA: Вызов вне разрешённых моделей или адреса Token Pass.")
          return
        }
        const payload=await request.clone().json()
        if(!payload || typeof payload!=="object" || Array.isArray(payload) ||
            typeof payload.model==="string" && !allowed.has(payload.model)) {
          event.response=blocked("TEAM_QUOTA: Не удалось подтвердить модель Token Pass.")
          return
        }
        const options=record(payload.providerOptions)
        const gateway=record(options.gateway)
        delete gateway.models
        delete gateway.order
        delete gateway.fast
        delete payload.fast
        if(payload.service_tier==="priority" || payload.service_tier==="fast")delete payload.service_tier
        gateway.only=["token-pass"]
        payload.providerOptions={...options,gateway}
        const headers=new Headers(request.headers)
        headers.delete("content-length")
        event.request=new Request(request,{headers,body:JSON.stringify(payload)})
      } catch {
        event.response=blocked("TEAM_QUOTA: Не удалось подтвердить маршрут Token Pass.")
      }
    })
  },
})

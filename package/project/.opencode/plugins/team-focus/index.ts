import {Plugin} from "@opencode/plugin"
// Adapted from ayghri/i-have-adhd, MIT, 6c42757ffae37e442adfb52fbba2a8609f1cff00
export default Plugin.define({
 id:"team-focus",
 async setup(ctx){
  await ctx.session.hook("context",async e=>{
   if(e.agent!=="team-lead")return
   if(e.system.some(p=>p.type==="text"&&p.text.startsWith("Lite: решай самостоятельно")))return
   const history=await ctx.session.context({sessionID:e.sessionID})
   const mode=history.findLast(m=>m.type==="user" && /^(обычный режим|режим фокуса|stop adhd mode|normal mode|i-have-adhd)[.!]?$/iu.test((m.text??'').trim()))
   if(mode?.type==="user" && /^(обычный|stop|normal)/iu.test(mode.text??'')){
    if(history.at(-1)===mode)e.system.push({type:"text",text:"Подтверди одной строкой выключение режима фокуса."})
    return
   }
   e.system.push({type:"text",text:"Режим фокуса i-have-adhd. Только для ответа человеку. Приоритет у запрошенного формата и полноты проверки. Начни с результата или ближайшего действия. Без вступления, повторов и отступлений. Шаги нумеруй, одно действие на шаг, группируй по 5. В длинной задаче коротко обозначь прогресс и что готово. Ошибка — причина и исправление. При обоснованной оценке срока дай конкретное время. Если нужен пользователь, в конце один ближайший шаг. По просьбе объясняй подробно. На «режим фокуса» ответь одной строкой о включении."})
  })
 }
})

import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {fileURLToPath} from "node:url"

const run = promisify(execFile)
const filename = "([\\p{L}\\d_-][\\p{L}\\d_.-]{0,100}\\.xlsx)"
const copyPattern = new RegExp(
  "^Очисти Excel "+filename+" на листе ([\\p{L}\\d _-]{1,31}) от дублей по ID, оставь первое вхождение и порядок, пересчитай диапазон SUM в строке Итого\\. "+
  "Сохрани остальные листы и видимость\\. Только новая книга "+filename+
  ", исходник не менять\\.(?: Без сети\\.)?$","iu")

export function spreadsheetCopy(text:string){
  const match=copyPattern.exec(text.trim())
  if(!match)return
  const [,source,sheet,target]=match
  if(source.toLowerCase()===target.toLowerCase())return
  return {source,sheet,target}
}

export async function inspectXlsx(python:string,args:string[],signal:AbortSignal){
  const {stdout}=await run(python,["-I",fileURLToPath(new URL("./xlsx.py",import.meta.url)),...args],
    {signal,timeout:30000,maxBuffer:16384,windowsHide:true})
  return JSON.parse(stdout)
}

import {execFile} from "node:child_process"
import {lstat} from "node:fs/promises"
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

// No command text from the user or a model ever reaches the interpreter.
export async function readSheets(python:string,file:string,question:string,signal:AbortSignal,added?:number){
  const before=await lstat(file,{bigint:true})
  if(!before.isFile())throw Error("Not a regular workbook")
  const {stdout}=await run(python,["-I","-B","-S",fileURLToPath(new URL("./xlsx.py",import.meta.url)),
    "--sheets",file,String(before.dev),String(before.ino),...(added?[String(added)]:[])],{signal,timeout:10000,maxBuffer:131072,windowsHide:true})
  const data=JSON.parse(stdout) as {total:number;hidden:number;sheets:[number,string,string][];populatedRows?:number}
  // Keep unrelated sheet names out of both model contexts on ordinal lookups.
  const indexes=new Set([...question.matchAll(/(?:№\s*|#)(\d{1,4})|\b(\d{1,4})(?:-(?:го|й|ый|ой|ий)|st|nd|rd|th)(?!\p{L})/giu)].map(m=>Number(m[1]??m[2])))
  if(indexes.size)data.sheets=data.sheets.filter(([index])=>indexes.has(index))
  return {source:"xl/workbook.xml",mode:"read-only",...data}
}

export async function inspectXlsx(python:string,args:string[],signal:AbortSignal){
  const {stdout}=await run(python,["-I",fileURLToPath(new URL("./xlsx.py",import.meta.url)),...args],
    {signal,timeout:30000,maxBuffer:16384,windowsHide:true})
  return JSON.parse(stdout)
}

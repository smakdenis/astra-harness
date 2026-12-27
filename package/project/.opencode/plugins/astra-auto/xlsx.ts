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
    "--sheets",file,String(before.dev),String(before.ino),...(added?[String(added)]:[])],{signal,timeout:added?45000:10000,maxBuffer:131072,windowsHide:true})
  const data=JSON.parse(stdout) as {total:number;hidden:number;sheets:[number,string,string][];populatedRows?:number;formulaCells?:number;errorCells?:number;archiveChecked?:boolean}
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

// A failed temporary open is not successful work. It may precede an independent
// readback of a saved copy only when a corrected command targets the same file.
export function temporaryWorkbookFailure(tool:any){
  const s=tool?.state
  return tool?.name==="shell"&&s?.status==="completed"&&s.metadata?.exit===1&&
    !s.metadata?.truncated&&typeof s.input?.command==="string"&&/["']\.partial["']/u.test(s.input.command)&&
    typeof s.content?.[0]?.text==="string"&&
    /\nopenpyxl\.utils\.exceptions\.InvalidFileException: openpyxl does not support \.partial file format, [^\n]+\s*$/u.test(s.content[0].text)
}

// Names come from a permission-checked directory listing, never from an answer.
// Require one exact literal or the controller's original, randomly allocated name.
export function copyCandidates(names:string[],source:string,request:string,command:string,failed?:any){
  const literal=(cmd:string,name:string)=>cmd.includes("'"+name+"'")||cmd.includes('"'+name+'"')
  const planned=[...request.matchAll(/Для проверки сохрани новую копию в корне проекта под именем (Результат-[a-f0-9]{8}\.xlsx)\./gu)]
  if(planned.length>1)return []
  return names.filter(name=>{
    if(name===source||!/^[_\p{L}\d][ _\p{L}\d.()-]{0,156}\.xlsx$/iu.test(name)||/\.(?:partial|tmp|temp)\.xlsx$/iu.test(name))return false
    if(planned.length&&planned[0][1]!==name)return false
    if(failed)return temporaryWorkbookFailure(failed)&&literal(failed.state.input.command,name)&&
      literal(command,name)&&command.includes(".partial.xlsx")
    return planned.length===1||literal(command,name)
  })
}

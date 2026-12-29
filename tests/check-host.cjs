// Isolated real host + exact plugin version. Without ASTRA_HOST_ROOT,
// installs pinned packages into a temporary directory, never the active OpenCode.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process')
const external=process.env.ASTRA_HOST_ROOT
const home=external?path.resolve(external):fs.mkdtempSync(path.join(os.tmpdir(),'astra-host-'))
const work=fs.mkdtempSync(path.join(home,'typecheck-'))
const root=path.resolve(__dirname,'..')
function run(bin,args,options={}){
 const r=spawnSync(bin,args,{stdio:'inherit',timeout:240000,...options})
 if(r.error)throw r.error
 if(r.status!==0)throw Error(bin+' failed: '+r.status)
}
try{
 if(!external){
  fs.writeFileSync(path.join(home,'package.json'),'{}\n')
  const npm=process.platform==='win32'?'npm.cmd':'npm'
  run(npm,['install','--no-audit','--no-fund','--ignore-scripts','@opencode/cli@2.6.7','@opencode/plugin@2.6.7','typescript@5.9.3','@types/node@24','ws@8.23.4','js-tiktoken@1.0.21'],{cwd:home,shell:process.platform==='win32'})
  run(process.execPath,[path.join(home,'node_modules/@opencode/cli/postinstall.mjs')],{cwd:home})
 }
 const bin=path.join(home,'node_modules/@opencode/cli/bin/opencode.exe')
 run(bin,['--version'])
 run(process.execPath,[path.join(root,'tests/review-meter23.cjs')],{env:{...process.env,ASTRA_TEST_METER:process.env.ASTRA_TEST_METER||home}})
 const plugins=path.join(root,'package/project/.opencode/plugins')
 fs.cpSync(plugins,work,{recursive:true})
 const files=[]
 function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isDirectory())walk(f);else if(f.endsWith('.ts'))files.push(f)}}
 walk(work)
 run(process.execPath,[path.join(home,'node_modules/typescript/bin/tsc'),'--noEmit','--allowImportingTsExtensions','--target','es2023','--module','esnext','--moduleResolution','bundler','--skipLibCheck','--strict',...files],{cwd:home})
 run(process.execPath,[path.join(root,'tests/doctor-host.cjs')],{env:{...process.env,OPENCODE_BIN:bin}})
 run(process.execPath,[path.join(root,'tests/auto-host.cjs')],{timeout:600000,env:{...process.env,OPENCODE_BIN:bin}})
 // End-to-end suite includes deliberate timeouts, restarts and background jobs.
 run(process.execPath,[path.join(root,'tests/rc7-host.cjs')],{timeout:1200000,env:{...process.env,OPENCODE_BIN:bin}})
 run(process.execPath,[path.join(root,'tests/rc10-host.cjs')],{env:{...process.env,OPENCODE_BIN:bin}})
 run(process.execPath,[path.join(root,'tests/rc11-host.cjs')],{env:{...process.env,OPENCODE_BIN:bin}})
 run(process.execPath,[path.join(root,'tests/auto-ws.cjs')],{env:{...process.env,OPENCODE_BIN:bin}})
 run(process.execPath,['--test',path.join(root,'tests/paired-bench.test.cjs')],{timeout:600000,env:{...process.env,OPENCODE_BIN:bin,ASTRA_TEST_METER:process.env.ASTRA_TEST_METER||home}})
 // End-to-end scoring and route receipts for all three arms. No live models.
 run(process.execPath,[path.join(root,'tests/workload-host.cjs')],{timeout:1200000,env:{...process.env,OPENCODE_BIN:bin}})
}finally{fs.rmSync(work,{force:true,recursive:true});if(!external)fs.rmSync(home,{force:true,recursive:true})}

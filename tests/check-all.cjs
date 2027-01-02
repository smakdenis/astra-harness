const {spawnSync}=require('node:child_process'),path=require('node:path')
const root=path.resolve(__dirname,'..')
const commands=[
 ['tests/privacy.mjs'],
 ['tests/route-matrix.cjs'],
 // Every unit suite ships in the release gate, including new regression files.
 ['--test',...require('node:fs').readdirSync(path.join(root,'tests'))
   .filter(name=>name.endsWith('.test.cjs')).sort().map(name=>'tests/'+name)],
 ...['config','quota','vision','install','lead','dots','regressions'].map(f=>['tests/'+f+'.mjs'])
]
for(const args of commands){
 const r=spawnSync(process.execPath,args,{cwd:root,env:process.env,stdio:'inherit',timeout:120000})
 if(r.error)throw r.error
 if(r.status!==0)process.exit(r.status||1)
}

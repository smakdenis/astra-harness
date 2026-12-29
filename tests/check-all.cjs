const {spawnSync}=require('node:child_process'),path=require('node:path')
const root=path.resolve(__dirname,'..')
const commands=[
 ['tests/privacy.mjs'],
 ['tests/route-matrix.cjs'],
 ['--test','tests/workload-suite.test.cjs','tests/route-quality.test.cjs','tests/pilot.test.cjs','tests/selftest.test.cjs','tests/rc20.test.cjs','tests/merit-review.test.cjs','tests/merit-bench.test.cjs','tests/calculation-transfer.test.cjs','tests/dialog-transfer.test.cjs','tests/planning-transfer.test.cjs','tests/learning-transfer.test.cjs','tests/parallel.test.cjs','tests/catalog.test.cjs','tests/research.test.cjs','tests/creative.test.cjs','tests/rc7.test.cjs','tests/continuity.test.cjs','tests/answer.test.cjs','tests/acceptance.test.cjs','tests/delivery.test.cjs','tests/context-stress.test.cjs','tests/review-stress.test.cjs','tests/team-stress.test.cjs','tests/quality-stress.test.cjs','tests/hardware.test.cjs','tests/benchmark.test.cjs','tests/local.test.cjs','tests/code-context.test.cjs','tests/usage-pair.test.cjs','tests/auto.test.cjs','tests/deterministic.test.cjs','tests/input-meter.test.cjs','tests/operations.test.cjs','tests/blind-suite.test.cjs','tests/review-challenge.test.cjs','tests/paired-bench.test.cjs'],
 ...['config','quota','vision','install','lead','dots','regressions'].map(f=>['tests/'+f+'.mjs'])
]
for(const args of commands){
 const r=spawnSync(process.execPath,args,{cwd:root,env:process.env,stdio:'inherit',timeout:120000})
 if(r.error)throw r.error
 if(r.status!==0)process.exit(r.status||1)
}

'use strict'
// Compatibility entry point for isolated global-only profiles.
const path=require('node:path'),os=require('node:os')
const {roots,install}=require('./install-transaction.cjs')
const config=process.argv[2]||path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'opencode')
const project=process.argv[3]||path.join(os.homedir(),'AI-Team-Lab')
install(roots(project,config),true,process.argv.includes('--check'))

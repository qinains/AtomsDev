import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright'
import {providerRegistry} from '../../server/providers.ts'
import {catalog} from '../../server/plugins/catalog.ts'
import {generate} from '../../server/agent/index.ts'
import {cases} from './cases.mjs'
import {evaluateCase,verifyInBrowser} from './runner.mjs'
import {summarize,compare} from './score.mjs'

const {values:flags,positionals} = parseArgs({allowPositionals:true,options:{
  live:{type:'boolean'},repeat:{type:'string',default:'1'},out:{type:'string'},
  provider:{type:'string'},repair:{type:'boolean',default:false},
}})
const file = name => {
  if(!/^[a-zA-Z0-9_-]{1,60}$/.test(name??'')) throw Error('Expected a report name: letters, digits, - or _')
  return '.local/evals/'+name+'.json'
}

function diff() {
  if(flags.live || positionals.length!==3) throw Error('Usage: npm run eval:compare -- baseline candidate')
  const [a,b]=positionals.slice(1).map(id=>JSON.parse(readFileSync(file(id),'utf8')))
  const result=compare(a,b)
  console.log(a.provider,a.model,'→',b.provider,b.model)
  console.log(result)
  if(!result.comparable) process.exitCode=2
  else if(result.regressed) process.exitCode=1
}

async function live() {
  const repeats=Number(flags.repeat)
  if(positionals.length || !Number.isInteger(repeats) || repeats<1 || repeats>5) throw Error('Use --repeat 1..5')
  const path=file(flags.out)
  if(existsSync(path)) throw Error('Report already exists; choose a different --out')
  if(existsSync('.env')) process.loadEnvFile('.env')
  const registry=providerRegistry(process.env)
  const provider=flags.provider??registry.manifest.defaultProvider
  const connection=registry.resolve(provider)
  if(!connection) throw Error('No matching provider; check the server-side model configuration')
  const plugins=catalog(process.env.ENABLED_PLUGINS)
  const hash=createHash('sha256')
  for(const name of ['cases.mjs','runner.mjs']) hash.update(readFileSync(new URL(name,import.meta.url)))
  const suite=hash.update(JSON.stringify({repair:flags.repair})).digest('hex')
  let revision='unknown'
  try { revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim() } catch {}
  const report={suite,repeats,provider,model:connection.model,protocol:connection.protocol,
    revision,started:new Date().toISOString(),tools:plugins.manifest.map(t=>t.name),repair:flags.repair,runs:[]}
  const limit=repeats*cases.reduce((n,c)=>n+1+Number(!!c.followup)+Number(flags.repair),0)
  console.log('Live evaluation:',provider,connection.model,'max agent tasks:',limit)
  mkdirSync('.local/evals',{recursive:true})
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  try {
    report.browser=browser.version()
    const hooks={
      run:(input,emit)=>generate({...input,...connection},emit,{tools:plugins.tools}),
      verify:(files,verify)=>verifyInBrowser(browser,files,verify),
      repair:flags.repair,
    }
    for(let trial=1;trial<=repeats;trial++) {
      for(const task of cases) {
        const row=await evaluateCase(task,trial,hooks)
        console.log('#'+trial,task.id,row.status,row.reason,row.ms+'ms')
        report.runs.push(row)
      }
    }
  } finally { await browser.close() }
  report.summary=summarize(report.runs)
  writeFileSync(path,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600})
  const {byCase,...totals}=report.summary
  console.table(byCase)
  console.log(totals,path)
  if(totals.error) process.exitCode=2
  else if(totals.fail) process.exitCode=1
}

if(positionals[0]==='compare') diff()
else if(flags.live) await live()
else console.log('No paid calls. Use npm run eval:ai -- --live --out baseline [--repeat 3] [--provider ID] [--repair]')

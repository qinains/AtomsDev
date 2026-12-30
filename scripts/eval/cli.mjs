import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright'
import {providerRegistry} from '../../server/providers.ts'
import {catalog} from '../../server/plugins/catalog.ts'
import {generate} from '../../server/agent/index.ts'
import {validAttachments} from '../../server/http/attachments.ts'
import {cases as smoke} from './cases.mjs'
import {evaluateCase,prompts} from './runner.mjs'
import {diagnose,observeContext} from './diagnose.mjs'
import {summarize,compare} from './score.mjs'

const {values:flags,positionals} = parseArgs({allowPositionals:true,options:{
  live:{type:'boolean'},repeat:{type:'string',default:'1'},out:{type:'string'},
  provider:{type:'string'},repair:{type:'boolean',default:false},
  suite:{type:'string',default:'smoke'},case:{type:'string'},evidence:{type:'boolean'},
  'max-tasks':{type:'string',default:'15'},'save-candidates':{type:'boolean'},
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

async function evaluate() {
  const repeats=Number(flags.repeat)
  if(positionals.length || !Number.isInteger(repeats) || repeats<1 || repeats>5) throw Error('Use --repeat 1..5')
  if(!['smoke','product','context'].includes(flags.suite)) throw Error('Unknown suite: use smoke, product or context')
  const product=flags.suite==='product'
  const autonomy=flags.suite==='context'
  const tasks=product ? [
    ...(await import('./product.mjs')).productCases,
    ...(await import('./media.mjs')).mediaCases,
    ...(await import('./long.mjs')).longCases,
  ] : autonomy ? (await import('./context.mjs')).contextCases : smoke
  const cases=tasks.filter(t=>flags.case===undefined || flags.case===t.id)
  if(!cases.length) throw Error('Unknown case: choose '+tasks.map(t=>t.id).join(', '))
  const limit=repeats*cases.reduce((n,c)=>n+prompts(c).length+Number(flags.repair),0)
  const cap=Number(flags['max-tasks'])
  console.log(flags.suite,cases.map(t=>t.id).join(', '),'up to '+limit+' agent tasks')
  if(!flags.live) {
    console.log('No paid calls. Use npm run eval:ai -- --live --out baseline [--suite product|context] [--case ID] [--repeat 3] [--provider ID] [--repair] [--evidence] [--save-candidates]')
    return
  }
  if(!Number.isSafeInteger(cap) || limit>cap) throw Error('Planned usage exceeds --max-tasks '+cap)
  const path=file(flags.out)
  if(existsSync(path)) throw Error('Report already exists; choose a different --out')
  if(existsSync('.env')) process.loadEnvFile('.env')
  const registry=providerRegistry(process.env)
  const provider=flags.provider??registry.manifest.defaultProvider
  const connection=registry.resolve(provider)
  if(!connection) throw Error('No matching provider; check the server-side model configuration')
  if(cases.some(t=>t.vision) && !connection.vision) throw Error('This suite requires a vision-enabled provider')
  const plugins=catalog(process.env.ENABLED_PLUGINS)
  const hash=createHash('sha256')
  const sources=product?['product.mjs','media.mjs','long.mjs']:autonomy?['context.mjs','diagnose.mjs']:['cases.mjs']
  for(const name of [...sources,'runner.mjs']) hash.update(readFileSync(new URL(name,import.meta.url)))
  const ids=cases.map(t=>t.id)
  const suite=hash.update(JSON.stringify({ids,repair:flags.repair})).digest('hex')
  let revision='unknown'
  try { revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim() } catch {}
  const report={suite,group:flags.suite,ids,repeats,provider,model:connection.model,protocol:connection.protocol,
    revision,started:new Date().toISOString(),tools:plugins.manifest.map(t=>t.name),repair:flags.repair,runs:[]}
  console.log('Live evaluation:',provider,connection.model)
  mkdirSync('.local/evals',{recursive:true})
  const evidence='.local/evals/'+flags.out
  if(flags.evidence || flags['save-candidates']) mkdirSync(evidence,{mode:0o700})
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  try {
    report.browser=browser.version()
    // Reserve the name before billing, then checkpoint each completed case.
    writeFileSync(path,JSON.stringify(report),{flag:'wx',mode:0o600})
    for(let trial=1;trial<=repeats;trial++) {
      for(const task of cases) {
        const capture=stage=>flags.evidence ? png=>writeFileSync(
          evidence+'/'+task.id+'-'+trial+'-'+stage+'.png',png,{flag:'wx',mode:0o600}) : undefined
        let row
        const diagnostics={}
        const context=[]
        try {
          const attachments=await task.attachments?.(browser,capture('reference'))
          if(attachments && !validAttachments(attachments)) throw Error('Invalid evaluation fixtures')
          row=await evaluateCase(task,trial,{
            run:(input,emit)=>observeContext(context, record=>generate({...input,...(!input.state && task.baseline),...connection},event=>{
              record(event)
              emit(event)
            },{tools:plugins.tools})),
            verify:async(files,verify,stage)=>{
              if(flags['save-candidates']) writeFileSync(evidence+'/'+task.id+'-'+trial+'-'+stage+'.json',
                JSON.stringify(files),{flag:'wx',mode:0o600})
              const trace={}
              const issue=await diagnose(browser,files,verify,{width:task.width,capture:capture(stage)},trace)
              if(Object.keys(trace).length) diagnostics[stage]=trace
              return issue
            },
            onTurn:turn=>console.log('#'+trial,task.id,'turn',turn),
            repair:flags.repair,attachments,
          })
        } catch {
          row={id:task.id,trial,status:'error',reason:'fixture',turns:0,ms:0,input:null,output:null,repairs:0}
        }
        if(row.status==='pass' && task.accept && !task.accept(context)) {
          row.status='fail'
          row.reason='no_retrieval'
        }
        if(Object.keys(diagnostics).length) row.diagnostics=diagnostics
        if(context.length) row.context=context
        if(task.manual && row.turns) row.manualReview=task.manual
        console.log('#'+trial,task.id,row.status,row.reason,row.ms+'ms')
        report.runs.push(row)
        report.summary=summarize(report.runs)
        writeFileSync(path+'.tmp',JSON.stringify(report,null,2)+'\n',{mode:0o600})
        renameSync(path+'.tmp',path)
      }
    }
  } finally { await browser.close() }
  const {byCase,...totals}=report.summary
  console.table(byCase)
  console.log(totals,path)
  if(totals.error) process.exitCode=2
  else if(totals.fail) process.exitCode=1
}

if(positionals[0]==='compare') diff()
else await evaluate()

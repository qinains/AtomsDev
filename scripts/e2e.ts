import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {studioServer} from '../server/http/app.js'
import {Snapshots} from '../server/http/shares.js'
import {RunLimits} from '../server/http/limits.js'
import {catalog} from '../server/plugins/catalog.js'
import {providerRegistry} from '../server/providers.js'

// Use the production HTTP shell but never a real credential or a fixed port.
const dir=await mkdtemp(join(tmpdir(),'atoms-e2e-'))
const server=studioServer({shares:new Snapshots(dir),tools:catalog().manifest,
  providers:providerRegistry({}),trustProxy:false,timeout:1000,
  limits:new RunLimits({concurrent:1,hourly:1,daily:1})},async()=>{throw Error('Generation is disabled')})
try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const addr=server.address()
  if(!addr || typeof addr==='string') throw Error('Cannot open test server')
  const scripts=(await readdir('scripts')).filter(f=>f.endsWith('.test.mjs')).map(f=>'scripts/'+f)
  const child=spawn(process.execPath,['--test','--test-concurrency=1',...scripts],{
    stdio:'inherit',
    env:{...process.env,DEEPSEEK_API_KEY:'',BASE_URL:'http://127.0.0.1:'+addr.port}
  })
  const [code]=await once(child,'exit')
  process.exitCode=code??1
} finally {
  server.close()
  await rm(dir,{recursive:true,force:true})
}

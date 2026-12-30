import {existsSync} from 'node:fs'
import {generate} from './agent/index.js'
import {catalog} from './plugins/catalog.js'
import {studioServer} from './http/app.js'
import {RunLimits} from './http/limits.js'
import {Snapshots} from './http/shares.js'
import {providerRegistry} from './providers.js'

// Bun loads .env at startup and may not expose Node's loadEnvFile API.
if (existsSync('.env')) process.loadEnvFile?.('.env')
const env = process.env
const plugins=catalog(env.ENABLED_PLUGINS)
const number = (name:string, fallback:number) => {
  const value = Number(env[name]??fallback)
  if (!Number.isSafeInteger(value)||value<1) throw Error('Invalid setting: '+name)
  return value
}
const port = number('PORT',17843)
const shares = new Snapshots(env.SHARE_DIR || '.local/shares')
const clean = () => shares.clean().catch(()=>console.warn('Share cleanup failed'))
void clean()
setInterval(clean,3600000).unref()
const api = studioServer({
  shares,
  tools:plugins.manifest,
  providers:providerRegistry(env),
  trustProxy:env.TRUST_PROXY==='1',
  origin:env.PUBLIC_ORIGIN,
  timeout:240000,
  limits:new RunLimits({
    file:env.QUOTA_FILE || '.local/quota.json',
    minute:number('MINUTE_RUNS_PER_IP',3),perClient:number('CONCURRENT_PER_IP',1),
    hourly:number('HOURLY_RUNS_PER_IP',20),daily:number('DAILY_RUNS',120),concurrent:number('MAX_CONCURRENT',4),
  })
},(input,emit)=>generate(input,emit,{tools:plugins.tools}))
api.listen(port,'127.0.0.1',()=>console.info('AtomsDev listening on http://127.0.0.1:'+port))

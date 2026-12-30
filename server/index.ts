import {existsSync} from 'node:fs'
import {generate} from './agent/index.js'
import {searchFiles} from './agent/plugins/search-files.js'
import {studioServer} from './http/app.js'
import {RunLimits} from './http/limits.js'

if (existsSync('.env')) process.loadEnvFile('.env')
const env = process.env
const number = (name:string, fallback:number) => {
  const value = Number(env[name]??fallback)
  if (!Number.isSafeInteger(value)||value<1) throw Error('Invalid setting: '+name)
  return value
}
const port = number('PORT',17843)
const api = studioServer({
  apiKey:env.DEEPSEEK_API_KEY||'',
  baseURL:env.MODEL_BASE_URL||'https://api.deepseek.com',
  model:env.MODEL||'deepseek-flash',
  trustProxy:env.TRUST_PROXY==='1',
  origin:env.PUBLIC_ORIGIN,
  timeout:180000,
  limits:new RunLimits({
    hourly:number('HOURLY_RUNS_PER_IP',20),daily:number('DAILY_RUNS',120),concurrent:number('MAX_CONCURRENT',4),
  })
},(input,emit)=>generate(input,emit,{tools:[searchFiles]}))
api.listen(port,'127.0.0.1',()=>console.info('AtomsDev listening on http://127.0.0.1:'+port))

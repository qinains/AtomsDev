import test from 'node:test'
import assert from 'node:assert/strict'
import {generate} from './index.js'
import type {Provider} from './provider.js'

test('a late edit uses the actual draft and leaves the final call to correct validation errors',async()=>{
  const requests:Parameters<Provider['complete']>[0][]=[]
  const provider:Provider={async complete(request){
    const n=requests.push(request)
    const name=n<=4?'context_history':'save_project'
    const firstEdit={path:'index.html',content:'<button>New action</button>'}
    const correction={path:'index.html',find:'<button>',content:'<button onclick="this.remove()">'}
    const args=n<=4?{action:'list'}:{
      changes:[n===7?correction:firstEdit],keep:[],note:'action',plan:['Update'],reply:'Done',
    }
    return {text:'',tokens:100,calls:[{id:'call'+n,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
  }}
  const result=await generate({prompt:'Replace the old page with a working button',files:{'index.html':'<p>Old page</p>'},
    apiKey:'',baseURL:'',model:'',signal:new AbortController().signal},()=>{},{provider})
  assert.equal(requests.length,7)
  const rescue=requests[5].messages.at(-1)!
  assert.equal(rescue.role,'user')
  assert.match(rescue.content,/New action/)
  assert.doesNotMatch(rescue.content,/Old page/)
  for(const request of requests.slice(5))assert.deepEqual(request.tools.map(tool=>tool.name),['save_project'])
  assert.ok(requests.reduce((sum,r)=>sum+JSON.stringify(r.messages).length,0)<=240000)
  assert.match(result.files['index.html'],/this.remove/)
  assert.doesNotMatch(JSON.stringify(result.state),/New action/)
})

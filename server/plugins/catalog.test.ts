import {test} from 'node:test'
import assert from 'node:assert/strict'
import {catalog} from './catalog.js'
import {WorkingHistory} from '../agent/history.js'
import {toolsFor,type ToolPlugin} from '../agent/tools.js'
import {installedTools} from './installed.js'

test('one deployment registry drives both provider tools and the studio manifest',()=>{
  const all=catalog()
  assert.deepEqual(all.tools,installedTools.map(item=>item.tool))
  assert.deepEqual(all.manifest.filter(t=>t.plugin).map(t=>t.label),installedTools.map(item=>item.label))
  for(const target of ['app','expo','react'] as const) {
    const builtins=toolsFor(target)
    assert.ok(builtins.every(tool=>tool.label.trim()))
    assert.deepEqual(all.manifest.filter(t=>!t.plugin),builtins.map(({name,label})=>({name,label,plugin:false})))
  }
})

test('active catalog matches the registry: opt out by name, never disable core by accident',()=>{
  const selected=catalog('search_files')
  assert.deepEqual(selected.tools.map(t=>t.name),['search_files'])
  assert.deepEqual(selected.manifest.filter(t=>t.plugin).map(t=>t.name),['search_files'])
  assert.deepEqual(catalog('').manifest.map(t=>t.name),['context_history','read_files','save_project'])
  assert.throws(()=>catalog('unknown'))
  assert.throws(()=>catalog('read_files'))
})

test('only adapted extensions are visible when building TSX screens',()=>{
  const {manifest}=catalog()
  assert.deepEqual(manifest.find(t=>t.name==='search_files')?.tsx,['expo','react'])
  assert.equal(manifest.find(t=>t.name==='inspect_structure')?.tsx,undefined)
})

test('third-party tool registers once and implementation details never enter manifest',()=>{
  const plugin: ToolPlugin={name:'count_files',description:'file count',parameters:{type:'object'},
    run:(_,{files})=>String(Object.keys(files).length)}
  const extended=catalog(undefined,[{label:'项目文件数',tool:plugin}])
  assert.deepEqual(extended.manifest.at(-1),{name:plugin.name,label:'项目文件数',plugin:true})
  assert.equal(extended.tools.at(-1),plugin)
  for(const name of ['read_files','search_files','not a name']) {
    assert.throws(()=>catalog(undefined,[{label:'bad',tool:{...plugin,name}}]))
  }
})

test('structure plugin gives bounded markup only; no script body or input values',async()=>{
  const plugin=catalog().tools.find(t=>t.name==='inspect_structure')!
  const files={'index.html':'<h1 id="page">Welcome</h1><input value="private"><textarea>private</textarea><button onclick="private()">Go</button><script>private()</script>'+'<button>Next</button>'.repeat(200)}
  const workspace={emit:()=>{},signal:new AbortController().signal,history:new WorkingHistory(undefined,()=>{})}
  assert.deepEqual(JSON.parse(await plugin.run({},{...workspace,files:{}})),{elements:[],truncated:false})
  const result=await plugin.run({},{files,...workspace})
  assert.match(result,/page/)
  assert.match(result,/Welcome/)
  assert.match(result,/Go/)
  assert.doesNotMatch(result,/private/)
  assert.equal(JSON.parse(result).truncated,true)
  assert.ok(result.length<=6000)
})

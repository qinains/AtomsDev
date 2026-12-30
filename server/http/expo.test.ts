import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {studioServer} from './app.js'
import {providerRegistry} from '../providers.js'
import {RunLimits} from './limits.js'
import {compileScreen} from '../../shared/expo.js'
import {compileApp} from '../../shared/react.js'

const screen=`import React, { useState } from 'react'
import {Text, Pressable} from 'react-native'
export default function App() {
  const [n,setN]=useState<number>(0)
  return <Pressable onPress={()=>setN(n+1)}><Text>{n}</Text></Pressable>
}`

test('TSX compiles to classic isolated CommonJS without executing generated source',()=>{
  const compiled=compileScreen(screen+'\nthrow Error("only run inside iframe")')
  assert.match(compiled,/\.createElement/)
  assert.match(compiled,/exports.default/)
  assert.doesNotMatch(compiled,/jsx-runtime|<number>/)
  for(const code of [screen+'\nexport const x =',screen.replace('react-native','react-dom'),
    screen.replace('Pressable}', 'NotSupported}'),screen.replace('export default',''),
    screen.replace('React, ',''),screen.replace('Text>{n}</Text','div>{n}</div'),
    screen+'\nimport("x")',screen+'\nrequire("react")',screen+' '.repeat(40001)]) {
    assert.throws(()=>compileScreen(code))
  }
})

const app=`import React from 'react'
import {Button} from '@/components/ui/button'
import {Plus} from 'lucide-react'
export default function App(){return <Button><Plus/>Add</Button>}`

test('React admits local component imports, rejects unsupported imports and cross-target code',()=>{
  assert.match(compileApp(app),/exports.default/)
  for (const source of [screen,app.replace('Plus}', 'Unknown}'),app.replace('lucide-react','axios'),
    app.replace('Button}', 'Tabs}'),app+'\nexport * from "remote"',app+'\nimport("x")',
    app+'\nawait fetch("/")',app+'\nrequire("react")',app.replace('export default','')]) {
    assert.throws(()=>compileApp(source))
  }
  assert.throws(()=>compileScreen(app))
})

test('a placeholder default export is not a renderable TSX screen',()=>{
  assert.throws(()=>compileApp("import React from 'react'; export default function App(){return null}"))
  assert.throws(()=>compileScreen("import React from 'react'; export default 1"))
  assert.throws(()=>compileApp("import React from 'react'; export default <p>not a component</p>"))
})

test('TSX strips type-only imports but checks aliased runtime imports before preview',()=>{
  const typed=app
    .replace("import React from 'react'", "import * as React from 'react'; import type { ReactNode } from 'react'")
    .replace('import {Button}', 'import {Button, type ButtonProps}')
    .replace('App(){', 'App():ReactNode{ const p:ButtonProps={};')
    .replace('<Button>', '<Button {...p}>')
  const compiled=compileApp(typed)
  assert.match(compiled,/\.createElement/)
  assert.doesNotMatch(compiled,/ReactNode|ButtonProps/)
  for(const source of [
    app.replace('{Button}', 'Button'),
    app.replace('{Plus}', '{NotInstalled as Plus}'),
    app.replace('{Plus}', '{"NotInstalled" as Plus}'),
    app.replace('import React', 'import type React'),
    app+'\nexport {Button} from "@/components/ui/button"',
    app+'\nimport icon = require("lucide-react")',
    app.replace('<Plus/>', '<iframe/>'),
  ]) assert.throws(()=>compileApp(source))
  assert.throws(()=>compileApp(app.replace('<Plus/>','<Plus data={{...props,nested:require("lib")}}/>')),/static imports/)
})

test('gateway accepts explicit TSX targets and rejects cross-format revisions before quota',async t=>{
  const server=studioServer({providers:providerRegistry({DEEPSEEK_API_KEY:'fixture'}),trustProxy:false,timeout:1500,
    limits:new RunLimits({concurrent:1,hourly:2,daily:2})},async input=>({
      reply:input.target??'',files:input.files,state:null,
    }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const addr=server.address()
  assert.ok(addr && typeof addr==='object')
  const post=(files:object,target?:string)=>fetch('http://127.0.0.1:'+addr.port+'/api/generate',
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:'counter',files,target})})
  const files={'app/index.tsx':screen}
  assert.equal((await post(files)).status,400)
  assert.equal((await post({'index.html':'<p>web</p>'},'expo')).status,400)
  assert.equal((await post(files,'react')).status,400)
  assert.equal((await post({'src/App.tsx':app},'web')).status,400)
  assert.match(await (await post(files,'expo')).text(),/"reply":"expo"/)
  assert.match(await (await post({'src/App.tsx':app},'react')).text(),/"reply":"react"/)
})

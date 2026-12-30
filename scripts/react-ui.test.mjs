import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL||'http://127.0.0.1:17843'
const source="import React from 'react'; import { Button } from '@/components/ui/button'; export default function App(){return <Button>测试</Button>}"
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,width) {
  const page=await browser.newPage({viewport:{width,height:800}})
  page.setDefaultTimeout(6000)
  const requests=[]
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{model:'offline',tools:[]}}))
  await page.route('**/api/generate',route=>{
    requests.push(route.request().postDataJSON())
    const result={files:{'src/App.tsx':source},reply:'生成完成',state:{}}
    return route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  const targets=page.getByRole('group',{name:'创建类型'})
  const react=page.getByTitle('React Web',{exact:true})
  const input=page.locator('#idea')
  return {page,targets,react,input,requests}
}

test('React Web selects the desktop preview, shows its TSX source and remembers the target on revision',async t=>{
  const {page,react,input,requests}=await setup(t,1300)
  await react.click()
  await input.fill('生成一个 React 页面')
  const send=page.getByTitle('发送需求')
  await send.click()
  const iframe=page.locator('.stage iframe')
  await iframe.waitFor()
  assert.equal(await page.getByTitle('桌面预览').getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('.expo-stage').count(),0)
  assert.ok((await iframe.boundingBox()).width>768)
  await page.getByText('代码',{exact:true}).click()
  await page.getByText('src/App.tsx',{exact:true}).waitFor()
  assert.equal(await page.locator('code').textContent(),source)
  await page.reload()
  await iframe.waitFor()
  await input.fill('修改源代码')
  await send.click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.deepEqual(requests.map(r=>r.target),['react','react'])
  assert.equal(requests[1].files['src/App.tsx'],source)
})

test('all four output targets remain visible at 320px and switching stacks never overwrites a prompt',async t=>{
  const {page,targets,react,input,requests}=await setup(t,320)
  await react.waitFor()
  assert.equal(await targets.getByRole('button').count(),4)
  await input.fill('保留输入')
  for(const name of ['Web','应用','Expo','React']) {
    const option=targets.getByText(name,{exact:true})
    await option.click()
    assert.equal(await option.getAttribute('aria-pressed'),'true')
    assert.equal(await input.inputValue(),'保留输入')
    const rect=await option.boundingBox()
    assert.ok(rect.x>=0 && rect.x+rect.width<=320)
    if(name==='Web') assert.match(await input.getAttribute('placeholder'),/HTML/)
    if(name==='React') assert.match(await input.getAttribute('placeholder'),/React/)
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.getByTitle('使用帮助').click()
  await page.getByRole('dialog').getByText(/Vite.*Tailwind.*shadcn/).waitFor()
  assert.equal(requests.length,0)
})

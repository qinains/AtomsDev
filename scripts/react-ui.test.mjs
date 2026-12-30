import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {selectTarget} from './select-target.mjs'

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
  const input=page.locator('#idea')
  return {page,targets,input,requests}
}

test('React Web selects the desktop preview, shows its TSX source and remembers the target on revision',async t=>{
  const {page,input,requests}=await setup(t,1300)
  await selectTarget(page,'react')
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
  await page.locator('code .token.keyword').first().waitFor()
  const formatted=await page.locator('code').textContent()
  assert.match(formatted,/\n  return <Button>测试<\/Button>;/)
  assert.equal((await page.locator('.sources .lines').textContent()).split('\n').length,formatted.split('\n').length)
  await page.getByTitle('查看原始源码').click()
  assert.equal(await page.locator('code').textContent(),source)
  await page.getByTitle('格式化代码').click()
  await page.locator('code .token.keyword').first().waitFor()
  assert.equal(await page.locator('code').textContent(),formatted)
  await page.reload()
  await iframe.waitFor()
  await page.getByTitle('更多工具').click()
  assert.equal(await page.getByRole('dialog').getByText('高级设置').count(),0)
  await page.keyboard.press('Escape')
  await input.fill('修改源代码')
  await send.click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.deepEqual(requests.map(r=>r.target),['react','react'])
  assert.equal(requests[1].files['src/App.tsx'],source)
})

test('only two plain-language choices appear at 320px and preserve a draft and advanced web choice',async t=>{
  const {page,targets,input,requests}=await setup(t,320)
  await targets.waitFor()
  assert.deepEqual(await targets.getByRole('button').allTextContents(),['网页','手机应用'])
  assert.doesNotMatch(await page.locator('.composer').innerText(),/React|Expo|HTML/)
  await input.fill('保留输入')
  await selectTarget(page,'react')
  for(const name of ['手机应用','网页']) {
    const option=targets.getByText(name,{exact:true})
    await option.click()
    assert.equal(await option.getAttribute('aria-pressed'),'true')
    assert.equal(await input.inputValue(),'保留输入')
    const rect=await option.boundingBox()
    assert.ok(rect.x>=0 && rect.x+rect.width<=320)
    if(name==='手机应用') {
      assert.doesNotMatch(await page.locator('.composer').innerText(),/React|Expo|HTML/)
      await page.getByTitle('更多工具').click()
      assert.equal(await page.getByRole('dialog').getByText('高级设置').count(),0)
      await page.keyboard.press('Escape')
    } else assert.match(await page.locator('.composer').innerText(),/React 工程/)
  }
  await selectTarget(page,'app')
  assert.doesNotMatch(await page.locator('.composer').innerText(),/React|Expo|HTML/)
  await selectTarget(page,'web')
  await page.getByTitle('恢复通用网页').click()
  assert.equal(await page.locator('.stack-caption').count(),0)
  assert.equal(await targets.getByText('网页',{exact:true}).getAttribute('aria-pressed'),'true')
  assert.equal(await input.inputValue(),'保留输入')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.getByTitle('使用帮助').click()
  await page.getByRole('dialog').getByText(/Vite.*Tailwind.*shadcn/).waitFor()
  assert.equal(requests.length,0)
})

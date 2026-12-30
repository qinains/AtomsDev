import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL||'http://127.0.0.1:17843'
const source=[
  'import React from "react";',
  'import { View, Text } from "react-native";',
  'export default function Home() {',
  '  return <View style={{padding:20}}><Text>设备预览示例</Text></View>;',
  '}',
].join('\n')
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,width) {
  const page=await browser.newPage({viewport:{width,height:800}})
  page.setDefaultTimeout(5000)
  const release=Promise.withResolvers()
  const requests=[]
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    release.resolve()
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{model:'offline',tools:[]}}))
  await page.route('**/api/generate',async route=>{
    requests.push(route.request().postDataJSON())
    await release.promise
    const result={files:{'app/index.tsx':source},reply:'生成完成',state:{}}
    await route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  const input=page.locator('#idea')
  await input.fill('生成一个跨平台应用')
  const expo=page.getByRole('button',{name:'手机应用',exact:true})
  await expo.click()
  assert.equal(await expo.getAttribute('aria-pressed'),'true')
  assert.equal(await input.inputValue(),'生成一个跨平台应用')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.getByTitle('发送需求').click()
  return {page,release,requests}
}

test('Expo first build displays a phone skeleton, then a 390px web preview, and keeps the iframe on device changes',async t=>{
  const {page,requests,release}=await setup(t,1320)
  await page.locator('.expo-skeleton').waitFor()
  await page.getByText('手机应用 · 网页预览',{exact:true}).waitFor()
  assert.equal(await page.getByTitle('手机预览').getAttribute('aria-pressed'),'true')
  release.resolve()
  const frame=page.locator('.stage iframe')
  await frame.waitFor()
  assert.equal(await page.locator('.expo-skeleton').count(),0)
  assert.equal(requests[0].target,'expo')
  assert.equal((await frame.boundingBox()).width,390)
  const sameFrame=await frame.elementHandle()
  await page.getByText('代码',{exact:true}).click()
  assert.equal(await page.locator('code').textContent(),source)
  await page.getByText('预览',{exact:true}).click()
  await page.getByTitle('桌面预览').click()
  assert.ok((await frame.boundingBox()).width>390)
  await page.getByTitle('手机预览').click()
  assert.equal((await frame.boundingBox()).width,390)
  assert.ok(await sameFrame.evaluate(el=>el.isConnected))
  await page.reload()
  await frame.waitFor()
  assert.equal((await frame.boundingBox()).width,390)
  assert.equal(requests.length,1)
})

test('Expo device and preview controls remain on screen at 320px',async t=>{
  const {page,release}=await setup(t,320)
  release.resolve()
  const frame=page.locator('.stage iframe')
  await frame.waitFor()
  const rect=await frame.boundingBox()
  assert.ok(rect.width>=250 && rect.x>=0 && rect.x+rect.width<=320)
  assert.ok(rect.y>0 && rect.y+rect.height<=800)
  await page.getByTitle('全屏',{exact:true}).click()
  await page.getByTitle('退出全屏').click()
  await page.getByText('代码',{exact:true}).click()
  await page.getByText('app/index.tsx',{exact:true}).waitFor()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})

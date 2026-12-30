import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {clickPreview} from './preview-actions.mjs'

const origin=process.env.BASE_URL||'http://127.0.0.1:17843'
const source=[
  'import React from "react";',
  'import { View, Text, Pressable } from "react-native";',
  'export default function Home() {',
  '  const [count, setCount] = React.useState(0);',
  '  return <View style={{padding:20}}><Pressable onPress={()=>setCount(count+1)}><Text>点击 {count}</Text></Pressable></View>;',
  '}',
].join('\n')
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,width,height=800) {
  const page=await browser.newPage({viewport:{width,height}})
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

async function checkPhone(page) {
  const stage=page.locator('.expo-stage.phone')
  const frame=await stage.locator('.frame').elementHandle()
  await frame.waitForElementState('stable')
  const box=await frame.boundingBox()
  const bounds=await stage.boundingBox()
  const caption=await stage.locator('.expo-caption').boundingBox()
  const viewport=page.viewportSize()
  const ratio=box.width/box.height
  assert.ok(ratio>=0.44 && ratio<=0.50,`Expected a phone near 9:19.5, got ${box.width} x ${box.height}`)
  assert.ok(box.x>=Math.max(0,bounds.x) && box.x+box.width<=Math.min(viewport.width,bounds.x+bounds.width)+1)
  assert.ok(box.y>=caption.y+caption.height && box.y+box.height<=Math.min(viewport.height,bounds.y+bounds.height)+1)
  assert.ok(box.height>=(bounds.height-caption.height)*0.8,'Phone should use the available height')
  assert.equal(await stage.locator('iframe').evaluate(el=>el.clientWidth),390)
}

test('Expo first build fits the phone at 1500x870 and keeps the iframe on device changes',async t=>{
  const {page,requests,release}=await setup(t,1500,870)
  await page.locator('.expo-skeleton').waitFor()
  await page.getByText('手机应用 · 网页预览',{exact:true}).waitFor()
  assert.equal(await page.getByTitle('手机预览').getAttribute('aria-pressed'),'true')
  release.resolve()
  const frame=page.locator('.stage iframe')
  await frame.waitFor()
  assert.equal(await page.locator('.expo-skeleton').count(),0)
  assert.equal(requests[0].target,'expo')
  await checkPhone(page)
  const app=frame.contentFrame()
  await clickPreview(app,app.getByText('点击 0'))
  await app.getByText('点击 1').waitFor()
  const sameFrame=await frame.elementHandle()
  await page.getByText('代码',{exact:true}).click()
  await page.locator('code .token.tag').first().waitFor()
  assert.match(await page.locator('code').textContent(),/\n +<Pressable onPress=/)
  await page.getByTitle('查看原始源码').click()
  assert.equal(await page.locator('code').textContent(),source)
  await page.getByText('预览',{exact:true}).click()
  await page.getByTitle('桌面预览').click()
  assert.ok((await frame.boundingBox()).width>768)
  await page.getByTitle('平板预览').click()
  assert.equal((await frame.boundingBox()).width,768)
  await page.getByTitle('手机预览').click()
  await checkPhone(page)
  assert.ok(await sameFrame.evaluate(el=>el.isConnected))
  await clickPreview(app,app.getByText('点击 1'))
  await app.getByText('点击 2').waitFor()
  await page.reload()
  await frame.waitFor()
  await checkPhone(page)
  assert.equal(requests.length,1)
})

test('Expo phone scales down in a short desktop window without clipping or breaking input',async t=>{
  const {page,release}=await setup(t,1366,650)
  release.resolve()
  const app=page.frameLocator('.stage iframe')
  await app.getByText('点击 0').waitFor()
  await checkPhone(page)
  await clickPreview(app,app.getByText('点击 0'))
  await app.getByText('点击 1').waitFor()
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

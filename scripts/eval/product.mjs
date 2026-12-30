import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

const button=(root,name)=>root.getByRole('button',{name,exact:typeof name==='string'})

async function meditate(frame) {
  const timer=frame.getByRole('timer')
  async function seconds() {
    await timer.waitFor()
    const text=(await timer.innerText()).trim()
    assert.match(text,/^\d{2}:[0-5]\d$/,'倒计时格式应为 MM:SS')
    return Number(text.slice(0,2))*60+Number(text.slice(3))
  }
  async function mobileLayout() {
    const {width,content}=await frame.locator('html').evaluate(el=>({
      width:el.clientWidth,content:Math.max(el.scrollWidth,el.ownerDocument.body.scrollWidth),
    }))
    assert.ok(width>0 && width<=390 && content<=width+1,'手机视口存在横向溢出')
  }
  assert.equal(await seconds(),60,'初始时长应为一分钟')
  await mobileLayout()
  await button(frame,'开始').click()
  await delay(1200)
  const firstTick=await seconds()
  await delay(1150)
  const paused=button(frame,'暂停')
  await paused.click()
  const left=await seconds()
  assert.ok(left<firstTick && left>=57 && left<=58,'倒计时应随真实时间每秒递减')
  await delay(1250)
  assert.equal(await seconds(),left,'暂停后时间仍在变化')
  await button(frame,/^(继续|开始)$/).click()
  await delay(1250)
  const resumed=await seconds()
  assert.ok(resumed<left && resumed>=left-2,'继续后应从剩余时间倒计时')
  await button(frame,'重置').click()
  assert.equal(await seconds(),60,'重置应恢复到一分钟')
  await delay(1150)
  assert.equal(await seconds(),60,'重置后应停止计时')
  await button(frame,'开始').waitFor()
  await mobileLayout()
}

async function ledger(frame,{reload}) {
  const rows=[]
  const item=note=>frame.getByRole('listitem').filter({hasText:note})
  const money=cents=>(cents/100).toFixed(2)
  async function totals() {
    const income=rows.reduce((n,row)=>n+Math.max(row.cents,0),0)
    const expense=rows.reduce((n,row)=>n+Math.max(-row.cents,0),0)
    await frame.locator('#balance').waitFor()
    assert.equal(await button(frame,'删除').count(),rows.length,'记录数量不符')
    for(const {note,cents} of rows) {
      const row=item(note)
      assert.equal(await row.count(),1,'未保留唯一的对应记录')
      await row.waitFor()
      const amounts=(await row.innerText()).match(/\d+\.\d+/g)??[]
      assert.ok(amounts.includes(money(Math.abs(cents))),'记录金额不正确')
    }
    for(const [id,title,value] of [
      ['income-total','总收入',income],['expense-total','总支出',expense],['balance','余额',income-expense],
    ]) {
      const field=frame.locator('#'+id)
      await field.waitFor()
      const text=(await field.innerText()).replace(/[￥¥,\s]/g,'').replace('−','-')
      assert.equal(text,money(value),title+'应与当前记录精确一致')
    }
  }
  async function add(note,cents) {
    await button(frame,cents>0?'收入':'支出').click()
    await frame.getByLabel('金额',{exact:true}).fill(money(Math.abs(cents)))
    await frame.getByLabel('备注',{exact:true}).fill(note)
    await button(frame,'记一笔').click()
    await item(note).waitFor()
    rows.push({note,cents})
    await totals()
  }
  async function remove(index) {
    const row=item(rows[index].note)
    await button(row,'删除').click()
    await row.waitFor({state:'hidden'})
    rows.splice(index,1)
    await totals()
  }
  await totals()
  await add('稿费 73',12035)
  await add('车票 42',-3728)
  await add('茶点 16',-819)
  await reload()
  await totals()
  await remove(1)
  await remove(0)
  await reload()
  await totals()
  await remove(0)
}

export const productCases=[
  {
    id:'meditation',width:390,
    prompt:'做一个安静舒缓的冥想手机 Web App，适配 390px 宽的屏幕，不横向滚动。核心是 1 分钟冥想：唯一的 role="timer" 元素只显示 MM:SS，初始 01:00。用“开始”按钮启动真实的逐秒倒计时，“暂停”冻结当前时间，“继续”从剩余时间恢复。随时点“重置”停止计时并恢复初始状态。按钮使用上述可访问名称。请设计适合单手操作的界面。',
    verify:meditate,
    manual:'在手机宽度下检查主要操作是否易触达，计时读数是否清晰，视觉节奏是否适合冥想。',
  },
  {
    id:'ledger',
    prompt:'做一个简洁的个人记账网页，初始无记录。点“收入”或“支出”按钮选择类型，填写可访问名称为“金额”和“备注”的两个输入框，点“记一笔”立即保存。金额输入正数，精确到分。每条记录用 li 显示备注和金额，带独立的“删除”按钮，点击立即删除该项。实时显示总收入、总支出（正数）和余额（允许负数），数值元素 id 分别为 income-total、expense-total、balance，只放金额数字，所有金额保留两位小数。按钮使用上述可访问名称。用 localStorage 保存，刷新后保留记录和删除结果。',
    verify:ledger,
    manual:'核对收支类型和余额层次是否清晰，长备注、小屏和空列表是否易读。',
  },
]

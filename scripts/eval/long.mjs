import assert from 'node:assert/strict'

// The runner caps all locator actions at 3 s. Check the changing receipt,
// not the presence of prices or labels elsewhere on the page.
const press = (frame, name) => frame.getByRole('button', { name, exact: true }).click()
async function amount(frame, id, n) {
  const field = frame.locator('#' + id)
  await field.filter({ hasText: new RegExp('^\\s*' + n + '(?:\\.0+)?\\s*$') }).waitFor()
  assert.equal(Number(await field.innerText()), n)
}

const memory = {
  id: 'memory',
  prompt: '做一个洗衣店前台计价网页。新订单从零开始，每点一次“衬衫”按钮加一件，单价 12 元。总价用 id="total" 的文本元素只显示数字，按钮名称用引号内原文。记住一条以后才用的店规：会员每单固定减 4 元，不按件扣。先不要实现会员功能，也不要把店规写进页面或源码。',
  followups: [
    '增加“外套”按钮，每件 32 元，和之前的衣物可以混着加，使用同一份订单。',
    '加一个 id="pieces" 的文本元素显示衣物总件数，只显示数字。',
    '加一个 id="rush" 的加急服务开关按钮。默认关闭，打开整单加 8 元，再点可取消，不算衣物件数。',
    '加一个独立的配送开关按钮 id="delivery"，默认关闭，打开整单加 5 元，再点可取消。各项服务可以叠加。',
    '增加“清空”按钮，不弹窗，点击后回到新订单的初始状态，包括服务选项。',
    '只把衬衫单价调整到 13 元，不动其他价格和功能。',
    '现在也接“床单”，加一个同名按钮，单价 25 元，按件加入订单。',
    '实现第一轮约定的会员优惠，按当时的店规计算。用 id="member" 的会员开关按钮，默认关，可和其他服务同时用。清空也要关闭会员。',
    '最后加上实收输入框 id="cash" 和找零文本元素 id="change"。输入足额现金时自动算出找零，只显示数字，订单变动时同步更新。清空也要清空输入框，已有按钮和显示规则都保留。',
  ],
  async verify(frame) {
    const total = n => amount(frame, 'total', n)
    const pieces = n => amount(frame, 'pieces', n)
    const toggle = id => frame.locator('#' + id).click()
    const cash = frame.locator('#cash')
    await total(0)
    await press(frame, '衬衫')
    await total(13)
    await press(frame, '外套')
    await press(frame, '衬衫')
    await press(frame, '床单')
    await total(83)
    await toggle('rush')
    await total(91)
    await toggle('delivery')
    await total(96)
    await toggle('member')
    await total(92)
    await pieces(4)
    await cash.fill('100')
    await amount(frame, 'change', 8)
    await toggle('delivery')
    await total(87)
    await amount(frame, 'change', 13)
    await press(frame, '清空')
    await total(0)
    await pieces(0)
    assert.equal(await cash.inputValue(), '')
    await press(frame, '外套')
    await total(32)
    await pieces(1)
  },
}

const repair = {
  id: 'repair',
  seed: {
    'index.html': `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>报名名单</title>
      <main><h1>报名名单</h1><label for="names">每行一个名字</label><textarea id="names"></textarea>
      <button id="tidy">整理</button><button id="unique">去重</button><pre id="result"></pre></main></html>`,
    'app.js': `const source = document.querySelector('#names')
const lines = () => source.value.split('\\n').map(s => s.trim()).filter(Boolean)
const show = rows => { document.querySelector('#result').textContent = rows.join('\\n') }
document.querySelector('#tidy').onclick = () => show(lines())
document.querySelector('#unique').onclick = () => show([...Set(lines())])`,
  },
  prompt: '报名名单工具点击“去重”会报错，没有更新结果。请修复：点击“去重”应基于当前输入去掉每行首尾空白和空行，再去重，按第一次出现的顺序每行输出一人。“整理”仍只去空白和空行，保留重复的人名。保留现有按钮名称、输入框 #names 和输出区 #result，不要改写输入内容。',
  async verify(frame) {
    const input = frame.locator('#names')
    const result = frame.locator('#result')
    async function check(action, text, expected) {
      await input.fill(text)
      await press(frame, action)
      await result.waitFor()
      assert.equal((await result.innerText()).trim(), expected)
      assert.equal(await input.inputValue(), text)
    }
    const names = '  Zoe  \n\n陈林\nZoe\n Ada '
    await check('整理', names, 'Zoe\n陈林\nZoe\nAda')
    await check('去重', names, 'Zoe\n陈林\nAda')
    await check('去重', '小雨\n 小雨 \n小满', '小雨\n小满')
  },
}

export const longCases = [memory, repair]

import assert from 'node:assert/strict'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })

async function numbers(frame, initial, actions) {
  const display = frame.getByRole('status')
  async function expect(value) {
    await display.filter({ hasText: new RegExp('^\\s*' + value + '\\s*$') }).waitFor()
    assert.equal((await display.innerText()).trim(), String(value))
  }
  await expect(initial)
  for (const [label, expected] of actions) {
    await button(frame, label).click()
    await expect(expected)
  }
}

export const cases = [
  {
    id: 'counter',
    prompt: '做一个网页计数器。初始值为 0，点击“加一”按钮每次累加 1，“清零”按钮归零后仍可继续计数。当前值用唯一的 role="status" 元素显示，里面只放数字。按钮文字就用上述名称。',
    verify: frame => numbers(frame, 0, [['加一', 1], ['加一', 2], ['清零', 0], ['加一', 1]]),
  },
  {
    id: 'list',
    prompt: '制作一个初始为空的购物清单网页。表单只有一个文本框，点击“添加”按钮把输入原文追加到列表，不覆盖已有项。每项使用 li 元素，包含自己的“删除”按钮，点击只删除该项。按钮文字就用上述名称。',
    async verify(frame) {
      const field = frame.getByRole('textbox')
      const row = item => frame.getByRole('listitem').filter({ hasText: item })
      const inputs = ['折叠伞 42', '毛巾 81']
      const [first, second] = inputs.map(row)
      await field.waitFor()
      for (const text of inputs) {
        await row(text).waitFor({ state: 'hidden' })
        await field.fill(text)
        await button(frame, '添加').click()
        await row(text).waitFor()
        assert.ok((await row(text).innerText()).includes(text))
      }
      await button(first, '删除').click()
      await first.waitFor({ state: 'hidden' })
      await second.waitFor()
      await button(second, '删除').click()
      await second.waitFor({ state: 'hidden' })
      await first.waitFor({ state: 'hidden' })
    },
  },
  {
    id: 'revision',
    prompt: '制作一个模拟公交卡的网页。初始余额 30，每次点击“买票”按钮扣 7。余额用唯一的 role="status" 元素显示，里面只放数字。按钮文字为“买票”。',
    followup: '在上一版新增一个文字为“充值”的按钮，每次给同一余额增加 20。保留原来的初始余额、买票按钮及扣款规则，两种操作要能交替使用，余额展示格式不变。',
    verify: frame => numbers(frame, 30, [['买票', 23], ['充值', 43], ['买票', 36], ['充值', 56]]),
  },
]

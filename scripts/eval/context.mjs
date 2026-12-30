import assert from 'node:assert/strict'

// Neither the current files nor the projected conversation contains the codes.
// The provider only sees them if it asks the host to retrieve folded history.
export const contextCases = [{
  id: 'retrieve',
  baseline: {
    files: { 'index.html': '<main><h1>驿站取件</h1><p>请选择片区</p></main>' },
    state: {
      turns: [
        { id: 1, request: '做一个驿站取件页面。', reply: '已创建取件页面。' },
        { id: 2, request: '取件柜内部编号约定：东区 KX-47，西区 B3-82。以后再加到页面上。', reply: '已记下。' },
        { id: 3, request: '把提示改成请选择片区。', reply: '提示已更新。' },
      ],
      keep: [3], note: '驿站取件，使用简洁的中文界面。',
    },
  },
  prompt: '按之前约定的取件柜内部编号，增加“东区”和“西区”两个同名按钮。点击时在 id="code" 的文本元素只显示对应的原始编号，能反复切换。不要自编编号。',
  accept: turns => turns.some(turn => turn.actions.some(action =>
    ['list', 'search', 'read', 'edit', 'reset_edit'].includes(action))),
  async verify(frame) {
    const code = frame.locator('#code')
    for (const [region, expected] of [['东区', 'KX-47'], ['西区', 'B3-82'], ['东区', 'KX-47']]) {
      await frame.getByRole('button', { name: region, exact: true }).click()
      await code.waitFor()
      assert.equal((await code.innerText()).trim(), expected)
    }
  },
}]

export async function selectTarget(page, target) {
  const targets=page.getByRole('group',{name:'创建类型'})
  if(target==='expo') return targets.getByRole('button',{name:'手机应用',exact:true}).click()
  await targets.getByRole('button',{name:'网页',exact:true}).click()
  await page.getByTitle('更多工具').click()
  const menu=page.getByRole('dialog',{name:'更多工具'})
  await menu.getByText('高级设置',{exact:true}).click()
  await menu.getByText({app:'通用网页',web:'展示网站',react:'React 工程'}[target],{exact:true}).click()
}

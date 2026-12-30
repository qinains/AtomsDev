import assert from 'node:assert/strict'

// Edge may report logical pixels inside a scaled, out-of-process iframe.
async function projectedCenter(iframe, target) {
  const center = await target.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    if (!el.contains(document.elementFromPoint(x, y))) return null
    return { x: x / innerWidth, y: y / innerHeight }
  })
  assert.ok(center, 'Preview target is outside the viewport or covered')
  const box = await iframe.boundingBox()
  return { x: center.x * box.width, y: center.y * box.height }
}

export async function clickPreview(app, target) {
  const iframe = app.owner?.()
  if (!iframe) return target.click()
  await target.waitFor()
  await target.scrollIntoViewIfNeeded()
  const scaled = await iframe.evaluate(el => Math.abs(el.getBoundingClientRect().width - el.clientWidth) > 1)
  const locator = scaled ? iframe : target
  const position = scaled ? await projectedCenter(iframe, target) : undefined
  // The host can receive events briefly before the child surface is ready.
  // Probe with pointer motion only; never retry the click itself.
  const deadline = performance.now() + 3000
  do {
    await locator.hover({ position })
    if (await target.evaluate(el => el.matches(':hover'))) {
      assert.ok(await target.isEnabled())
      return locator.click({ position })
    }
  } while (performance.now() < deadline)
  assert.fail('Pointer did not reach the preview target')
}

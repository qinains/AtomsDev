// Loaded as trusted source in the opaque preview before application scripts.
// Only fixed selectors and actions live here. Targets arrive as data on a port.
(port, post) => {
  const delay = window.setTimeout.bind(window)
  const wait = ms => new Promise(resolve => delay(resolve, ms))
  const now = performance.now.bind(performance)
  const normalize = text => (text || '').trim().replace(/\s+/g, ' ').toLowerCase()
  const word = ch => !!ch && /[a-z0-9_]/.test(ch)
  const buttons = 'button, a[href], summary, label, [role=button], [role=tab], [role=checkbox], [role=switch], [role=link], [onclick], [tabindex], input[type=submit], input[type=button], input[type=checkbox], input[type=radio]'
  const fields = 'textarea, input:not([type]), input:is([type=text],[type=search],[type=email],[type=number],[type=tel],[type=url],[type=date],[type=time])'

  function match(text, target) {
    const label = normalize(text)
    if (!target) return 0
    if (label === target) return 2
    for (let i = label.indexOf(target); i !== -1; i = label.indexOf(target, i + 1)) {
      if (word(target[0]) && word(label[i - 1])) continue
      if (word(target.at(-1)) && word(label[i + target.length])) continue
      return 1
    }
    return 0
  }

  function shown(el) {
    if (el.closest('[hidden],[aria-hidden=true]')) return false
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  function probe(action, target) {
    let best = 0, element, blank = true
    for (const el of document.querySelectorAll('body,body *')) {
      if (!(el instanceof HTMLElement) || !shown(el)) continue
      // Avoid reading ancestor textContent, which would include hidden descendants.
      const labels = [el.getAttribute('aria-label'),
        [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join('')]
      if (action === 'fill' || !el.value) labels.push(el.getAttribute('placeholder'))
      if (el.matches('input[type=submit],input[type=button]')) labels.push(el.value)
      if (labels.some(s => s?.trim()) || el.matches('img,canvas,button,input,textarea,select,video')) blank = false
      let candidate = el
      if (action === 'click') candidate = el.closest(buttons)
      if (action === 'fill') {
        candidate = el.matches(fields) ? el : el.closest('label')?.control
        if (!candidate?.matches(fields) || candidate.readOnly) continue
      }
      if (!candidate) continue
      if ((action === 'click' || action === 'fill') && candidate.closest(':disabled,[aria-disabled=true],[inert]')) continue
      if (action === 'click' && getComputedStyle(candidate).pointerEvents === 'none') continue
      const score = Math.max(...labels.map(label => match(label, target)))
      if (score > best && shown(candidate)) {
        element = candidate
        best = score
        if (score === 2) break
      }
    }
    return { element, blank }
  }

  async function perform({ action, target, value }) {
    const end = now() + 1400
    let blank = true, settled = 0
    do {
      const found = probe(action, normalize(target))
      blank = found.blank
      const el = found.element
      if (!blank && (action === 'absent' ? !el : el)) {
        if (action === 'click') {
          el.click()
        } else if (action === 'fill') {
          // Use the prototype setter to dispatch an actual controlled-input change.
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        } else if (action === 'absent' || action === 'visible') {
          if (!settled) settled = now()
          if (now() - settled >= 90) return 'ok'
          await wait(50)
          continue
        } else return 'error'
        await wait(60)
        return 'ok'
      }
      settled = 0
      await wait(70)
    } while (now() < end)
    return blank ? 'blank' : 'missing'
  }

  port.onmessage = async ({ data }) => {
    try { post({ kind: await perform(data) }) }
    catch { post({ kind: 'error' }) }
  }
  window.addEventListener('load', () => delay(() => post({ kind: 'ready' }), 50), { once: true })
}

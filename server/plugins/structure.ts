import {parse,defaultTreeAdapter as dom} from 'parse5'
import type {ToolPlugin} from '../agent/tools.js'

export const inspectStructure:ToolPlugin={
  name:'inspect_structure',
  description:'Get a short outline of existing static headings and controls before a revision. Reports tags, IDs and direct text only, not the live DOM or scripts.',
  parameters:{type:'object',properties:{},additionalProperties:false},
  run(_,{files,emit}) {
    const stack=parse(files['index.html']??'').childNodes.filter(dom.isElementNode).reverse()
    const elements=[]
    let truncated=false
    while(stack.length) {
      const el=stack.pop()!
      if(/^(script|style|template|noscript)$/.test(el.tagName)) continue
      if(/^(title|h[1-6]|a|button|input|label|select|textarea|form|output)$/.test(el.tagName)) {
        const id=el.attrs.find(a=>a.name==='id')?.value.slice(0,64)
        const text=el.tagName==='textarea' ? undefined :
          el.childNodes.filter(dom.isTextNode).map(n=>n.value).join(' ').trim().slice(0,80)
        elements.push({tag:el.tagName,id,text})
        if(elements.length>40 || JSON.stringify(elements).length>5800) {
          elements.pop()
          truncated=true
          break
        }
      }
      stack.push(...el.childNodes.filter(dom.isElementNode).reverse())
    }
    emit({type:'tool',name:'inspect_structure',detail:'提取了 '+elements.length+' 个页面元素'})
    return JSON.stringify({elements,truncated})
  }
}

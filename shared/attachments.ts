export const maxSourceBytes=10*1024*1024
export const maxImageBytes=512*1024
export const maxEdge=1600
export const imageExtensions=['png','jpg','jpeg','webp','gif']
const maxURL=4*Math.ceil(maxImageBytes/3)+23

// Shape and budgets are identical on both sides. The server additionally
// checks the decoded format and dimensions; it never fetches a supplied URL.
export function attachmentError(items:unknown):string|null {
  if(!Array.isArray(items) || items.length>4) return '一次最多添加 4 个附件。'
  let images=0
  let chars=0
  for(const item of items) {
    if(!item || typeof item.name!=='string' || !item.name.trim() || item.name.length>240 ||
      /[\0-\x1f\x7f/\\]/.test(item.name)) return '附件名称无效。'
    if(item.kind==='text') {
      if(Object.keys(item).some(k=>!['name','kind','text','truncated'].includes(k)) ||
        typeof item.text!=='string' || !item.text.trim() || item.text.length>12000 ||
        (item.truncated!==undefined && typeof item.truncated!=='boolean')) return '文档内容无效或超过 12,000 字符。'
      chars+=item.text.length
      if(chars>24000) return '文档内容合计不能超过 24,000 字符。'
    } else if(item.kind==='image') {
      if(++images>2) return '一次最多添加 2 张图片。'
      if(Object.keys(item).length!==3 || typeof item.dataURL!=='string' || item.dataURL.length>maxURL ||
        !/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(item.dataURL)) return '图片格式或大小无效。'
    } else return '不支持的附件类型。'
  }
  return null
}

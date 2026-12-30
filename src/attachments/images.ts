import {imageSize} from 'image-size'
import type {Attachment} from '../../shared'
import {imageExtensions,maxEdge,maxImageBytes,maxSourceBytes} from '../../shared/attachments'

export async function readImage(file:File):Promise<Attachment> {
  if(file.size>maxSourceBytes) throw Error('单个文件不能超过 10 MiB。')
  const bytes=new Uint8Array(await file.arrayBuffer())
  let info
  try {info=imageSize(bytes)} catch {throw Error('无法读取图片，请检查文件内容。')}
  const {type,width,height}=info
  if(!type || !imageExtensions.includes(type)) throw Error('请使用 PNG、JPEG、WebP 或 GIF 图片。')
  if(width<1 || height<1 || width*height>32_000_000 || Math.max(width,height)>16384) {
    throw Error('图片尺寸过大或无效，请先缩小图片。')
  }
  let bitmap:ImageBitmap
  try {bitmap=await createImageBitmap(file)} catch {throw Error('图片解码失败，请检查文件是否损坏。')}
  const canvas=document.createElement('canvas')
  try {
    const ctx=canvas.getContext('2d')
    if(!ctx) throw Error('当前浏览器无法处理图片。')
    // Re-encode the rendered frame: no original file metadata is sent.
    for(const edge of [maxEdge,1280,960,640]) {
      const ratio=Math.min(1,edge/Math.max(bitmap.width,bitmap.height))
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio))
      canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
      ctx.fillStyle='#fff'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      const png=type==='png' && edge===maxEdge ? canvas.toDataURL('image/png') : ''
      const limit=Math.floor(maxImageBytes/3)*4
      const dataURL=png && png.length<=limit ? png : canvas.toDataURL('image/jpeg',edge===maxEdge ? .9 : .8)
      if(dataURL.startsWith('data:image/') && dataURL.length<=limit) return {kind:'image',name:file.name,dataURL}
    }
    throw Error('图片过大，请缩小后再试。')
  } finally {
    bitmap.close()
    canvas.width=canvas.height=0
  }
}

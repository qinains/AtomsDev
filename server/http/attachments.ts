import {imageSize} from 'image-size'
import type {Attachment} from '../../shared.js'
import {attachmentError,maxEdge,maxImageBytes} from '../../shared/attachments.js'

export function validAttachments(input:unknown):input is Attachment[] {
  if(!Array.isArray(input) || attachmentError(input)) return false
  for(const item of input) {
    if(item.kind!=='image') continue
    const [prefix,data]=item.dataURL.split(',')
    const bytes=Buffer.from(data,'base64')
    if(!bytes.length || bytes.length>maxImageBytes || bytes.toString('base64')!==data) return false
    const png=prefix==='data:image/png;base64'
    if(png ? bytes[0]!==0x89 : bytes[0]!==0xff) return false
    try {
      const {width,height,type}=imageSize(bytes)
      if(type!==(png?'png':'jpg') || !(width>0 && height>0 && width<=maxEdge && height<=maxEdge)) return false
    } catch {return false}
  }
  return true
}

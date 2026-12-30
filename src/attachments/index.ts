import type {Attachment} from '../../shared'
import {attachmentError,imageExtensions,maxSourceBytes} from '../../shared/attachments'
import {documentExtensions,readDocument} from './documents'
export {attachmentError}

export const accept=[...imageExtensions,...documentExtensions].map(ext=>'.'+ext).join(',')

export async function readAttachment(file:File):Promise<Attachment> {
  if(!file.size) throw Error('文件为空。')
  if(file.size>maxSourceBytes) throw Error('单个文件不能超过 10 MiB。')
  const extension=file.name.slice(file.name.lastIndexOf('.')+1).toLowerCase()
  let parsed:Attachment
  if(imageExtensions.includes(extension)||/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    const {readImage}=await import('./images')
    parsed=await readImage(file)
  } else parsed=await readDocument(file)
  const error=attachmentError([parsed])
  if(error) throw Error(error)
  return parsed
}

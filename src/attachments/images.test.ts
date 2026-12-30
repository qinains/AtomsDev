import test from 'node:test'
import assert from 'node:assert/strict'
import {readImage} from './images.js'
import {attachmentError} from '../../shared/attachments.js'

test('image decoding rejects unexpected content, very large files and extreme dimensions before allocating canvas',async()=>{
  for(const payload of ['<svg/>','photo','%PDF-1.6']) {
    await assert.rejects(readImage(new File([payload],'test.png',{type:'image/png'})),/图片/)
  }
  const header=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  header.writeUInt32BE(50000,16)
  await assert.rejects(readImage(new File([header],'huge.png')),/尺寸/)
  await assert.rejects(readImage(new File([new Uint8Array(11*1024*1024)],'huge.webp')),/10/)
})

test('attachment budget shared by the picker and HTTP endpoint',()=>{
  const text={kind:'text',name:'需求.md',text:'参考'}
  const image={kind:'image',name:'图.jpg',dataURL:'data:image/jpeg;base64,/9j/2Q=='}
  assert.equal(attachmentError([image,image,text,text]),null)
  assert.match(attachmentError([image,image,image])!,/2/)
  assert.match(attachmentError(Array(5).fill(text))!,/4/)
  assert.match(attachmentError(Array(3).fill({...text,text:'字'.repeat(10000)}))!,/24,?000/)
  assert.ok(attachmentError([{...text,name:'../unsafe.txt'}]))
})

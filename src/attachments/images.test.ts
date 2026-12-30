import test from 'node:test'
import assert from 'node:assert/strict'
import {readImage} from './images.js'
import {readAttachment} from './index.js'
import {attachmentError,maxImageBytes,maxSourceBytes} from '../../shared/attachments.js'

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

test('picker routes by MIME or extension without bypassing file and filename validation',async()=>{
  await assert.rejects(readAttachment(new File([], 'empty.md')), /文件为空/)
  await assert.rejects(readAttachment(new File([new Uint8Array(maxSourceBytes+1)],'file.txt')), /10 MiB/)
  await assert.rejects(readAttachment(new File(['hello'], 'notes\\draft.md')), /名称无效/)
  const svg='<svg width="3" height="3" xmlns="http://www.w3.org/2000/svg"></svg>'
  for(const file of [new File([svg],'photo.PNG'),new File([svg],'photo',{type:'image/png'})]) {
    await assert.rejects(readAttachment(file), /请使用 PNG/)
  }
  const name='a'.repeat(236)+'.TXT'
  assert.deepEqual(await readAttachment(new File(['x'],name)),{kind:'text',name,text:'x'})
  await assert.rejects(readAttachment(new File(['x'],'b'+name)), /名称无效/)
})

test('attachment contract checks canonical shape and exact name, character and encoded-size boundaries',()=>{
  const text={kind:'text',name:'n',text:'a'.repeat(12000),truncated:false}
  assert.equal(attachmentError([text,text]),null)
  assert.match(attachmentError([text,text,{...text,text:'a'}])!,/24,000/)
  for(const name of [null,'   ','n\u007f']) assert.match(attachmentError([{...text,name}])!,/名称无效/)
  assert.match(attachmentError([{...text,text:123}])!,/文档内容/)
  assert.match(attachmentError([{...text,kind:'binary'}])!,/不支持/)
  const dataURL='data:image/jpeg;base64,'+Buffer.alloc(maxImageBytes).toString('base64')
  const image={kind:'image',name:'photo.jpg',dataURL}
  assert.equal(attachmentError([image]),null)
  for(const invalid of [{...image,extra:true},{...image,dataURL:null},{...image,dataURL:dataURL.slice(0,-1)+'AA'},
    {...image,dataURL:'data:image/png;base64,abc==='}]) {
    assert.match(attachmentError([invalid])!,/图片格式或大小/)
  }
})

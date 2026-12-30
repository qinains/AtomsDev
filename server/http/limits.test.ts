import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {RunLimits} from './limits.js'

const options={hourly:4,daily:8,concurrent:4,perClient:1,minute:2}

test('retry delay rounds up to whole seconds and refused attempts do not shift the rolling window',()=>{
  const limits=new RunLimits(options)
  limits.reserve('A',0)!()
  limits.reserve('A',10000)!()
  assert.deepEqual(limits.tryReserve('A',42999),{reason:'minute',retryAfter:18})
  assert.deepEqual(limits.tryReserve('A',59999),{reason:'minute',retryAfter:1})
  limits.reserve('A',60000)!()
  limits.reserve('A',70000)!()
  // Both minute and hour caps are full. The hour cap clears last.
  assert.deepEqual(limits.tryReserve('A',70000),{reason:'hour',retryAfter:3530})
  limits.reserve('A',3600000)!()
})

test('overlapping client and site quotas use the latest expiry even after a limit reduction',t=>{
  const dir=mkdtempSync(join(tmpdir(),'atoms-rate-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'quota.json')
  const limits=new RunLimits({...options,file})
  limits.reserve('B',0)!()
  limits.reserve('C',10000)!()
  limits.reserve('A',86390000)!()
  const restarted=new RunLimits({...options,file,daily:2,hourly:1})
  assert.deepEqual(restarted.tryReserve('B',86390000),{reason:'day',retryAfter:20})
  assert.deepEqual(restarted.tryReserve('A',86390000),{reason:'hour',retryAfter:3600})
  restarted.reserve('B',86410000)!()
})

test('rolling minute and hour survive clock boundaries, refused calls do not spend quota',()=>{
  const limits=new RunLimits(options)
  const release=limits.reserve('A',3599990)!
  assert.ok(release)
  assert.equal(limits.reserve('A',3599991),null)
  limits.reserve('B',3599992)!()
  release()
  release()
  limits.reserve('A',3600000)!()
  assert.equal(limits.reserve('A',3600001),null)
  limits.reserve('A',3659990)!()
  limits.reserve('A',3660000)!()
  assert.equal(limits.reserve('A',3800000),null)
  limits.reserve('A',7200000)!()
})

test('IPv6 addresses in one /64 share a client budget',()=>{
  const limits=new RunLimits(options)
  const release=limits.reserve('2001:db8:0:1::1')!
  assert.equal(limits.reserve('2001:0db8:0000:0001:0011::2'),null)
  assert.ok(limits.reserve('2001:db8:0:2::1'))
  release()
})

test('older releases cannot free a reused client slot after out-of-order completion',()=>{
  const limits=new RunLimits({...options,perClient:2,minute:4})
  const first=limits.reserve('A',0)!,second=limits.reserve('A',0)!
  second()
  const third=limits.reserve('A',0)!
  second()
  assert.deepEqual(limits.tryReserve('A',0),{reason:'client'})
  first()
  third()
  const fresh=limits.reserve('A',3600000)!,next=limits.reserve('A',3600000)!
  first()
  assert.deepEqual(limits.tryReserve('A',3600000),{reason:'client'})
  fresh()
  next()
})

test('compressed IPv6 leases remain counted until each concurrent job releases its own slot',()=>{
  const limits=new RunLimits({...options,perClient:2,minute:4})
  const first=limits.reserve('::1')!
  const second=limits.reserve('0:0:0:0:0:0:0:2')!
  first()
  first()
  assert.ok(limits.reserve('::3'))
  assert.equal(limits.reserve('::4'),null)
  second()
  assert.ok(limits.reserve('::4'))
})

test('restart retains rolling quota but no active leases, and no plain client address is saved',t=>{
  const dir=mkdtempSync(join(tmpdir(),'atoms-rate-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'quota.json')
  const config={...options,daily:2,file}
  const a='192.0.2.48'
  new RunLimits(config).reserve(a,1000)!()
  const restarted=new RunLimits(config)
  restarted.reserve(a,1001)!()
  assert.ok(!readFileSync(file,'utf8').includes(a))
  assert.equal(new RunLimits(config).reserve('b',2000),null)
  assert.ok(new RunLimits(config).reserve('b',86401000))
  writeFileSync(file,'bad')
  assert.throws(()=>new RunLimits(config))
  writeFileSync(file,JSON.stringify([{at:123,key:'not-a-digest'}]))
  assert.throws(()=>new RunLimits(config),/Invalid quota ledger/)
})

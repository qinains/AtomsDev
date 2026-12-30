import assert from 'node:assert/strict'
import {after, before, test} from 'node:test'
import {chromium} from 'playwright'
import {productCases} from './product.mjs'

let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function exercise(id,body) {
  const task=productCases.find(item=>item.id===id)
  const page=await browser.newPage({serviceWorkers:'block'})
  page.setDefaultTimeout(750)
  await page.route('**/*',route=>route.abort())
  const frame=page.frameLocator('iframe')
  let reloads=0
  async function mount(saved={}) {
    const source='<script>const localStorage='+JSON.stringify(saved)+'</script>'+body
    await page.setContent('<iframe sandbox="allow-scripts" height="800" width="'+(task.width??1100)+
      '" srcdoc="'+source.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"></iframe>')
  }
  try {
    await mount()
    await task.verify(frame,{reload:async()=>{
      const saved=await frame.locator('body').evaluate(()=>({...localStorage}))
      reloads++
      await mount(saved)
    }})
    return reloads
  } finally {await page.close()}
}

const timer=`<div role="timer" id="clock">01:00</div>
  <button id="toggle">开始</button><button id="reset">重置</button>
  <script>
    let remaining=60,job
    const display=()=>clock.textContent=remaining===60?'01:00':'00:'+String(remaining).padStart(2,'0')
    function pause(){clearInterval(job);job=null;toggle.textContent='继续'}
    toggle.onclick=()=>{
      if(job) return pause()
      toggle.textContent='暂停'
      job=setInterval(()=>{remaining--;display()},1000)
    }
    reset.onclick=()=>{pause();remaining=60;display();toggle.textContent='开始'}
  </script>`

test('meditation checks a running, pausable mobile timer rather than static copy or overflowing desktop UI',async()=>{
  assert.equal(productCases.find(item=>item.id==='meditation').width,390)
  await exercise('meditation',timer)
  await assert.rejects(exercise('meditation',timer+'<div style="width:650px">冥想</div>'),/横向/)
  await assert.rejects(exercise('meditation',timer.replace('remaining--','remaining-=0')+'<p>00:59 00:58</p>'),/倒计时/)
  await assert.rejects(exercise('meditation',timer.replace('clearInterval(job)','void 0')),/暂停/)
})

const ledger=`
  <button id="plus">收入</button><button id="minus">支出</button>
  <input type="number" step="0.01" id="amount" aria-label="金额">
  <input id="note" aria-label="备注"><button id="save">记一笔</button>
  <output id="income-total"></output><output id="expense-total"></output><output id="balance"></output>
  <ul id="records"></ul>
  <script>
    let sign=1
    const entries=JSON.parse(localStorage.entries||'[]')
    plus.onclick=()=>sign=1
    minus.onclick=()=>sign=-1
    save.onclick=()=>{entries.push([note.value,sign*Math.round(amount.value*100)]);render()}
    function render() {
      records.replaceChildren()
      let income=0,expense=0
      entries.forEach(([text,value],i)=>{
        if(value>0)income+=value;else expense-=value
        const row=document.createElement('li')
        row.textContent=text+' '+(value/100).toFixed(2)
        const remove=document.createElement('button')
        remove.textContent='删除'
        remove.onclick=()=>{entries.splice(i,1);render()}
        row.append(remove);records.append(row)
      })
      document.getElementById('income-total').textContent=(income/100).toFixed(2)
      document.getElementById('expense-total').textContent=(expense/100).toFixed(2)
      document.getElementById('balance').textContent=((income-expense)/100).toFixed(2)
      localStorage.entries=JSON.stringify(entries)
    }
    render()
  </script>`

test('ledger verifies exact cents, individual deletion and persistence across fresh iframe documents',async()=>{
  assert.ok(await exercise('ledger',ledger)>=2)
  await assert.rejects(exercise('ledger',ledger.replace('income-expense','income+expense')),/余额/)
  await assert.rejects(exercise('ledger',ledger.replace('entries.splice(i,1)','entries.length=0')),/记录/)
  await assert.rejects(exercise('ledger',ledger.replace('localStorage.entries=JSON.stringify(entries)','')),/记录/)
})

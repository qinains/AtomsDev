import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

test('CLI is free by default, will not overwrite a baseline, and offline comparisons distinguish regression from a broken sample',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'atoms-eval-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const cli=(...args)=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),resolve('scripts/eval/cli.mjs'),...args],
    {cwd,encoding:'utf8',env:{PATH:process.env.PATH}})
  assert.match(cli().stdout,/No paid calls/)
  assert.match(cli('--save-candidates').stdout,/No paid calls/)
  assert.match(cli('--suite','product').stdout,/15 agent tasks/)
  assert.match(cli('--suite','context','--repeat','3').stdout,/3 agent tasks/)
  assert.match(cli('--suite','product','--case','memory').stdout,/10 agent tasks/)
  assert.match(cli('--suite','product','--repair').stdout,/21 agent tasks/)
  assert.match(cli('--suite','product','--live','--out','large','--max-tasks','14').stderr,/exceeds/)
  assert.match(cli('--suite','product','--case','unregistered').stderr,/Unknown case/)
  assert.match(cli('--suite','invalid').stderr,/Unknown suite/)
  assert.match(cli('--live','--repeat','6','--out','large').stderr,/1\.\.5/)
  assert.match(cli('--live','--out','../invalid').stderr,/report name/)
  const dir=join(cwd,'.local/evals')
  mkdirSync(dir,{recursive:true})
  for (const status of ['pass','fail','error']) {
    writeFileSync(join(dir,status+'.json'),JSON.stringify({
      model:'fixture',provider:'demo',suite:'v1',repeats:1,
      runs:[{id:'one',trial:1,status,repairs:0,input:12,output:34,ms:100}],
    }))
  }
  assert.match(cli('--live','--out','pass').stderr,/already exists/)
  assert.match(cli('compare','pass','fail','--live').stderr,/Usage/)
  assert.equal(cli('compare','pass','pass').status,0)
  assert.equal(cli('compare','pass','fail').status,1)
  assert.equal(cli('compare','pass','error').status,2)
})

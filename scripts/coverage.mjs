import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import libCoverage from 'istanbul-lib-coverage'
import libReport from 'istanbul-lib-report'
import instrument from 'istanbul-lib-instrument'
import reports from 'istanbul-reports'

const threshold = 95
const report = resolve('.local/coverage')
mkdirSync(report, { recursive: true })
const work = mkdtempSync(resolve('.local/coverage-run-'))
const raw = join(work, 'raw')
const map = libCoverage.createCoverageMap()
const env = { ...process.env, DEEPSEEK_API_KEY: '', NODE_OPTIONS: '', ATOMS_COVERAGE_DIR: raw }

function run(args, collect = true) {
  const options = collect ? '--import=' + pathToFileURL(resolve('scripts/coverage-hook.mjs')) : ''
  const child = spawnSync(process.execPath, args, {
    cwd: work, stdio: 'inherit', env: { ...env, NODE_OPTIONS: options },
  })
  if (child.error) throw child.error
  if (child.status !== 0) throw Error('Coverage step failed: ' + args.join(' '))
}

function prepare() {
  mkdirSync(raw)
  cpSync('deploy/providers.deepseek.json', join(work, 'deploy/providers.deepseek.json'))
  for (const dir of ['server', 'src', 'shared', 'shared.ts', 'scripts', 'public', 'index.html', 'package.json', 'tsconfig.json', 'vite.config.ts']) {
    cpSync(dir, join(work, dir), { recursive: true })
  }
  symlinkSync(resolve('templates'), join(work, 'templates'), 'dir')
  // Instrument before transpilation, and include zero counters for unloaded files.
  for (const path of globSync(['{server,shared,src}/**/*.{js,ts,tsx}', 'shared.ts'])) {
    if (/\.(test|d)\.tsx?$/.test(path)) continue
    const ins = instrument.createInstrumenter({
      esModules: true, parserPlugins: path.endsWith('tsx') ? ['typescript', 'jsx'] : ['typescript'],
      coverageGlobalScope: 'globalThis', coverageGlobalScopeFunc: false, compact: false,
    })
    // The preview imports this expression as raw text, not an ES module.
    const driver = path.endsWith('goal-driver.js')
    const source = readFileSync(path, 'utf8')
    const code = ins.instrumentSync(driver ? 'const driver = ' + source : source, resolve(path))
    map.addFileCoverage(structuredClone(ins.lastFileCoverage()))
    writeFileSync(join(work, path), driver ? '(()=>{'+code+'\nreturn driver})()' : code)
  }
}

function summarize() {
  for (const filename of readdirSync(raw)) {
    const data = JSON.parse(readFileSync(join(raw, filename), 'utf8'))
    for (const [file, counters] of Object.entries(data)) {
      const row = map.fileCoverageFor(file)
      row.merge(libCoverage.createFileCoverage({ ...row.data, ...counters }))
    }
  }
  const context = libReport.createContext({ dir: report, coverageMap: map })
  for (const kind of ['text', 'html', 'json', 'json-summary']) reports.create(kind).execute(context)
  const summary = map.getCoverageSummary()
  const rows = ['### Source coverage (minimum '+threshold+'% each)', '', '| Metric | Covered | Rate |', '|---|---:|---:|']
  for (const key of ['lines', 'statements', 'functions', 'branches']) {
    const { covered, total, pct } = summary[key]
    rows.push('| '+key+' | '+covered+'/'+total+' | '+pct+'% |')
    if (!total || pct < threshold) process.exitCode = 1
  }
  console.log(rows.join('\n'), '\nReport: .local/coverage/index.html')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, rows.join('\n')+'\n')
}

try {
  prepare()
  run(['--import', 'tsx', '--test', 'server/**/*.test.ts', 'src/**/*.test.ts'])
  run([resolve('node_modules/vite/bin/vite.js'), 'build'], false)
  run(['--import', 'tsx', 'scripts/e2e.ts'])
  summarize()
} finally {
  rmSync(work, { recursive: true, force: true })
}

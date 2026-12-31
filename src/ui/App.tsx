import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight, ArrowUpRight, Boxes, Check, ChevronDown, ChevronLeft,
  CircleHelp, Clock3, CodeXml, Download, FileCode2, FolderOpen, History, Layers3, Loader,
  MessageSquareText, PencilLine, Plus, Search, Share2, Smartphone, Target, Trash2,
} from 'lucide-react'
import type { AppProps, Project, Version } from '../contract'
import type { Entry } from '../store'
import { pluginCommand } from '../workflow-plugins'
import { Preview, downloadProject, renderers } from '../preview'
import { DashboardArt, FocusArt, Mark, Sculpture, TravelArt } from './Art'
import { pendingPlanHint, Workspace } from './Workspace'
import { Composer } from './Composer'
import { versionsOf, when } from './projectInfo'
import { totalUsage } from './usage'
import { maxRules, readRules } from '../../shared/rules'
import { operations, outcomes, stages } from '../../shared/trace'
import { goalExample, goalLimit, resumeNotice, targetOptions } from './composerPlugins'
import { Overlay } from './Overlay'
import { SharePanel } from './SharePanel'
import '@fontsource-variable/manrope'
import './styles.css'
import './composer.css'
import './home.css'

type Modal =
  | { kind: 'search' | 'help' | 'history' | 'context' | 'share' }
  | { kind: 'rename' | 'remove'; item: Project }

type Show = (dialog: Modal) => void

const examples = [
  { title: '个人财务仪表盘', type: '数据看板', Art: DashboardArt, prompt: '制作一款名为 Folio 的个人财务仪表盘。采用松绿色和浅奶油色的卡片布局，展示余额、收支趋势图和按日消费柱状图。预填一些示例数据，支持添加和删除收支、筛选月份，自动在本地保存。' },
  { title: '沉浸式番茄钟', type: '效率工具', Art: FocusArt, prompt: '帮我制作一个沉浸式番茄钟，薰衣草紫和粉色渐变山峦背景，半透明玻璃质感圆形倒计时，白色大数字。支持开始、暂停和重置，切换 25 分钟专注和 5 分钟休息模式，记录今日完成次数。' },
  { title: '山野旅行手记', type: '个人网站', Art: TravelArt, prompt: '制作一个名为 Wander 的旅行手记网站，用内联 SVG 绘制夕阳下的橘色群山，首屏为巨大的衬线斜体标题，下方是按目的地筛选的手记卡片。内置几篇示例游记，点击可阅读详情，支持创建和收藏游记。' },
]

function ProjectStatus({item,last}:{item:Entry;last?:Version}) {
  const {budget,goalJob,proposal,runId}=item
  const deadline=budget?.expiresAt
  const [expired,expire]=useState(()=>Boolean(deadline && deadline<=Date.now()))
  useEffect(()=>{
    if(!deadline || expired) return
    const timer=setTimeout(()=>expire(true),Math.max(0,deadline-Date.now()))
    return ()=>clearTimeout(timer)
  },[deadline,expired])
  const label=budget
    ? runId?'待接回任务':budget.invalid?'断点已失效':expired?'断点已过期':'断点可续'
    : goalJob?.suggestion?'待确认目标'
    : goalJob?.paused?'目标已暂停'
    : runId || goalJob?'待接回任务'
    : proposal?'待确认计划'
    : item.pendingReview?'待复验'
    : last?.regression?.findings?.some(f=>f.status==='fail')?'历史功能未通过'
    : last?.goal?.phase==='review'?'待人工确认'
    : last?.goal?.phase==='incomplete' || last?.regression && !last.regression.findings?'验收未完成':null
  if(!label) return null
  return <span className="project-status">
    {budget?<Clock3 size={14}/>:<Target size={14}/>}
    {label}
    {budget && !budget.invalid && !expired && !runId &&
      <time>{new Date(budget.expiresAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} 到期</time>}
  </span>
}

type Example = typeof examples[number]

function Intro({app, show}: {app: AppProps; show: Show}) {
  const hasProjects = Boolean(app.projects.length)
  const [tab, select] = useState(hasProjects ? 'recent' : 'ideas')
  const [all, expand] = useState(false)
  const recent = hasProjects && tab === 'recent'
  const [example,offer]=useState<Example>()
  const lastRandom=useRef('')
  const locked=Boolean(pluginCommand(app.draft))
  const append=example?app.draft+'\n\n'+example.prompt:''
  useEffect(()=>{
    if(lastRandom.current!==app.draft) lastRandom.current=''
  },[app.draft])
  const fill=(text:string)=>{
    app.setDraft(text)
    if(example) {
      offer(undefined)
      requestAnimationFrame(()=>document.getElementById('idea')?.focus())
    } else document.getElementById('idea')?.focus()
  }
  const choose=(item:Example,random=false)=>{
    // Consecutive random picks may cycle only while the generated text is untouched.
    if(app.draft && !(random && lastRandom.current===app.draft)) return offer(item)
    lastRandom.current=random?item.prompt:''
    fill(item.prompt)
  }
  return <main className="landing">
    <section className="intro" aria-labelledby="home-heading">
      <div className="pitch">
        <Sculpture/>
        <h1 id="home-heading">把想法变成应用<span>。</span></h1>
        <p>描述你的想法，AI 将自主规划、编写代码并实时预览。</p>
      </div>
      <Composer app={app} />
      {app.mode==='build' && !app.run && !app.draft && !app.attachments.length &&
        <div className="home-trial">
          <button type="button" aria-describedby="trial-hint" onClick={()=>{
            app.setMode('goal')
            fill(goalExample(app.target))
          }}><Target size={16}/>体验自动验收<ArrowRight size={14}/></button>
          <small id="trial-hint">填入计数器示例，不自动发送</small>
        </div>}
    </section>
    <section className="shelf">
      <div className="shelf-heading">
        {hasProjects && <button className={recent?'active':''} onClick={()=>select('recent')}>最近项目</button>}
        <button className={!recent?'active':''} onClick={()=>select('ideas')}>灵感示例</button>
        {!recent && <button className="text-button quiet shelf-action" disabled={locked || Boolean(app.run)} onClick={()=>{
          const next = examples.filter(item=>item.prompt!==app.draft)
          choose(next[Math.floor(Math.random()*next.length)],true)
        }}><Boxes size={16}/>随机试试</button>}
        {recent && app.projects.length > 6 && <button className="text-button quiet shelf-action" onClick={()=>expand(!all)}>{all?'收起':'查看全部'}<ArrowRight size={15}/></button>}
      </div>
      {!recent && locked && <p className="example-lock">正在编辑插件命令，清空输入框后可使用示例。</p>}
      <div className="cards">
        {!recent ? examples.map(item=>
          <button key={item.title} className="idea-card" disabled={locked || Boolean(app.run)} onClick={()=>choose(item)}>
            <div className="thumbnail"><item.Art/></div>
            <div className="legend"><span>{item.title}</span><small>{item.type}</small><ArrowUpRight size={17}/></div>
          </button>) :
          app.projects.slice(0,all?undefined:6).map(item=>{
            const last = item.versions.find(version=>version.id===item.currentId)
            return <article className="project-card" key={item.id}>
              <button className="idea-card" onClick={()=>app.open(item.id)}>
                <div className="thumbnail">
                  {last ? <div className="project-shot" inert><Preview projectId={item.id} files={last.files} thumbnail title={item.name}/></div> : <FileCode2 size={32}/>}
                </div>
                <ProjectStatus item={item} last={last}/>
                <span className="project-name">{item.name}</span>
                <small>{when(item.updatedAt)}</small>
              </button>
              <div className="project-actions">
                <button className="icon" title="重命名项目" onClick={()=>show({kind:'rename',item})}><PencilLine/></button>
                <button className="icon remove" title="删除项目" onClick={()=>show({kind:'remove',item})}><Trash2/></button>
              </div>
            </article>
          })}
      </div>
    </section>
    {example && <Overlay title="如何使用示例？" close={()=>offer(undefined)}>
      <div className="example-preview">
        <strong>{example.title}</strong>
        <p>{example.prompt}</p>
        <small>{append.length>4000?'追加后超过 4,000 字，请先精简草稿。':'可追加到原文末尾，或用示例替换现有草稿。'}</small>
        <div className="buttons">
          <button className="text-button" onClick={()=>offer(undefined)}>取消</button>
          <button className="secondary" onClick={()=>fill(example.prompt)}>替换草稿</button>
          <button className="primary" disabled={append.length>4000} onClick={()=>fill(append)}>追加示例</button>
        </div>
      </div>
    </Overlay>}
  </main>
}

function Header({app, show}:{app:AppProps; show:Show}) {
  const { project, current, run } = app
  const [busy, setBusy] = useState(false)
  async function save(version:Version,name:string) {
    setBusy(true)
    try { await downloadProject(version.files,name) }
    catch { window.alert('下载失败，请稍后重试。') }
    finally { setBusy(false) }
  }
  return <header className="top">
    <button className="wordmark" disabled={Boolean(run)} onClick={app.home} title="返回首页">
      {project && <ChevronLeft size={17}/>}
      <Mark/><span>AtomsDev</span>
    </button>
    {project && <>
      <span className="divider">/</span>
      <button title="重命名项目" className="project-title" disabled={Boolean(run)} onClick={()=>show({kind:'rename',item:project})}>
        <span>{project.name}</span><PencilLine size={14}/>
      </button>
    </>}
    <div className="nav-actions">
      {project ? <>
        <button title="上下文" className="text-button" onClick={()=>show({kind:'context'})}><Layers3/><span>上下文</span></button>
        <button title="历史版本" className="text-button" onClick={()=>show({kind:'history'})}><History/><span>历史版本</span></button>
        <button title="下载源码" disabled={!current || busy} className="primary dark"
          onClick={current?()=>save(current,project.name):undefined}>{busy?<Loader className="spin"/>:<Download/>}<span>下载源码</span></button>
        <button title="分享" aria-label="分享" disabled={!current || Boolean(run)} className="primary share-trigger" onClick={()=>show({kind:'share'})}><Share2/><span>分享</span></button>
      </> : <>
        <button className="search-trigger" onClick={()=>show({kind:'search'})} title="查找项目"><Search size={16}/><span>查找项目</span><kbd>{/Mac/i.test(navigator.platform)?'⌘ K':'Ctrl K'}</kbd></button>
        <button className="icon" onClick={()=>show({kind:'help'})} title="使用帮助"><CircleHelp/></button>
      </>}
    </div>
  </header>
}

type Memory = {
  turns: {id:number; request:string; reply:string}[]
  keep: number[]
  note: string
}

function WorkingMemory({state}: {state:unknown}) {
  if (!state || typeof state!=='object') return null
  const {turns, keep, note} = state as Memory
  if (!Array.isArray(turns) || !Array.isArray(keep) || !turns.length) return null
  const active = new Set(keep)
  const rules = readRules((state as {rules?:unknown}).rules, turns.at(-1)!.id)
  return <>
    <h3>项目记忆</h3>
    <details className="audit">
      <summary>项目规则 · {rules.length} / {maxRules}</summary>
      <p>需求里单独写一行「记住：会员折扣=九折」固定或替换规则，「忘记：会员折扣」移除。AI 摘录不能覆盖固定规则。</p>
      {rules.map(rule=><div key={rule.key}>
        <strong>{rule.key} · {rule.pinned?'手动固定':'AI 摘录'}{rule.turn?' · #'+rule.turn:''}</strong>
        <p>{rule.value}</p>
      </div>)}
    </details>
    <div className="memory-note">
      {typeof note==='string' && note && <p>{note}</p>}
      <div className="turn-segments" aria-hidden="true">
        {turns.map(turn=><span className={active.has(turn.id)?'kept':''} key={turn.id}/>)}
      </div>
      <details>
        <summary>已保留 {active.size} 轮 · 已折叠 {turns.length-active.size} 轮 <ChevronLeft size={14}/></summary>
        {turns.map(turn=><div key={turn.id}>
          <strong>#{turn.id} · {active.has(turn.id)?'保留':'折叠'}</strong>
          <p>{String(turn.request)}</p>
        </div>)}
      </details>
    </div>
  </>
}

function Extensions({app}:{app:AppProps}) {
  const {target}=app
  const tools=app.tools.filter(tool=>!tool.plugin || target==='web' || target==='app' || tool.tsx?.includes(target))
  const active=app.providers?.find(p=>p.id===app.providerId)
  return <details className="extensions" onToggle={e=>{
    if (e.currentTarget.open) e.currentTarget.scrollIntoView({block:'nearest'})
  }}>
    <summary>
      <Boxes size={17}/><span>扩展能力</span>
      <small>{tools.length} 个工具</small><ChevronDown size={16}/>
    </summary>
    <dl>
      {active && <div><dt>配置</dt><dd>{active.label}</dd></div>}
      <div><dt>模型</dt><dd>{app.model}</dd></div>
      <div><dt>创建类型</dt><dd>{targetOptions[app.target]?.label}</dd></div>
      <div><dt>渲染器</dt><dd>{renderers.map(renderer=><code key={renderer.id}>{renderer.id}</code>)}</dd></div>
    </dl>
    <ul aria-label="已注册工具">
      {tools.map(tool=><li key={tool.name}>
        <code>{tool.name}</code>
        <small className={tool.plugin?'plugin':''}>{tool.plugin?'扩展':'内置'}</small>
        <span>{tool.label}</span>
      </li>)}
    </ul>
    {!tools.length && <p>暂无工具注册信息。</p>}
    <a href="https://github.com/qinains/AtomsDev/blob/main/docs/plugins.md" target="_blank" rel="noopener noreferrer">插件开发指南<ArrowUpRight size={14}/></a>
  </details>
}

function Context({app}:{app:AppProps}) {
  const versions = versionsOf(app.project)
  const pending=app.run??app.budget
  const usage=totalUsage(pending?.events??app.current?.events)
  const trace=(pending?.events??app.current?.events??[]).filter(event=>event.type==='trace')
  const actions = [...versions.map(v=>v.events),...(pending?[pending.events]:[])]
    .flatMap((rows,i)=>rows.flatMap(row=>row.type==='context'?[{...row,version:i+1}]:[])).reverse()
  return <section className="context-report">
    <p>智能体最多可检索 64 轮，超长时提前裁剪。选中项和摘要用于下一轮，不影响本机保存的版本记录。</p>
    <WorkingMemory state={app.current?.state}/>
    <h3>{pending?'本次构建':'当前版本'} · Token 用量</h3>
    {usage ? <dl>
      <div><dt>累计输入</dt><dd>{usage.input.toLocaleString()}</dd></div>
      {usage.cached!=null && <div><dt>其中命中缓存</dt><dd>{usage.cached.toLocaleString()}</dd></div>}
      <div><dt>累计输出</dt><dd>{usage.output.toLocaleString()}</dd></div>
      <div><dt>模型调用</dt><dd>{usage.calls}</dd></div>
    </dl> : <p>暂无模型用量报告。</p>}
    {!!trace.length && <details className="audit">
      <summary>执行追踪 · {trace.length} 条</summary>
      <p>按执行顺序记录各阶段耗时。工具完成不代表应用功能通过。</p>
      {trace.map((span,i)=><div key={i}>
        <strong>{stages[span.stage]} #{span.step} · {operations[span.operation]}</strong>
        <p>{outcomes[span.outcome]} · {span.ms} ms{span.tokens && ' · 输入 '+span.tokens.input+' / 输出 '+span.tokens.output}</p>
      </div>)}
    </details>}
    <h3>上下文操作记录</h3>
    {!actions.length && <p>暂无上下文操作。多轮修改时，智能体按需整理工作上下文。</p>}
    {actions.map((action,i)=><div className="context-line" key={i}>
      <strong>{action.version>versions.length?'本次构建':'V'+action.version} · {action.action}</strong>
      <p>{action.detail}</p>
    </div>)}
    <Extensions app={app}/>
  </section>
}

function Popup({modal,app,close}:{modal:Modal;app:AppProps;close:()=>void}) {
  const [value,setValue] = useState(modal.kind==='rename'?modal.item.name:'')
  if (modal.kind==='help') return <Overlay title="使用 AtomsDev" close={close}>
    <div className="help">
      <h3><MessageSquareText/>用一句话开始</h3>
      <p>输入你想要的功能、页面和风格，或点击灵感示例填入需求。按 Enter 开始构建，Shift + Enter 换行。</p>
      <p>从「+」菜单添加模板、主题或附件。也可以拖放文件或粘贴图片。最多 4 份，含 2 张图片，每份不超过 10 MiB。单份文档最多保留 12,000 字符，合计不超过 24,000 字符。发送前点击附件核对内容。</p>
      <h3><Target/>按目标自动验收</h3>
      <p>打开「+ → 目标」，用一句话描述想法，点「开始」。已有草稿会自动带入，取消不会改动原稿。也可在主输入框发送「/goal 做个读书打卡页」。</p>
      <p>AI 会拟定验收标准。需求不清晰时，先核对建议，再点「确认并构建」。也可选「修改建议」或「保留原需求」，编辑后重新发送。{goalLimit}，包括拟定标准、构建和必要时修复一次。{resumeNotice}</p>
      <p>构建和修复后会在隔离浏览器中自动验收。展开验收项可查看操作、初验和复验结果。无法判断的项目标为待确认，请自行验证；浏览器检查不能代替真机测试。</p>
      <h3><Layers3/>预览并持续修改</h3>
      <p>达到单轮预算上限时，如有断点，可在 15 分钟内选择「从断点继续」。暂停期间刷新不会消耗额度或创建版本。断点过期后，点「放弃断点」可编辑原需求，再从头构建。</p>
      <p>在右侧操作生成的应用，通过对话继续调整。每次成功构建会保存一个版本，可随时恢复、下载源码。</p>
      <p>切到「代码」，在「目录」中选择文件。「格式化」只调整显示与复制内容，关闭即可查看原文，不影响运行和下载。点「隐藏文件」可查看以点开头的项目配置文件。</p>
      {renderers.some(r=>r.id==='react') && <>
        <h3><CodeXml/>创建网页</h3>
        <p>默认直接生成网页。需要展示网站或 React 工程时，在首页选择「网页」，打开「+ → 高级设置」。React 工程包含 Vite、Tailwind 和 shadcn/ui 风格组件。</p>
      </>}
      {renderers.some(r=>r.id==='expo') && <>
        <h3><Smartphone/>创建手机应用</h3>
        <p>首页选择「手机应用」，即可在手机边框内交互预览。这里展示的是网页版，不是真机模拟器。下载源码可获得 Expo 工程和离线预览。</p>
      </>}
      <h3><FolderOpen/>项目保存在本机</h3>
      <p>项目与版本保存在当前浏览器。清理浏览数据会丢失记录，请及时下载。生成时需求和相关代码会发送给模型，请勿输入敏感信息。</p>
      <h3><Share2/>分享应用快照</h3>
      <p>分享链接有效期 14 天。「隐藏顶部栏」只调整外观。要限制访问，请在创建前勾选「需要访问码」，将链接和访问码分开发送。已发布的链接需先撤销再更改访问方式。</p>
      <p>访客可以获取应用名称和源码，不含对话与本机运行数据。撤销无法收回已复制的内容。请在清除浏览器数据前撤销不需要的链接。</p>
      <Extensions app={app}/>
    </div>
  </Overlay>
  if (modal.kind==='share') return <Overlay title="分享应用" close={close}><SharePanel app={app}/></Overlay>
  if (modal.kind==='history') {
    const versions = versionsOf(app.project)
    return <Overlay title="历史版本" close={close}>
      <p>{app.budget?'请先从断点继续或放弃断点，再恢复版本。':app.proposal && versions.length>1?pendingPlanHint:versions.length?'恢复将创建一份新版本，保留已有的所有修改记录。':'首次构建成功后即可查看历史版本。'}</p>
      {[...versions].reverse().map((v,i)=><div className="version-item" key={v.id}>
        <div><strong>V{versions.length-i}</strong><small>{when(v.createdAt)}</small><p>{v.prompt}</p></div>
        {app.current?.id===v.id?<span className="current"><Check size={14}/>当前</span>:
        <button className="secondary" disabled={Boolean(app.run || app.budget || app.pausedGoal || app.proposal)}
          title={app.proposal?pendingPlanHint:undefined} onClick={()=>{app.restore(v.id); close()}}>恢复</button>}
      </div>)}
    </Overlay>
  }
  if (modal.kind==='search') {
    const matches = app.projects.filter(p=>p.name.toLowerCase().includes(value.trim().toLowerCase()))
    return <Overlay title="查找项目" close={close}>
      <form onSubmit={e=>{e.preventDefault(); if(matches[0]) {app.open(matches[0].id); close()}}}>
        <input aria-label="搜索项目" value={value} onChange={e=>setValue(e.target.value)} placeholder="输入项目名称…"/>
      </form>
      {matches.map(p=><button key={p.id} className="match" onClick={()=>{app.open(p.id);close()}}><Clock3 size={16}/><span>{p.name}</span><small>{when(p.updatedAt)}</small></button>)}
      {!matches.length && <p>{app.projects.length?'没有找到匹配的项目。':'当前浏览器还没有项目。'}</p>}
      <button className="match" onClick={()=>{
        close()
        // Move focus after the modal releases its focus trap and restores the trigger.
        requestAnimationFrame(()=>document.getElementById('idea')?.focus())
      }}><Plus size={16}/>新建项目</button>
    </Overlay>
  }
  if (modal.kind==='rename' || modal.kind==='remove') {
    const rename = modal.kind==='rename'
    return <Overlay title={rename?'重命名项目':'删除项目？'} close={close}>
      <form onSubmit={e=>{
        e.preventDefault()
        if(rename) app.rename(modal.item.id,value.trim())
        else app.remove(modal.item.id)
        close()
      }}>
        {rename ? <input aria-label="项目名称" value={value} maxLength={80} onChange={e=>setValue(e.target.value)}/> :
          <p>「{modal.item.name}」的所有版本都会被删除，且无法恢复。若有分享链接，删除时会尝试撤销；未撤销的链接将在到期后失效。</p>}
        <div className="buttons">
          <button type="button" className="secondary" onClick={close}>取消</button>
          <button className={'primary '+(rename?'dark':'danger')} disabled={rename&&!value.trim()}>{rename?'保存':'确认删除'}</button>
        </div>
      </form>
    </Overlay>
  }
  return <Overlay title="工作上下文" close={close}><Context app={app}/></Overlay>
}

export default function App(app:AppProps) {
  const [modal, show] = useState<Modal|null>(null)
  useEffect(()=>{
    show(null)
    function shortcuts(e:KeyboardEvent) {
      if(!app.project && !document.querySelector('dialog[open]') && (e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='k') {
        e.preventDefault()
        show({kind:'search'})
      }
    }
    window.addEventListener('keydown',shortcuts)
    return ()=>window.removeEventListener('keydown',shortcuts)
  },[app.project?.id])
  return <div className={app.project?'studio':'home'}>
    <Header app={app} show={show}/>
    {app.project ? <Workspace key={app.project.id} app={app} inspect={()=>show({kind:'context'})}/> : <Intro app={app} show={show}/>}
    {modal && <Popup modal={modal} app={app} close={()=>show(null)}/>}
  </div>
}

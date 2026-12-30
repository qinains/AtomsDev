import { ClipboardList, CodeXml, Globe2, Hammer, LayoutTemplate, Palette, PanelsTopLeft, Paperclip, Puzzle, SlidersHorizontal, Smartphone, Target } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { AppProps } from '../contract'

export const targetOptions: Record<AppProps['target'],{
  label:string; icon:LucideIcon; description:string; hint:string
}> = {
  app:{label:'通用网页',icon:PanelsTopLeft,description:'默认选项，适合工具、表单和看板。',hint:'描述你想做的网页、功能和风格…'},
  web:{label:'展示网站',icon:Globe2,description:'适合产品介绍、作品集和活动页面。',hint:'描述网站的主题、内容和风格…'},
  react:{label:'React 工程',icon:CodeXml,description:'导出可继续开发的 Vite 项目，含 Tailwind 和组件库。',hint:'描述网页的界面、组件和交互…'},
  expo:{label:'手机应用',icon:Smartphone,description:'适合在手机上操作的应用。',hint:'描述手机应用的界面、功能和交互…'},
}

export const webTargets = ['app','web','react'] as const
export const goalLimit='自动流程最多消耗 3 次生成额度'
export const goalExample=(target:AppProps['target'])=>
  '做一个计数器，初始显示 0，点击「+1」后显示 1，'+(target==='expo'?'点击「清零」后回到 0。':'刷新页面后仍显示 1。')
export const resumeNotice='手动继续已停止的生成步骤可能再次计入额度。每次从断点继续另占 1 次生成额度。'

export const modeOptions = {
  build:{label:'构建',Icon:Hammer,hint:'根据需求直接生成或修改应用。'},
  plan:{label:'计划',Icon:ClipboardList,hint:'先生成计划，编辑确认后再构建。'},
  goal:{label:'目标',Icon:Target,hint:'一句话说目标，AI 拟定标准、构建并验收。'+goalLimit+'。'},
}
export const modeIds=Object.keys(modeOptions) as AppProps['mode'][]

interface PromptChoice {
  label:string
  description:string
  colors?:string[]
}

export type ComposerPlugin = {label:string; icon:LucideIcon} & (
  | {kind:'attachment'}
  | {kind:'goal'}
  | {kind:'webSettings'}
  | {kind:'plugins'}
  | {kind:'choices'; prefix:string; options:PromptChoice[]}
)

// Groups control order and separators. Generation is always explicit.
export const composerPlugins: ComposerPlugin[][] = [
  [
    {label:'目标',icon:Target,kind:'goal'},
    {label:'使用模板创建',icon:LayoutTemplate,kind:'choices',prefix:'参考模板',options:[
      {label:'任务看板',description:'按待办、进行中、已完成分栏，可新建、移动和筛选任务。'},
      {label:'产品发布页',description:'展示产品亮点、使用场景和价格，包含可展开的常见问题。'},
      {label:'习惯打卡',description:'用周历记录完成状态，统计连续打卡天数，刷新后保留记录。'},
      {label:'作品集',description:'用网格展示项目，支持按类别筛选，点击卡片可查看详情。'},
    ]},
  ],
  [
    {label:'附件',icon:Paperclip,kind:'attachment'},
    {label:'主题',icon:Palette,kind:'choices',prefix:'设计主题',options:[
      {label:'极简',description:'白底、石墨色文字、细分隔线，留足空白。',colors:['#f5f5f3','#b2b6b9','#272829']},
      {label:'复古',description:'奶油纸色、砖红强调色，搭配衬线标题与印刷质感。',colors:['#ffe5bc','#cb5c3e','#70402f']},
      {label:'自然',description:'以柔和苔绿和米白色为主，采用圆角和舒展布局。',colors:['#edeacb','#91aa8d','#24564f']},
      {label:'深色科技',description:'深蓝底色搭配青色高亮，清晰呈现关键数据。',colors:['#16203b','#587edb','#47ede4']},
    ]},
    {label:'高级设置',icon:SlidersHorizontal,kind:'webSettings'},
    {label:'插件中心',icon:Puzzle,kind:'plugins'},
  ],
]

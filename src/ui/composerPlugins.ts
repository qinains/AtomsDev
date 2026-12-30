import { LayoutTemplate, Palette, Paperclip, Target } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

interface PromptChoice {
  label:string
  description:string
  colors?:string[]
}

export type ComposerPlugin = {label:string; icon:LucideIcon} & (
  | {kind:'attachment'}
  | {kind:'goal'}
  | {kind:'choices'; prefix:string; options:PromptChoice[]}
)

// Groups control order and separators. Prompt plugins only edit the draft;
// generation is always explicit.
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
  ],
]

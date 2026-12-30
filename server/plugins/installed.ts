import type { ToolPlugin } from '../agent/tools.js'
import { searchFiles } from '../agent/plugins/search-files.js'
import { inspectStructure } from './structure.js'

export interface Extension { label: string; tool: ToolPlugin }

// Only reviewed, deploy-time TypeScript belongs here. User workflows are data.
export const installedTools: readonly Extension[] = [
  { label: '按关键词定位源码片段', tool: searchFiles },
  { label: '提取页面标题与交互控件', tool: inspectStructure },
]

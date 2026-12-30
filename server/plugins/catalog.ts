import {screenIds,type ToolInfo} from '../../shared.js'
import {coreTools,type ToolPlugin} from '../agent/tools.js'
import {installedTools,type Extension} from './installed.js'

const labels:Record<string,string>={
  context_history:'检索历史、选择工作上下文',
  read_files:'按需读取项目文件',
  save_project:'批量修改、检查并保存版本',
}

// Resolve the allowlist once at startup. The UI and the model use the same selection.
export function catalog(allow?:string,additional:Extension[]=[]){
  const manifest:ToolInfo[]=coreTools.map(({name})=>({name,label:labels[name]??name,plugin:false}))
  const seen=new Set(manifest.map(t=>t.name))
  const enabled=allow===undefined ? null : new Set(allow.split(',').map(s=>s.trim()).filter(Boolean))
  const tools:ToolPlugin[]=[]
  for(const {tool,label} of [...installedTools,...additional]) {
    const {name}=tool
    if(!/^[a-z][a-z0-9_]{0,63}$/.test(name) || seen.has(name)) throw Error('Invalid or duplicate tool: '+name)
    seen.add(name)
    if(enabled && !enabled.delete(name)) continue
    tools.push(tool)
    const tsx=screenIds.filter(id=>tool[id])
    manifest.push({name,label,plugin:true,...(tsx.length?{tsx}:{})})
  }
  if(enabled?.size) throw Error('Unknown extension: '+[...enabled].join(', '))
  return {tools,manifest}
}

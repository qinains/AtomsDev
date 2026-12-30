import type { AgentEvent, Files } from '../shared'
export type {AgentEvent, Files}
export interface Version {
  id:string
  createdAt:number
  prompt:string
  reply:string
  events:AgentEvent[]
  files:Files
  state:unknown
}
export interface Project {
  id:string
  name:string
  updatedAt:number
  versions:Version[]
  currentId:string
}
export interface AppProps {
  projects: Project[] // most recent first
  project: Project | null // null = home
  current: Version | null
  draft: string
  setDraft: (value:string)=>void
  run: {prompt:string; events:AgentEvent[]; text:string} | null // streamed delta merged into text, not included in events
  error:string | null
  model:string
  home:()=>void
  open:(id:string)=>void
  rename:(id:string,name:string)=>void
  remove:(id:string)=>void
  submit:(prompt:string)=>void // if home creates project. If error, draft auto-restored
  stop:()=>void
  restore:(versionId:string)=>void // creates new copy at end of history
  dismissError:()=>void
}

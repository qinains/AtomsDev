import type { AgentEvent, Attachment, BudgetCheckpoint, Files, Target, Mode, GoalProgress } from '../shared'
export type {AgentEvent, Attachment, Files}
export interface Version {
  goal?:GoalProgress
  regression?:import('./goal/regression').Regression
  watch?:number[]
  id:string
  attachmentNames?:string[]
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
export interface PausedBuild extends BudgetCheckpoint {
  events:AgentEvent[]
  invalid?:boolean
}
export interface AppProps {
  mode:Mode
  target:Target
  setTarget:(target:Target)=>void
  setMode:(mode:Mode)=>void
  budget?:PausedBuild
  budgetReconnect?:boolean
  resumeBudget:()=>void
  discardBudget:()=>void
  pausedGoal?:GoalProgress
  goalSuggestion?:string
  resumeGoal:()=>void
  discardGoal:(action?:'edit'|'original')=>void
  confirmGoal:(versionId:string,index:number)=>void
  watchChecks:(versionId:string,indices:number[])=>void
  defaultProvider:string
  proposal?:string
  reviewing:boolean
  review:(open:boolean)=>void
  discardPlan:()=>void
  approvePlan:(plan:string)=>void
  attachments:Attachment[]
  setAttachments:(items:Attachment[])=>void
  providers:import('../shared').ProviderInfo[]
  providerId:string
  selectProvider:(id:string)=>void
  tools:import('../shared').ToolInfo[]
  shareName:string
  shares:ShareLink[] // for this project, most recent first
  publish:(requireCode?:boolean)=>Promise<ShareLink> // creates or returns current version link; throws Error(message)
  revoke:(id:string)=>Promise<void> // throws Error(message)
  projects: Project[] // most recent first
  project: Project | null // null = home
  current: Version | null
  draft: string
  setDraft: (value:string)=>void
  run: {prompt:string; events:AgentEvent[]; text:string; attachmentNames?:string[]; goal?:GoalProgress} | null // streamed delta merged into text, not included in events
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
export interface ShareLink {
  id:string
  url:string
  code?:string
  versionId:string
  expiresAt:number
}
export interface SharedProps {
  id:string
  access?:{busy:boolean; message:string; submit:(code:string)=>void}
  snapshot: {name:string; files:Files; expiresAt:number} | null
  error:string | null
  remix:()=>Promise<void> // opens a private copy in local studio; throws Error(message)
  home:()=>void
}

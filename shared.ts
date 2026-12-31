import type { WorkflowPlugin } from './shared/workflow-plugin.js'

export type Files = Record<string, string>
export const screens = {expo:'app/index.tsx',react:'src/App.tsx'} as const
export type Screen = keyof typeof screens
export type Target = 'app'|'web'|Screen
export type Mode = 'build'|'plan'|'goal'
export interface BudgetCheckpoint {
  reason?:'repeated_read'
  id:string
  expiresAt:number
  steps:number
}
export type GoalStep = {action:'click'|'fill'|'visible'|'absent'|'reload';target:string;value?:string}
export type GoalCheck = {title:string;steps:GoalStep[]}
export type GoalFinding = {status:'pass'|'fail'|'manual';detail:string}
export interface GoalProgress {
  phase:'planning'|'building'|'checking'|'repairing'|'complete'|'review'|'incomplete'
  checks:GoalCheck[]
  attempt:0|1|2
  findings?:GoalFinding[]
  previous?:GoalFinding[]
  confirmed?:number[]
}
export const screenIds = Object.keys(screens) as Screen[]
export const inferTarget = (files:Files):Target =>
  screenIds.find(id=>Object.hasOwn(files,screens[id])) ?? 'app'
export type Attachment =
  | {kind:'text';name:string;text:string;truncated?:boolean}
  | {kind:'image';name:string;dataURL:string}
export interface ToolInfo {name:string; label:string; plugin:boolean; tsx?:Screen[]}
export interface ProviderInfo {
  id:string
  label:string
  model:string
  protocol:'chat'|'responses'|'anthropic'
  vision?:boolean
}
export type AgentEvent =
  | import('./shared/trace.js').Span
  | {type:'status'; text:string}
  | {type:'plan'; tasks:string[]}
  | {type:'tool'; name:string; detail:string; ranges?:{path:string;offset:number;length:number}[]}
  | {type:'context'; action:string; detail:string}
  | {type:'usage'; input:number; output:number; cached?:number}
  | {type:'delta'; text:string}

export interface AgentInput {
  prompt:string
  intent?:'author-plugin'
  mode?:Mode
  goal?:{checks:GoalCheck[]; findings?:GoalFinding[]}
  target?:Target
  plan?:string
  files:Files
  attachments?:Attachment[]
  // State from previous successful turn. Untrusted; validate before use.
  state?: unknown
  apiKey:string
  baseURL:string
  model:string
  protocol?:ProviderInfo['protocol']
  tokenField?:'max_tokens'|'max_completion_tokens'
  headers?:Record<string,string>
  signal:AbortSignal
}

export interface AgentResult {
  plugin?:WorkflowPlugin
  checks?:GoalCheck[]
  goalSuggestion?:string
  proposal?:string
  files:Files
  reply:string
  state:unknown
}

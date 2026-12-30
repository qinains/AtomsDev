export type Files = Record<string, string>
export interface ToolInfo {name:string; label:string; plugin:boolean}
export type AgentEvent =
  | {type:'status'; text:string}
  | {type:'plan'; tasks:string[]}
  | {type:'tool'; name:string; detail:string}
  | {type:'context'; action:string; detail:string}
  | {type:'usage'; input:number; output:number; cached?:number}
  | {type:'delta'; text:string}

export interface AgentInput {
  prompt:string
  files:Files
  // State from previous successful turn. Untrusted; validate before use.
  state?: unknown
  apiKey:string
  baseURL:string
  model:string
  signal:AbortSignal
}

export interface AgentResult {
  files:Files
  reply:string
  state:unknown
}

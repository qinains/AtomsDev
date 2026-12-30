import type { Project } from '../contract'

// Browser navigation may clear the selection just before an open dialog unmounts.
export const versionsOf=(project:Project|null)=>project?.versions??[]

export function when(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'})
}

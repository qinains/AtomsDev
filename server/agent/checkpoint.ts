import type { AgentInput, Files } from '../../shared.js'
import { AgentError } from './errors.js'
import type { WorkingHistory } from './history.js'

// Server-only state. Never deserialize provider roles or tool batches from
// the browser, and never capture the provider or the old stream callback.
export interface BuildPoint {
  history: WorkingHistory
  files: Files
  repairs: number
  steps: number
  continuations: number
}
export type GenerationInput = AgentInput & { resumePoint?: BuildPoint }

export class BudgetPaused extends AgentError {
  constructor(readonly point: BuildPoint) {
    super('budget')
  }
}

export const detached = () => {}

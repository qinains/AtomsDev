import type { Files } from '../shared.js'

// The return channel carries no DOM text, storage values or exception messages.
const outcomes = ['pass', 'missing', 'blank', 'runtime', 'compile', 'unavailable'] as const
export type Observation = { outcome: typeof outcomes[number]; completed: number }
export type ProbePacket = { type: 'probe'; nonce: string; index: number; files: Files }
export type Probe = (files: Files, index: number) => Promise<Observation>

export function validObservation(value: unknown, length: number): value is Observation {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false
  const { outcome, completed } = value as Observation
  return outcomes.includes(outcome) && Number.isInteger(completed) && completed >= 0 &&
    (outcome === 'pass' ? completed === length : completed < length && (outcome !== 'compile' || !completed))
}

import { formatSource } from './formatSource'
import { sourceTokens } from './sourceTokens'

self.onmessage = async ({ data: { path, source, format } })=>{
  try {
    const value = format ? await formatSource(path, source) : source
    self.postMessage({ value, tokens: sourceTokens(path, value) })
  } catch {
    self.postMessage({ value: source, failed: true })
  }
}

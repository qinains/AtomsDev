import { parsePlugin } from '../shared/workflow-plugin.js'
import { generate } from './stream.js'
export { listPlugins, savePlugin, removePlugin, setPluginEnabled, fetchPlugin } from './workflow-registry.js'

export type PluginEntry =
  | { kind: 'browse' }
  | { kind: 'author'; prompt: string }
  | { kind: 'install'; url: string }
  | { kind: 'use'; command: string; value: string }

export function pluginCommand(draft: string): PluginEntry | null {
  const parsed = /^\/(插件|安装|[a-z][a-z0-9-]{1,23})(?:\s+([\s\S]*))?$/.exec(draft.trim())
  if (!parsed) return null
  const [, command, value = ''] = parsed
  if (command === 'goal') return null
  if (command === '插件' || command === 'plugin') return value ? { kind: 'author', prompt: value } : { kind: 'browse' }
  if (command === 'plugins' || command === 'help') return { kind: 'browse' }
  if (command === '安装' || command === 'install') return { kind: 'install', url: value }
  return { kind: 'use', command, value }
}

export async function authorPlugin(prompt: string, providerId: string | undefined, signal: AbortSignal) {
  // Independent task: no project files, attachments or conversation are sent.
  const result = await generate(prompt, null, signal, () => {}, {
    id: crypto.randomUUID(), resume: false, providerId, intent: 'author-plugin',
  })
  return parsePlugin(result.plugin)
}

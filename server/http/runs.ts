import type { ServerResponse } from 'node:http'
import { Checkpoints } from './checkpoints.js'
import { randomUUID } from 'node:crypto'
import type { Files } from '../../shared.js'
import { validObservation, type Observation, type ProbePacket } from '../../shared/probe.js'

export type ReplayOptions = { grace?: number; ttl?: number; pulse?: number }
type Stop = 'aborted' | 'timeout' | 'overflow'

const maxBytes = 2 * 1024 * 1024
const maxPackets = 8192
const stopped = {
  aborted: '生成已停止。',
  timeout: '生成超时，请重试。可以先完成主要功能，再分步添加细节。',
  overflow: '生成内容过长，请尝试拆分需求。',
}
const encode = (packet: unknown) => Buffer.from(JSON.stringify(packet) + '\n')

// Retained packets include the final project and checkpoint, not credentials. A
// cursor counts complete nonblank NDJSON lines, independent of TCP chunking.
export class RunStream {
  private readonly readers = new Set<ServerResponse>()
  private readonly pending = new Set<ServerResponse>()
  private readonly packets: Buffer[] = []
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly deadline: NodeJS.Timeout
  private readonly heartbeat: NodeJS.Timeout
  private grace?: NodeJS.Timeout
  private bytes = 0
  private closed = false
  private readonly idleMs: number
  private readonly retained: boolean
  private readonly onClose: () => void
  stoppedBy?: Stop
  private probe?: { nonce: string; length: number; finish: (result?: Observation) => void }

  preview(files: Files, index: number, length: number, timeout = 15_000): Promise<Observation> {
    const unavailable: Observation = { outcome: 'unavailable', completed: 0 }
    if (this.closed || !this.retained || this.probe) return Promise.resolve(unavailable)
    const nonce = randomUUID()
    const cursor = this.packets.length
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(), timeout)
      const finish = (result?: Observation) => {
        clearTimeout(timer)
        this.probe = undefined
        // Keep replay cursors stable without re-executing an answered draft.
        if (this.packets[cursor] && !this.closed) {
          const replacement = encode({ type: 'status', text: '草稿试跑已结束' })
          this.bytes += replacement.length - this.packets[cursor].length
          this.packets[cursor] = replacement
        }
        resolve(result ?? unavailable)
      }
      this.probe = { nonce, length, finish }
      this.send({ type: 'probe', nonce, files, index } satisfies ProbePacket)
    })
  }

  observe(nonce: string, value: unknown) {
    if (!this.probe || this.probe.nonce !== nonce || !validObservation(value, this.probe.length)) return false
    this.probe.finish(value)
    return true
  }

  constructor(timeout: number, retained: boolean, options: ReplayOptions, onClose: () => void) {
    this.retained = retained
    this.idleMs = retained ? options.grace ?? 60_000 : 0
    this.onClose = onClose
    this.deadline = setTimeout(() => this.stop('timeout'), timeout)
    this.heartbeat = setInterval(() => {
      // Bun's node:http may omit response.close after the entire POST body
      // has been read. A heartbeat without a write callback also marks a
      // disconnected or stalled reader; don't keep buffering for that socket.
      for (const res of this.readers) {
        if (this.pending.has(res)) {
          this.detach(res)
          continue
        }
        this.pending.add(res)
        try {
          res.write('\n', error => {
            this.pending.delete(res)
            if (error) this.detach(res)
          })
        } catch { this.detach(res) }
      }
    }, options.pulse ?? 12_000)
  }

  private detach(res: ServerResponse) {
    this.pending.delete(res)
    if (!this.readers.delete(res) || this.readers.size || this.closed) return
    if (!this.idleMs) this.stop('aborted')
    else this.grace = setTimeout(() => this.stop('aborted'), this.idleMs)
  }

  private write(res: ServerResponse, chunk: string | Buffer) {
    if (res.destroyed || res.writableEnded) return this.detach(res)
    try { res.write(chunk) } catch { this.detach(res) }
  }

  attach(res: ServerResponse, cursor: number) {
    if (cursor > this.packets.length) return 416
    if (this.readers.size >= 4) return 429
    clearTimeout(this.grace)
    this.readers.add(res)
    res.once('close', () => this.detach(res))
    res.once('error', () => this.detach(res))
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store, no-transform',
    })
    for (let i = cursor; i < this.packets.length; i++) this.write(res, this.packets[i])
    if (this.closed) res.end()
    else if (cursor === this.packets.length && cursor > 0) this.write(res, '\n')
    return 200
  }

  send(packet: unknown, terminal = false) {
    if (this.closed) return
    const data = encode(packet)
    // Reserve room for a terminal overflow error, never drop or renumber data.
    if (this.retained && (this.bytes + data.length > maxBytes - (terminal ? 0 : 512) ||
        (!terminal && this.packets.length >= maxPackets - 1))) {
      return this.stop('overflow')
    }
    this.publish(data, terminal)
  }

  private publish(data: Buffer, terminal: boolean) {
    if (terminal) {
      this.probe?.finish()
      this.closed = true
    }
    if (this.retained) {
      this.packets.push(data)
      this.bytes += data.length
    }
    for (const res of this.readers) this.write(res, data)
    if (!terminal) return
    clearInterval(this.heartbeat)
    clearTimeout(this.grace)
    clearTimeout(this.deadline)
    this.onClose()
    for (const res of this.readers) res.end()
    this.readers.clear()
    this.pending.clear()
  }

  stop(code: Stop) {
    if (this.closed) return
    this.stoppedBy = code
    this.publish(encode({ type: 'error', code, message: stopped[code] }), true)
    this.controller.abort()
  }
}

export class RunPool {
  readonly checkpoints = new Checkpoints()
  private readonly runs = new Map<string, RunStream>()
  private readonly options: ReplayOptions

  constructor(options: ReplayOptions = {}) { this.options = options }
  get(id: string) { return this.runs.get(id) }
  get full() { return this.runs.size >= 32 }

  start(id: string | undefined, timeout: number, release: () => void) {
    const stream = new RunStream(timeout, !!id, this.options, () => {
      release()
      if (id) setTimeout(() => this.runs.delete(id), this.options.ttl ?? 120_000).unref()
    })
    if (id) this.runs.set(id, stream)
    return stream
  }
}

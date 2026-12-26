// Sends HTTP/1.1 requests over connections that stay open, and measures each kind of request by
// itself. It knows nothing of Hino, so the same load goes to any framework.
//
// Its own and not autocannon, which puts all the requests of a run into one histogram: a mix of
// reads and writes would then have one p99 for both. It writes ready-made bytes to a socket and
// reads no more of an answer than its status and its end, so that the server is the limit.
import { connect, type Socket } from 'node:net'

export interface LoadVariant {
  /** Default `GET`. */
  method?: string
  path: string
  headers?: Record<string, string>
  body?: string
}

/** One kind of request, with a result of its own. */
export interface LoadRequest {
  name: string
  /** How often it is sent beside the others. Default 1. */
  weight?: number
  /** The status that counts as right. Any other is an error. Default 200. */
  status?: number
  /** Sent in turn, so that not every request asks for the same row. */
  variants: LoadVariant[]
}

export interface LoadOptions {
  /** `http://127.0.0.1:3000` */
  url: string
  requests: LoadRequest[]
  connections: number
  /** In milliseconds. What is on its way at the end is waited for. */
  duration: number
  /**
   * Requests per second. Without it each connection sends the next request when it has the answer:
   * that finds the most a server can do, and its latency is mostly the queue. With it requests start
   * by the clock, and one that had to wait for a connection has waited, which is in its latency.
   */
  rate?: number
  /** The start value for the order of the requests. Default 1. */
  seed?: number
  /** Milliseconds until a request without an answer is an error. Default 30000. */
  timeout?: number
}

/** Milliseconds. */
export interface Latency {
  mean: number
  p50: number
  p95: number
  p99: number
  max: number
}

export interface RequestResult {
  count: number
  /** Per second. */
  rps: number
  latency: Latency
}

export interface LoadResult {
  /** Milliseconds from the first request to the last answer. */
  duration: number
  total: RequestResult
  requests: Record<string, RequestResult>
  /** A run with errors says nothing about speed. */
  errors: number
  /** The first few. */
  errorSamples: string[]
  /**
   * Whether the generator was the limit. `busy` is the share of the time in which it worked, for a run
   * without a rate: near 1 it could not send faster. `behind` is how many requests of a rate had
   * not been sent when the time was up, because all the connections were taken.
   */
  generator: { busy?: number; behind?: number }
}

/** Numbers from 0 to 1 that are the same for the same start value (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function encode(host: string, { method = 'GET', path, headers = {}, body }: LoadVariant): Buffer {
  if (method === 'HEAD') throw new Error('HEAD is not supported: its answer has a length and no body')
  const lines = [`${method} ${path} HTTP/1.1`, `host: ${host}`]
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
  if (body !== undefined) lines.push(`content-length: ${Buffer.byteLength(body)}`)
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body ?? ''}`)
}

const NEWLINE = '\r\n'
const HEAD_END = '\r\n\r\n'

/** Finds the end of each answer in the bytes of a connection. Exported for its test. */
export class ResponseReader {
  #rest: Buffer | undefined
  #state: 'head' | 'body' | 'size' | 'trailer' = 'head'
  #left = 0
  #chunked = false
  #status = 0
  #close = false

  constructor(private readonly done: (status: number, close: boolean) => void) {}

  push(data: Buffer): void {
    const bytes = this.#rest ? Buffer.concat([this.#rest, data]) : data
    this.#rest = undefined
    let at = 0
    while (at < bytes.length) {
      if (this.#state === 'body') {
        const taken = Math.min(this.#left, bytes.length - at)
        at += taken
        this.#left -= taken
        if (this.#left > 0) return
        if (this.#chunked) this.#state = 'size'
        else this.#end()
        continue
      }
      const mark = this.#state === 'head' ? HEAD_END : NEWLINE
      const end = bytes.indexOf(mark, at, 'latin1')
      if (end === -1) {
        this.#rest = bytes.subarray(at)
        return
      }
      const text = bytes.toString('latin1', at, end)
      at = end + mark.length
      if (this.#state === 'head') this.#head(text)
      else if (this.#state === 'size') {
        const size = Number.parseInt(text, 16)
        if (Number.isNaN(size)) throw new Error('The answer has a chunk without a size')
        this.#left = size + NEWLINE.length
        this.#state = size === 0 ? 'trailer' : 'body'
      } else if (text === '') this.#end()
    }
  }

  #head(text: string): void {
    this.#status = Number(text.slice(9, 12))
    if (!text.startsWith('HTTP/1.') || !this.#status) throw new Error('The answer is not HTTP/1.1')
    if (this.#status < 200) return // 100 or 103: the answer itself is still to come
    this.#close = /\r\nconnection: *close/i.test(text)
    this.#chunked = /\r\ntransfer-encoding: *chunked/i.test(text)
    const length = /\r\ncontent-length: *(\d+)/i.exec(text)
    const empty = this.#status === 204 || this.#status === 304
    if (!this.#chunked && !length && !empty) throw new Error('The answer has no length')
    this.#left = empty || this.#chunked ? 0 : Number(length![1])
    if (this.#chunked && !empty) this.#state = 'size'
    else if (this.#left > 0) this.#state = 'body'
    else this.#end()
  }

  #end(): void {
    this.#state = 'head'
    this.#chunked = false
    this.done(this.#status, this.#close)
  }
}

interface Kind {
  name: string
  status: number
  bytes: Buffer[]
  next: number
  latencies: number[]
}

interface Ticket {
  kind: Kind
  /** When it was sent, or should have been. */
  start: number
}

/** A server closes a connection that was idle for some seconds: Node after five. */
const IDLE = 4_000

class Connection {
  #socket: Socket | undefined
  #ticket: Ticket | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #used = 0

  constructor(
    private readonly to: { host: string; port: number; timeout: number },
    private readonly ended: (connection: Connection, ticket: Ticket, status: number | string) => void,
  ) {}

  async open(): Promise<void> {
    this.close()
    const socket = connect({ host: this.to.host, port: this.to.port, noDelay: true })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    this.#listen(socket)
  }

  send(ticket: Ticket, now: number): void {
    if (!this.#socket || now - this.#used > IDLE) {
      // Node keeps what is written until the connection is there.
      this.close()
      this.#listen(connect({ host: this.to.host, port: this.to.port, noDelay: true }))
    }
    this.#ticket = ticket
    this.#timer ??= setTimeout(() => this.#check(), this.to.timeout).unref()
    this.#used = now
    const { bytes } = ticket.kind
    this.#socket!.write(bytes[ticket.kind.next++ % bytes.length]!)
  }

  close(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#socket?.removeAllListeners().on('error', () => {})
    this.#socket?.destroy()
    this.#socket = undefined
  }

  #listen(socket: Socket): void {
    this.#socket = socket
    this.#used = performance.now()
    const reader = new ResponseReader((status, close) => {
      if (close) this.close()
      this.#end(status)
    })
    socket.on('data', (data: Buffer) => {
      try {
        reader.push(data)
      } catch (error) {
        this.#broken(String(error))
      }
    })
    socket.on('error', (error) => this.#broken(String(error)))
    socket.on('close', () => this.#broken('The server closed the connection'))
  }

  /** One timer for many requests: one for each would cost more than the request. */
  #check(): void {
    this.#timer = undefined
    if (!this.#ticket) return
    const left = this.#used + this.to.timeout - performance.now()
    if (left <= 1) this.#broken(`No answer in ${this.to.timeout} ms`)
    else this.#timer = setTimeout(() => this.#check(), left).unref()
  }

  #broken(why: string): void {
    this.close()
    this.#end(why)
  }

  #end(outcome: number | string): void {
    const ticket = this.#ticket
    this.#ticket = undefined
    if (ticket) this.ended(this, ticket, outcome)
  }
}

export function summary(latencies: number[], duration: number): RequestResult {
  const sorted = Float64Array.from(latencies).sort()
  const at = (share: number) => sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0
  return {
    count: sorted.length,
    rps: duration > 0 ? sorted.length / (duration / 1000) : 0,
    latency: {
      mean: sorted.reduce((sum, value) => sum + value, 0) / (sorted.length || 1),
      p50: at(0.5),
      p95: at(0.95),
      p99: at(0.99),
      max: at(1),
    },
  }
}

/** Runs the load in this process. `runLoad()` runs it in one of its own, which is what a measurement needs. */
export async function generate(options: LoadOptions): Promise<LoadResult> {
  const { requests, connections: size, duration, rate, seed = 1, timeout = 30_000 } = options
  const url = new URL(options.url)
  if (url.protocol !== 'http:') throw new Error('The load goes over plain HTTP only')
  if (requests.length === 0) throw new Error('There is no request to send')
  const pick = random(seed)
  const kinds = requests.map(({ name, status = 200, variants }): Kind => {
    if (variants.length === 0) throw new Error(`${name} has no variant`)
    const bytes = variants.map((variant) => encode(url.host, variant))
    return { name, status, bytes, next: Math.floor(pick() * bytes.length), latencies: [] }
  })
  let sum = 0
  const limits = requests.map(({ weight = 1 }) => (sum += weight))
  const choose = () => {
    const value = pick() * sum
    return kinds[limits.findIndex((limit) => value < limit)]!
  }

  let errors = 0
  const errorSamples: string[] = []
  let running = 0
  let over = false
  let behind = 0
  const free: Connection[] = []
  const waiting: Ticket[] = []
  let finish = () => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })

  const send = (connection: Connection, ticket: Ticket, now: number) => {
    running++
    connection.send(ticket, now)
  }
  const ended = (connection: Connection, { kind, start }: Ticket, outcome: number | string) => {
    const now = performance.now()
    running--
    if (outcome === kind.status) kind.latencies.push(now - start)
    else {
      errors++
      if (errorSamples.length < 5) errorSamples.push(`${kind.name}: ${outcome}`)
    }
    if (rate === undefined) {
      // After a hundred errors there is nothing left to measure, and a dead server ends the run.
      if (!over && errors < 100) return send(connection, { kind: choose(), start: now }, now)
    } else {
      const next = waiting.shift()
      if (next) return send(connection, next, now)
      free.push(connection)
    }
    if ((over || errors >= 100) && running === 0) finish()
  }

  const to = { host: url.hostname, port: Number(url.port || 80), timeout }
  const connections = Array.from({ length: size }, () => new Connection(to, ended))
  await Promise.all(connections.map((connection) => connection.open()))

  const begin = performance.now()
  const before = performance.eventLoopUtilization()
  if (rate === undefined) {
    for (const connection of connections) send(connection, { kind: choose(), start: begin }, begin)
    const timer = setTimeout(() => {
      over = true
    }, duration)
    await finished
    clearTimeout(timer)
  } else {
    free.push(...connections)
    const due = Math.floor((duration / 1000) * rate)
    let sent = 0
    const tick = () => {
      const now = performance.now()
      for (; sent < due && errors < 100; sent++) {
        const start = begin + (sent / rate) * 1000
        if (start > now) break
        const ticket = { kind: choose(), start }
        const connection = free.shift()
        if (connection) send(connection, ticket, now)
        else waiting.push(ticket)
      }
      if (sent < due && errors < 100) return void setImmediate(tick) // a timer may be 15 ms late
      behind = waiting.length
      over = true
      waiting.length = 0
      if (running === 0) finish()
    }
    tick()
    await finished
  }
  const elapsed = performance.now() - begin
  const { utilization } = performance.eventLoopUtilization(before)
  for (const connection of connections) connection.close()

  return {
    duration: elapsed,
    total: summary(
      kinds.flatMap(({ latencies }) => latencies),
      elapsed,
    ),
    requests: Object.fromEntries(kinds.map(({ name, latencies }) => [name, summary(latencies, elapsed)])),
    errors,
    errorSamples,
    generator: rate === undefined ? { busy: utilization } : { behind },
  }
}

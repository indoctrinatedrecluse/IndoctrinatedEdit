import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import { execFile, spawn, ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { sqliteWasmService } from './sqlite-wasm-service'
import type { BrowserWindow, IpcMain } from 'electron'
import WebSocket, { WebSocketServer } from 'ws'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import type { IPty } from 'node-pty'

const requireFromMain = createRequire(import.meta.url)
let nodePtyModule: typeof import('node-pty') | null = null
try {
  nodePtyModule = requireFromMain('node-pty')
} catch {
  nodePtyModule = null
}

const execFileAsync = promisify(execFile)

// =========================================================================
// 1. CORS-FREE HTTP / GRAPHQL PROXY
// =========================================================================
export interface HttpProxyRequest {
  url: string
  method: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface HttpProxyResponse {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  body: string
  latencyMs: number
  sizeBytes: number
  error?: string
}

export async function executeHttpProxy(req: HttpProxyRequest): Promise<HttpProxyResponse> {
  const start = Date.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(Math.max(req.timeoutMs || 30000, 1000), 120000))
    try {
      const res = await fetch(req.url, {
        method: req.method || 'GET',
        headers: req.headers,
        body: req.body && !['GET', 'HEAD'].includes((req.method || 'GET').toUpperCase()) ? req.body : undefined,
        signal: controller.signal,
      })
      const text = await res.text()
      const headersObj: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        headersObj[k] = v
      })
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        headers: headersObj,
        body: text,
        latencyMs: Date.now() - start,
        sizeBytes: Buffer.byteLength(text, 'utf8'),
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      statusText: 'Network Error',
      headers: {},
      body: '',
      latencyMs: Date.now() - start,
      sizeBytes: 0,
      error: err?.message || String(err),
    }
  }
}

// =========================================================================
// 2. REAL LOCAL MOCK HTTP SERVER (MockLab)
// =========================================================================
export interface MockRouteSpec {
  id: string
  method: string
  path: string
  statusCode: number
  delayMs: number
  latencyJitterMs?: number
  errorRatePercent?: number
  errorStatusCode?: number
  headers: Record<string, string>
  responseBody: string
  isEnabled: boolean
}

export interface MockTrafficEvent {
  id: string
  timestamp: string
  method: string
  path: string
  statusCode: number
  latencyMs: number
  matchedEndpointId?: string
  requestHeaders?: Record<string, string>
  requestBody?: string
  responseBody?: string
}

export function expandMockTemplateTokens(
  template: string,
  ctx: {
    params?: Record<string, string>
    query?: Record<string, string>
    headers?: Record<string, string>
    bodyJson?: Record<string, any> | null
  } = {}
): string {
  let out = template || ''
  const params = ctx.params || {}
  const query = ctx.query || {}
  const headers = ctx.headers || {}
  const bodyJson = ctx.bodyJson || null

  for (const [k, v] of Object.entries(params)) {
    out = out.replace(new RegExp(`\\{\\{\\s*(?:req\\.params\\.)?${k}\\s*\\}\\}`, 'g'), v)
  }
  out = out.replace(/\{\{\s*req\.query\.([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => query[key] ?? '')
  out = out.replace(/\{\{\s*req\.headers\.([a-zA-Z0-9_-]+)\s*\}\}/gi, (_, key) => headers[key.toLowerCase()] ?? '')
  out = out.replace(/\{\{\s*req\.body\.([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, pathKey) => {
    if (!bodyJson || typeof bodyJson !== 'object') return ''
    const val = pathKey.split('.').reduce((acc: any, part: string) => (acc && acc[part] !== undefined ? acc[part] : undefined), bodyJson)
    return val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val)
  })

  const names = ['Alex Mercer', 'Elena Rostova', 'Marcus Reed', 'Sarah Connor', 'Devon Miles']
  return out
    .replace(/\{\{\s*(?:\$uuid|faker\.uuid)\s*\}\}/g, () => crypto.randomUUID())
    .replace(/\{\{\s*\$randomInt\s*\}\}/g, () => String(Math.floor(Math.random() * 10000)))
    .replace(/\{\{\s*faker\.id\s*\}\}/g, () => `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`)
    .replace(/\{\{\s*faker\.name\s*\}\}/g, () => names[Math.floor(Math.random() * names.length)])
    .replace(/\{\{\s*faker\.email\s*\}\}/g, () => `user_${Math.floor(Math.random() * 900 + 100)}@indoctrinated.io`)
    .replace(/\{\{\s*faker\.price\s*\}\}/g, () => (Math.random() * 199 + 1).toFixed(2))
    .replace(/\{\{\s*timestamp\s*\}\}/g, () => new Date().toISOString())
}

class RealMockHttpServer {
  private server: http.Server | null = null
  private port = 4040
  private routes: MockRouteSpec[] = []
  private onTraffic?: (ev: MockTrafficEvent) => void

  public setTrafficCallback(cb: (ev: MockTrafficEvent) => void): void {
    this.onTraffic = cb
  }

  public syncRoutes(routes: MockRouteSpec[]): void {
    this.routes = Array.isArray(routes) ? routes : []
  }

  private matchRoute(method: string, reqPath: string): { route: MockRouteSpec; params: Record<string, string> } | null {
    const cleanPath = reqPath.split('?')[0]
    for (const r of this.routes) {
      if (!r.isEnabled) continue
      if (r.method.toUpperCase() !== method.toUpperCase()) continue
      const rParts = r.path.split('/').filter(Boolean)
      const pParts = cleanPath.split('/').filter(Boolean)
      if (rParts.length !== pParts.length) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < rParts.length; i++) {
        if (rParts[i].startsWith(':')) {
          params[rParts[i].slice(1)] = decodeURIComponent(pParts[i])
        } else if (rParts[i] !== pParts[i]) {
          ok = false
          break
        }
      }
      if (ok) return { route: r, params }
    }
    return null
  }

  public async start(port = 4040, routes?: MockRouteSpec[]): Promise<{ running: boolean; port: number; error?: string }> {
    if (routes) this.routes = routes
    await this.stop()

    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        const start = Date.now()
        const method = req.method || 'GET'
        const reqUrl = req.url || '/'

        // CORS preflight support
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', '*')
        if (method === 'OPTIONS') {
          res.writeHead(204)
          res.end()
          return
        }

        const normalizedReqHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.headers || {})) {
          if (v !== undefined) normalizedReqHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
        }

        let reqBody = ''
        req.on('data', (chunk) => {
          if (reqBody.length < 256_000) reqBody += chunk.toString()
        })
        req.on('end', () => {
          const matched = this.matchRoute(method, reqUrl)
          if (!matched) {
            const notFoundBody = JSON.stringify({ error: `MockLab: No enabled route matched ${method} ${reqUrl}` })
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(notFoundBody)
            this.onTraffic?.({
              id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              timestamp: new Date().toLocaleTimeString(),
              method,
              path: reqUrl,
              statusCode: 404,
              latencyMs: Date.now() - start,
              requestHeaders: normalizedReqHeaders,
              requestBody: reqBody || undefined,
              responseBody: notFoundBody,
            })
            return
          }

          const { route, params } = matched
          let parsedBody: Record<string, any> | null = null
          if (reqBody) {
            try {
              parsedBody = JSON.parse(reqBody)
            } catch {
              parsedBody = null
            }
          }
          const query: Record<string, string> = {}
          try {
            const qIdx = reqUrl.indexOf('?')
            if (qIdx >= 0) {
              const sp = new URLSearchParams(reqUrl.slice(qIdx + 1))
              sp.forEach((v, k) => {
                query[k] = v
              })
            }
          } catch {
            // ignore query parse edge case
          }

          const send = () => {
            const faultPct = Math.max(0, Math.min(100, Number(route.errorRatePercent) || 0))
            const shouldInjectFault = faultPct > 0 && Math.random() * 100 < faultPct
            if (shouldInjectFault) {
              const faultCode = Number(route.errorStatusCode) || 503
              const faultBody = JSON.stringify({
                error: 'MOCKLAB_CHAOS_FAULT',
                message: `Injected simulated fault (${faultCode}) at ${faultPct}% chaos rate`,
                route: route.path,
              }, null, 2)
              res.writeHead(faultCode, { 'Content-Type': 'application/json', 'X-MockLab-Chaos': 'injected' })
              res.end(faultBody)
              this.onTraffic?.({
                id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                timestamp: new Date().toLocaleTimeString(),
                method,
                path: reqUrl,
                statusCode: faultCode,
                latencyMs: Date.now() - start,
                matchedEndpointId: route.id,
                requestHeaders: normalizedReqHeaders,
                requestBody: reqBody || undefined,
                responseBody: faultBody,
              })
              return
            }

            const body = expandMockTemplateTokens(route.responseBody || '', {
              params,
              query,
              headers: normalizedReqHeaders,
              bodyJson: parsedBody,
            })
            const status = Number(route.statusCode) || 200
            const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(route.headers || {}) }
            res.writeHead(status, headers)
            res.end(body)
            this.onTraffic?.({
              id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              timestamp: new Date().toLocaleTimeString(),
              method,
              path: reqUrl,
              statusCode: status,
              latencyMs: Date.now() - start,
              matchedEndpointId: route.id,
              requestHeaders: normalizedReqHeaders,
              requestBody: reqBody || undefined,
              responseBody: body,
            })
          }

          const baseDelay = Math.max(0, Math.min(Number(route.delayMs) || 0, 30000))
          const jitter = Math.max(0, Math.min(Number(route.latencyJitterMs) || 0, 15000))
          const delay = baseDelay + (jitter > 0 ? Math.floor(Math.random() * (jitter + 1)) : 0)
          if (delay > 0) setTimeout(send, delay)
          else send()
        })
      })

      srv.once('error', (err: any) => {
        resolve({ running: false, port, error: err?.message || String(err) })
      })

      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address()
        const actualPort = typeof addr === 'object' && addr ? addr.port : port
        this.server = srv
        this.port = actualPort
        resolve({ running: true, port: actualPort })
      })
    })
  }

  public async stop(): Promise<boolean> {
    if (!this.server) return true
    const srv = this.server
    this.server = null
    return new Promise((resolve) => {
      srv.close(() => resolve(true))
    })
  }

  public getStatus(): { running: boolean; port: number } {
    return { running: this.server !== null, port: this.port }
  }
}

export const realMockHttpServer = new RealMockHttpServer()

// =========================================================================
// 3. REAL OS PORT SCANNER, TCP/HTTP PROBE & PROCESS TERMINATOR (Port Sentinel)
// =========================================================================
export interface OsActivePort {
  port: number
  protocol: 'TCP' | 'UDP'
  pid: number
  processName: string
  localAddress: string
  state: string
}

export async function scanOsActivePorts(): Promise<OsActivePort[]> {
  const results: OsActivePort[] = []
  const seen = new Set<string>()

  if (process.platform === 'win32') {
    const pidNameMap = new Map<number, string>()
    try {
      const { stdout: tasksOut } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
        timeout: 6000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      })
      for (const line of tasksOut.split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)","(\d+)"/)
        if (m) pidNameMap.set(Number(m[2]), m[1])
      }
    } catch {
      // tasklist unavailable
    }

    try {
      const { stdout } = await execFileAsync('netstat', ['-ano'], {
        timeout: 6000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      })
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line.startsWith('TCP') && !line.startsWith('UDP')) continue
        const parts = line.split(/\s+/)
        const proto = parts[0] as 'TCP' | 'UDP'
        const local = parts[1] || ''
        const state = proto === 'TCP' ? parts[3] || '' : 'LISTEN'
        const pid = Number(proto === 'TCP' ? parts[4] : parts[3])
        if (proto === 'TCP' && state !== 'LISTENING') continue

        const lastColon = local.lastIndexOf(':')
        if (lastColon === -1) continue
        const port = Number(local.slice(lastColon + 1))
        const addr = local.slice(0, lastColon)
        if (!Number.isFinite(port) || port <= 0) continue

        const key = `${proto}:${port}:${pid}`
        if (seen.has(key)) continue
        seen.add(key)

        results.push({
          port,
          protocol: proto,
          pid: Number.isFinite(pid) ? pid : 0,
          processName: pidNameMap.get(pid) || `pid-${pid}`,
          localAddress: addr || '0.0.0.0',
          state: state || 'LISTENING',
        })
      }
    } catch {
      return []
    }
  } else {
    try {
      const { stdout } = await execFileAsync('lsof', ['-iTCP', '-iUDP', '-P', '-n'], {
        timeout: 6000,
        maxBuffer: 8 * 1024 * 1024,
      })
      for (const line of stdout.split(/\r?\n/).slice(1)) {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 9) continue
        const procName = parts[0]
        const pid = Number(parts[1])
        const nodeField = (parts[7] || '').toUpperCase()
        const isUdp = nodeField === 'UDP'
        const restLine = parts.slice(8).join(' ')
        if (!isUdp && !restLine.includes('(LISTEN)')) continue
        const nameField = parts[8] || ''
        const m = nameField.match(/(.*):(\d+)$/)
        if (!m) continue
        const port = Number(m[2])
        const proto: 'TCP' | 'UDP' = isUdp ? 'UDP' : 'TCP'
        const key = `${proto}:${port}:${pid}`
        if (seen.has(key)) continue
        seen.add(key)
        results.push({
          port,
          protocol: proto,
          pid,
          processName: procName,
          localAddress: m[1] || '*',
          state: isUdp ? 'OPEN' : 'LISTENING',
        })
      }
    } catch {
      // Fallback on minimal Linux distros without lsof: parse `ss -tulpn`
      try {
        const { stdout } = await execFileAsync('ss', ['-tulpn'], { timeout: 6000, maxBuffer: 8 * 1024 * 1024 })
        for (const line of stdout.split(/\r?\n/).slice(1)) {
          const parts = line.trim().split(/\s+/)
          if (parts.length < 6) continue
          const proto = parts[0].toUpperCase().startsWith('UDP') ? 'UDP' : 'TCP'
          const localAddr = parts[4] || ''
          const m = localAddr.match(/(.*):(\d+)$/)
          if (!m) continue
          const port = Number(m[2])
          const procField = parts.slice(6).join(' ')
          const pidMatch = procField.match(/pid=(\d+)/)
          const nameMatch = procField.match(/"([^"]+)"/)
          const pid = pidMatch ? Number(pidMatch[1]) : 0
          const key = `${proto}:${port}:${pid}`
          if (seen.has(key)) continue
          seen.add(key)
          results.push({
            port,
            protocol: proto,
            pid,
            processName: nameMatch ? nameMatch[1] : 'unknown',
            localAddress: m[1] || '*',
            state: 'LISTENING',
          })
        }
      } catch {
        return []
      }
    }
  }

  return results.sort((a, b) => a.port - b.port)
}

export async function probeLocalPort(port: number, host = '127.0.0.1'): Promise<{
  isReachable: boolean
  latencyMs: number
  statusCode?: number
  statusText?: string
  serverHeader?: string
  error?: string
}> {
  const start = Date.now()
  const tcpOk = await new Promise<boolean>((resolve) => {
    const sock = net.createConnection({ host, port, timeout: 2500 })
    sock.once('connect', () => {
      sock.destroy()
      resolve(true)
    })
    sock.once('timeout', () => {
      sock.destroy()
      resolve(false)
    })
    sock.once('error', () => {
      sock.destroy()
      resolve(false)
    })
  })

  if (!tcpOk) {
    return { isReachable: false, latencyMs: Date.now() - start, error: `Connection refused on ${host}:${port}` }
  }

  // Try optional HTTP HEAD to inspect HTTP status & Server header
  const httpRes = await executeHttpProxy({ url: `http://${host}:${port}/`, method: 'HEAD', timeoutMs: 2500 })
  if (httpRes.status > 0) {
    return {
      isReachable: true,
      latencyMs: Date.now() - start,
      statusCode: httpRes.status,
      statusText: httpRes.statusText,
      serverHeader: httpRes.headers['server'] || httpRes.headers['x-powered-by'] || 'TCP/HTTP',
    }
  }

  return {
    isReachable: true,
    latencyMs: Date.now() - start,
    statusText: 'TCP Open',
    serverHeader: 'Raw TCP Socket',
  }
}

export async function killOsProcess(pid: number): Promise<{ success: boolean; message: string }> {
  if (!Number.isInteger(pid) || pid <= 4) {
    return { success: false, message: `Refusing to terminate system or invalid PID ${pid}` }
  }
  try {
    if (process.platform === 'win32') {
      await execFileAsync('taskkill', ['/PID', String(pid), '/F'], { timeout: 5000, windowsHide: true })
    } else {
      process.kill(pid, 'SIGTERM')
    }
    return { success: true, message: `Process PID ${pid} terminated.` }
  } catch (err: any) {
    return { success: false, message: err?.message || `Failed to terminate PID ${pid}` }
  }
}

// =========================================================================
// 4. PURE-NODE RESP2 REDIS CLIENT (ZERO DEPENDENCIES)
// =========================================================================
function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`
  for (const arg of args) {
    const bufLen = Buffer.byteLength(arg, 'utf8')
    out += `$${bufLen}\r\n${arg}\r\n`
  }
  return out
}

function parseRespValue(buf: Buffer, offset = 0): { value: any; nextOffset: number } | null {
  if (offset >= buf.length) return null
  const prefix = String.fromCharCode(buf[offset])
  const crlf = buf.indexOf('\r\n', offset)
  if (crlf === -1) return null

  const line = buf.subarray(offset + 1, crlf).toString('utf8')
  const afterLine = crlf + 2

  if (prefix === '+') return { value: line, nextOffset: afterLine }
  if (prefix === '-') return { value: { __redisError: line }, nextOffset: afterLine }
  if (prefix === ':') return { value: Number(line), nextOffset: afterLine }
  if (prefix === '$') {
    const len = Number(line)
    if (len === -1) return { value: null, nextOffset: afterLine }
    if (afterLine + len + 2 > buf.length) return null
    const str = buf.subarray(afterLine, afterLine + len).toString('utf8')
    return { value: str, nextOffset: afterLine + len + 2 }
  }
  if (prefix === '*') {
    const count = Number(line)
    if (count === -1) return { value: null, nextOffset: afterLine }
    const arr: any[] = []
    let cursor = afterLine
    for (let i = 0; i < count; i++) {
      const parsed = parseRespValue(buf, cursor)
      if (!parsed) return null
      arr.push(parsed.value)
      cursor = parsed.nextOffset
    }
    return { value: arr, nextOffset: cursor }
  }
  return { value: line, nextOffset: afterLine }
}

export async function executeRedisRespCommand(options: {
  host: string
  port: number
  password?: string
  db?: number
  tls?: boolean
  args: string[]
  timeoutMs?: number
}): Promise<{ ok: boolean; value?: any; error?: string; latencyMs: number }> {
  const start = Date.now()
  const timeoutMs = Math.min(Math.max(options.timeoutMs || 5000, 500), 30000)

  return new Promise((resolve) => {
    const sock: net.Socket = options.tls
      ? tls.connect({ host: options.host, port: options.port, rejectUnauthorized: false })
      : net.createConnection({ host: options.host, port: options.port })

    let finished = false
    let incoming = Buffer.alloc(0)
    const pipeline: string[][] = []
    if (options.password) pipeline.push(['AUTH', options.password])
    if (typeof options.db === 'number' && options.db > 0) pipeline.push(['SELECT', String(options.db)])
    pipeline.push(options.args)

    const done = (result: { ok: boolean; value?: any; error?: string }) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      try {
        sock.destroy()
      } catch {}
      resolve({ ...result, latencyMs: Date.now() - start })
    }

    const timer = setTimeout(() => done({ ok: false, error: `Redis command timed out after ${timeoutMs}ms` }), timeoutMs)

    sock.once('error', (err) => done({ ok: false, error: err.message }))

    const connectEvent = options.tls ? 'secureConnect' : 'connect'
    sock.once(connectEvent, () => {
      for (const cmd of pipeline) {
        sock.write(encodeRespCommand(cmd), 'utf8')
      }
    })

    sock.on('data', (chunk: Buffer) => {
      incoming = Buffer.concat([incoming, chunk])
      let cursor = 0
      const replies: any[] = []
      while (replies.length < pipeline.length) {
        const parsed = parseRespValue(incoming, cursor)
        if (!parsed) return // wait for more bytes
        replies.push(parsed.value)
        cursor = parsed.nextOffset
      }
      // Surface any error in AUTH, SELECT, or target command
      const firstError = replies.find((r) => r && typeof r === 'object' && '__redisError' in r)
      if (firstError) {
        done({ ok: false, error: firstError.__redisError })
      } else {
        done({ ok: true, value: replies[replies.length - 1] })
      }
    })
  })
}

// =========================================================================
// 5. DOCKER & KUBERNETES CLI EXECUTOR (with optional cwd & stdin piping)
// =========================================================================
export interface InfraCliOptions {
  timeoutMs?: number
  cwd?: string
  stdin?: string
}

export async function execInfraCli(
  tool: 'docker' | 'kubectl',
  args: string[],
  timeoutOrOpts: number | InfraCliOptions = 15000
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  const opts: InfraCliOptions = typeof timeoutOrOpts === 'number' ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts || {}
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 15000, 1000), 120000)

  if (opts.stdin !== undefined) {
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      const child = spawn(tool, args, {
        cwd: opts.cwd || undefined,
        windowsHide: true,
      })
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill('SIGKILL') } catch {}
        resolve({ ok: false, stdout, stderr: stderr || `${tool} timed out after ${timeoutMs}ms`, exitCode: 124 })
      }, timeoutMs)

      child.stdout?.on('data', (chunk) => { stdout += chunk.toString() })
      child.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
      child.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ ok: false, stdout, stderr: err.message || `${tool} unavailable`, exitCode: 1 })
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const exitCode = typeof code === 'number' ? code : 1
        resolve({ ok: exitCode === 0, stdout, stderr, exitCode })
      })
      if (child.stdin) {
        child.stdin.write(opts.stdin)
        child.stdin.end()
      }
    })
  }

  try {
    const { stdout, stderr } = await execFileAsync(tool, args, {
      timeout: timeoutMs,
      cwd: opts.cwd || undefined,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    })
    return { ok: true, stdout: stdout || '', stderr: stderr || '', exitCode: 0 }
  } catch (err: any) {
    return {
      ok: false,
      stdout: err?.stdout || '',
      stderr: err?.stderr || err?.message || `${tool} unavailable`,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
    }
  }
}

// =========================================================================
// 6. PURE-JS gRPC PROTO INSPECTOR & UNARY / STREAMING CLIENT
// =========================================================================
function synthesizeProtoMessage(msgType: any, depth = 0): Record<string, any> {
  if (!msgType || depth > 4) return {}
  const fields: any[] = Array.isArray(msgType?.type?.field)
    ? msgType.type.field
    : Array.isArray(msgType?.field)
      ? msgType.field
      : []
  const sample: Record<string, any> = {}
  for (const f of fields) {
    if (!f?.name) continue
    let val: any = ''
    switch (f.type) {
      case 'TYPE_INT32':
      case 'TYPE_INT64':
      case 'TYPE_UINT32':
      case 'TYPE_UINT64':
      case 'TYPE_SINT32':
      case 'TYPE_SINT64':
      case 'TYPE_FIXED32':
      case 'TYPE_FIXED64':
        val = 1
        break
      case 'TYPE_DOUBLE':
      case 'TYPE_FLOAT':
        val = 1.0
        break
      case 'TYPE_BOOL':
        val = true
        break
      case 'TYPE_BYTES':
        val = ''
        break
      case 'TYPE_ENUM':
        val = 0
        break
      case 'TYPE_MESSAGE':
        val = {}
        break
      default:
        val = f.name === 'id' ? '123' : 'sample'
    }
    sample[f.name] = f.label === 'LABEL_REPEATED' ? [val] : val
  }
  return sample
}

export interface GrpcMethodDetail {
  name: string
  requestStream: boolean
  responseStream: boolean
  samplePayload: Record<string, any>
}

export async function inspectGrpcProto(protoPath: string): Promise<{
  ok: boolean
  services: Array<{
    name: string
    methods: string[]
  }>
  serviceMethodDetails?: Record<string, GrpcMethodDetail[]>
  error?: string
}> {
  try {
    const dir = path.dirname(protoPath)
    const packageDef = await protoLoader.load(protoPath, {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
      includeDirs: dir ? [dir] : undefined,
    })
    const services: Array<{ name: string; methods: string[] }> = []
    const serviceMethodDetails: Record<string, GrpcMethodDetail[]> = {}
    for (const [fullName, def] of Object.entries<any>(packageDef)) {
      if (def && typeof def === 'object' && !('format' in def)) {
        const methodNames = Object.keys(def).filter((k) => def[k]?.path)
        if (methodNames.length > 0) {
          serviceMethodDetails[fullName] = methodNames.map((mName) => {
            const mDef = def[mName] || {}
            return {
              name: mName,
              requestStream: Boolean(mDef.requestStream),
              responseStream: Boolean(mDef.responseStream),
              samplePayload: synthesizeProtoMessage(mDef.requestType),
            }
          })
          services.push({ name: fullName, methods: methodNames })
        }
      }
    }
    return { ok: true, services, serviceMethodDetails }
  } catch (err: any) {
    return { ok: false, services: [], error: err?.message || String(err) }
  }
}

export async function invokeGrpcUnary(options: {
  protoPath: string
  address: string
  serviceName: string
  methodName: string
  payload: Record<string, any>
  metadata?: Record<string, string>
  useTls?: boolean
  timeoutMs?: number
}): Promise<{ ok: boolean; response?: any; streamedCount?: number; latencyMs: number; error?: string }> {
  const start = Date.now()
  try {
    const dir = path.dirname(options.protoPath)
    const packageDef = await protoLoader.load(options.protoPath, {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
      includeDirs: dir ? [dir] : undefined,
    })
    const loaded: any = grpc.loadPackageDefinition(packageDef)
    const parts = options.serviceName.split('.')
    let cursor: any = loaded
    for (const p of parts) {
      cursor = cursor?.[p]
    }
    if (typeof cursor !== 'function') {
      return { ok: false, latencyMs: Date.now() - start, error: `Service "${options.serviceName}" not found in proto.` }
    }

    const svcDef = packageDef[options.serviceName] as any
    const methodDef = svcDef?.[options.methodName]
    const isResponseStream = Boolean(methodDef?.responseStream)
    const isRequestStream = Boolean(methodDef?.requestStream)

    const creds = options.useTls ? grpc.credentials.createSsl() : grpc.credentials.createInsecure()
    const client = new cursor(options.address, creds)
    const meta = new grpc.Metadata()
    for (const [k, v] of Object.entries(options.metadata || {})) {
      meta.set(k, v)
    }

    const deadline = new Date(Date.now() + Math.min(Math.max(options.timeoutMs || 15000, 1000), 60000))
    return await new Promise((resolve) => {
      if (typeof client[options.methodName] !== 'function') {
        client.close()
        resolve({ ok: false, latencyMs: Date.now() - start, error: `Method "${options.methodName}" not found.` })
        return
      }
      if (isResponseStream && !isRequestStream) {
        const items: any[] = []
        const call = client[options.methodName](options.payload || {}, meta, { deadline })
        call.on('data', (chunk: any) => {
          items.push(chunk)
        })
        call.on('error', (err: any) => {
          try { client.close() } catch {}
          resolve({
            ok: items.length > 0,
            response: items.length > 0 ? items : undefined,
            streamedCount: items.length,
            latencyMs: Date.now() - start,
            error: err?.details || err?.message || String(err),
          })
        })
        call.on('end', () => {
          try { client.close() } catch {}
          resolve({ ok: true, response: items, streamedCount: items.length, latencyMs: Date.now() - start })
        })
        return
      }
      if (isRequestStream) {
        const call = client[options.methodName](meta, { deadline }, (err: any, response: any) => {
          try { client.close() } catch {}
          if (err) {
            resolve({ ok: false, latencyMs: Date.now() - start, error: err.details || err.message || String(err) })
          } else {
            resolve({ ok: true, response, latencyMs: Date.now() - start })
          }
        })
        const items = Array.isArray(options.payload) ? options.payload : [options.payload || {}]
        for (const item of items) {
          call.write?.(item)
        }
        call.end?.()
        return
      }

      client[options.methodName](options.payload || {}, meta, { deadline }, (err: any, response: any) => {
        try {
          client.close()
        } catch {}
        if (err) {
          resolve({ ok: false, latencyMs: Date.now() - start, error: err.details || err.message || String(err) })
        } else {
          resolve({ ok: true, response, latencyMs: Date.now() - start })
        }
      })
    })
  } catch (err: any) {
    return { ok: false, latencyMs: Date.now() - start, error: err?.message || String(err) }
  }
}

// =========================================================================
// 7. PURE-NODE REAL SMTP ESMTP/STARTTLS DIAGNOSTIC CLIENT
// =========================================================================
export async function sendSmtpDiagnostic(options: {
  host: string
  port: number
  security: 'starttls' | 'ssl' | 'none'
  username?: string
  password?: string
  from: string
  to: string
  subject: string
  body: string
  timeoutMs?: number
}): Promise<{ ok: boolean; transcript: Array<{ type: 'info' | 'client' | 'server'; text: string }>; error?: string }> {
  const transcript: Array<{ type: 'info' | 'client' | 'server'; text: string }> = []
  const timeoutMs = Math.min(Math.max(options.timeoutMs || 15000, 2000), 60000)

  const readReply = (sock: net.Socket): Promise<{ code: number; text: string }> =>
    new Promise((resolve, reject) => {
      let buf = ''
      const onData = (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        const lines = buf.split(/\r?\n/).filter(Boolean)
        const last = lines[lines.length - 1]
        if (last && /^\d{3}\s/.test(last)) {
          cleanup()
          const text = lines.join('\n')
          transcript.push({ type: 'server', text })
          resolve({ code: Number(last.slice(0, 3)), text })
        }
      }
      const onErr = (e: Error) => {
        cleanup()
        reject(e)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('SMTP server reply timeout'))
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        sock.off('data', onData)
        sock.off('error', onErr)
      }
      sock.on('data', onData)
      sock.once('error', onErr)
    })

  const sendCmd = async (sock: net.Socket, cmd: string, redactedLog?: string) => {
    transcript.push({ type: 'client', text: redactedLog || cmd })
    sock.write(cmd + '\r\n', 'utf8')
    return readReply(sock)
  }

  let sock: net.Socket | null = null
  try {
    transcript.push({ type: 'info', text: `Connecting to ${options.host}:${options.port} (${options.security.toUpperCase()})...` })
    sock = await new Promise<net.Socket>((resolve, reject) => {
      const s =
        options.security === 'ssl'
          ? tls.connect({ host: options.host, port: options.port, rejectUnauthorized: false })
          : net.createConnection({ host: options.host, port: options.port })
      const t = setTimeout(() => {
        s.destroy()
        reject(new Error('SMTP connection timeout'))
      }, timeoutMs)
      s.once(options.security === 'ssl' ? 'secureConnect' : 'connect', () => {
        clearTimeout(t)
        resolve(s)
      })
      s.once('error', (err) => {
        clearTimeout(t)
        reject(err)
      })
    })

    const greeting = await readReply(sock)
    if (greeting.code >= 400) throw new Error(greeting.text)

    await sendCmd(sock, 'EHLO indoctrinated.local')

    if (options.security === 'starttls') {
      const st = await sendCmd(sock, 'STARTTLS')
      if (st.code !== 220) throw new Error(`STARTTLS rejected: ${st.text}`)
      sock = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const upgraded = tls.connect({ socket: sock!, servername: options.host, rejectUnauthorized: false }, () =>
          resolve(upgraded)
        )
        upgraded.once('error', reject)
      })
      await sendCmd(sock, 'EHLO indoctrinated.local')
    }

    if (options.username && options.password) {
      const auth = await sendCmd(sock, 'AUTH LOGIN')
      if (auth.code === 334) {
        await sendCmd(sock, Buffer.from(options.username, 'utf8').toString('base64'), '<BASE64 USERNAME>')
        const passRes = await sendCmd(sock, Buffer.from(options.password, 'utf8').toString('base64'), '<REDACTED PASSWORD>')
        if (passRes.code !== 235) throw new Error(`Authentication failed: ${passRes.text}`)
      } else {
        // Fallback to AUTH PLAIN (RFC 4616)
        const plainToken = Buffer.from(`\0${options.username}\0${options.password}`, 'utf8').toString('base64')
        const plainRes = await sendCmd(sock, `AUTH PLAIN ${plainToken}`, 'AUTH PLAIN <REDACTED>')
        if (plainRes.code !== 235) throw new Error(`SMTP AUTH failed: ${plainRes.text}`)
      }
    }

    const mf = await sendCmd(sock, `MAIL FROM:<${options.from}>`)
    if (mf.code >= 400) throw new Error(mf.text)
    const rt = await sendCmd(sock, `RCPT TO:<${options.to}>`)
    if (rt.code >= 400) throw new Error(rt.text)
    const dt = await sendCmd(sock, 'DATA')
    if (dt.code !== 354) throw new Error(dt.text)

    const isHtml = /<[a-z][\s\S]*>/i.test(options.body)
    const payload = [
      `From: ${options.from}`,
      `To: ${options.to}`,
      `Subject: ${options.subject}`,
      `MIME-Version: 1.0`,
      `Content-Type: ${isHtml ? 'text/html' : 'text/plain'}; charset=UTF-8`,
      '',
      options.body.replace(/^\./gm, '..'),
      '.',
    ].join('\r\n')

    const sent = await sendCmd(sock, payload, `<DATA ${payload.length} bytes>`)
    if (sent.code >= 400) throw new Error(sent.text)

    await sendCmd(sock, 'QUIT').catch(() => {})
    return { ok: true, transcript }
  } catch (err: any) {
    return { ok: false, transcript, error: err?.message || String(err) }
  } finally {
    try {
      sock?.destroy()
    } catch {}
  }
}

// =========================================================================
// 8. REAL WEBSOCKET & RAW TCP SESSIONS MANAGER
// =========================================================================
class InfraSocketManager {
  private wsSessions = new Map<string, WebSocket>()
  private tcpSessions = new Map<string, net.Socket>()
  private getWin: () => BrowserWindow | null = () => null

  public setWindowGetter(fn: () => BrowserWindow | null): void {
    this.getWin = fn
  }

  private emit(channel: string, payload: any): void {
    try {
      this.getWin()?.webContents.send(channel, payload)
    } catch {
      // Window closed
    }
  }

  public async wsConnect(options: {
    id: string
    url: string
    headers?: Record<string, string>
    protocols?: string | string[]
  }): Promise<{ ok: boolean; error?: string }> {
    this.wsDisconnect(options.id)
    return new Promise((resolve) => {
      try {
        const ws = options.protocols
          ? new WebSocket(options.url, options.protocols, { headers: options.headers })
          : new WebSocket(options.url, { headers: options.headers })
        let settled = false

        ws.once('open', () => {
          settled = true
          this.wsSessions.set(options.id, ws)
          this.emit('infra:wsEvent', { id: options.id, type: 'open' })
          resolve({ ok: true })
        })

        ws.on('message', (data, isBinary) => {
          const buf = Buffer.from(data as any)
          const text = isBinary
            ? `[Binary ${buf.byteLength} bytes] ${buf.toString('hex').slice(0, 4096)}`
            : String(data)
          this.emit('infra:wsEvent', {
            id: options.id,
            type: 'message',
            data: text,
            hex: buf.toString('hex').slice(0, 4096),
            byteLength: buf.byteLength,
            isBinary,
          })
        })

        ws.on('pong', (data) => {
          this.emit('infra:wsEvent', { id: options.id, type: 'pong', data: String(data || '') })
        })

        ws.on('close', (code, reason) => {
          this.wsSessions.delete(options.id)
          this.emit('infra:wsEvent', { id: options.id, type: 'close', code, reason: String(reason || '') })
        })

        ws.on('error', (err) => {
          if (!settled) {
            settled = true
            resolve({ ok: false, error: err.message })
          }
          this.emit('infra:wsEvent', { id: options.id, type: 'error', error: err.message })
        })
      } catch (err: any) {
        resolve({ ok: false, error: err?.message || String(err) })
      }
    })
  }

  public wsSend(id: string, payload: string, isBinaryHex = false): boolean {
    const ws = this.wsSessions.get(id)
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    if (isBinaryHex) {
      const cleaned = payload.replace(/\s+/g, '')
      if (!/^[0-9a-fA-F]*$/.test(cleaned) || cleaned.length % 2 !== 0) {
        return false
      }
      ws.send(Buffer.from(cleaned, 'hex'))
      return true
    }
    ws.send(payload)
    return true
  }

  public wsPing(id: string): boolean {
    const ws = this.wsSessions.get(id)
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    ws.ping()
    return true
  }

  public wsDisconnect(id: string): boolean {
    const ws = this.wsSessions.get(id)
    if (!ws) return false
    this.wsSessions.delete(id)
    try {
      ws.close()
    } catch {}
    return true
  }

  public async tcpConnect(options: {
    id: string
    host: string
    port: number
    useTls?: boolean
  }): Promise<{ ok: boolean; error?: string; tlsInfo?: Record<string, any> }> {
    this.tcpDisconnect(options.id)
    return new Promise((resolve) => {
      const sock = options.useTls
        ? tls.connect({ host: options.host, port: options.port, servername: options.host, rejectUnauthorized: false })
        : net.createConnection({ host: options.host, port: options.port })

      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          sock.destroy()
          resolve({ ok: false, error: 'TCP connection timed out' })
        }
      }, 8000)

      sock.once(options.useTls ? 'secureConnect' : 'connect', () => {
        clearTimeout(timer)
        settled = true
        this.tcpSessions.set(options.id, sock)
        let tlsInfo: Record<string, any> | undefined
        if (options.useTls && sock instanceof tls.TLSSocket) {
          const cert = sock.getPeerCertificate()
          const cipher = sock.getCipher()
          tlsInfo = {
            authorized: sock.authorized,
            authorizationError: sock.authorizationError ? String(sock.authorizationError) : undefined,
            protocol: sock.getProtocol(),
            cipher: cipher ? `${cipher.name} (${cipher.version})` : undefined,
            subject: cert?.subject?.CN || (cert?.subject ? JSON.stringify(cert.subject) : undefined),
            issuer: cert?.issuer?.CN || (cert?.issuer ? JSON.stringify(cert.issuer) : undefined),
            validFrom: cert?.valid_from,
            validTo: cert?.valid_to,
            fingerprint256: cert?.fingerprint256,
            subjectAltName: cert?.subjectaltname,
          }
        }
        this.emit('infra:tcpEvent', { id: options.id, type: 'open', tlsInfo })
        resolve({ ok: true, tlsInfo })
      })

      sock.on('data', (chunk: Buffer) => {
        this.emit('infra:tcpEvent', { id: options.id, type: 'data', data: chunk.toString('utf8') })
      })

      sock.on('close', () => {
        this.tcpSessions.delete(options.id)
        this.emit('infra:tcpEvent', { id: options.id, type: 'close' })
      })

      sock.on('error', (err) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          resolve({ ok: false, error: err.message })
        }
        this.emit('infra:tcpEvent', { id: options.id, type: 'error', error: err.message })
      })
    })
  }

  public tcpSend(id: string, data: string): boolean {
    const sock = this.tcpSessions.get(id)
    if (!sock || sock.destroyed) return false
    sock.write(data, 'utf8')
    return true
  }

  public tcpDisconnect(id: string): boolean {
    const sock = this.tcpSessions.get(id)
    if (!sock) return false
    this.tcpSessions.delete(id)
    try {
      sock.destroy()
    } catch {}
    return true
  }

  private sseSessions = new Map<string, AbortController>()

  public async sseConnect(options: {
    id: string
    url: string
    headers?: Record<string, string>
  }): Promise<{ ok: boolean; status?: number; error?: string }> {
    this.sseDisconnect(options.id)
    const ac = new AbortController()
    this.sseSessions.set(options.id, ac)
    try {
      const resp = await fetch(options.url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...(options.headers || {}),
        },
        signal: ac.signal,
      })
      if (!resp.ok || !resp.body) {
        this.sseSessions.delete(options.id)
        return { ok: false, status: resp.status, error: `HTTP ${resp.status} ${resp.statusText}` }
      }
      this.emit('infra:sseEvent', { id: options.id, type: 'open', status: resp.status })

      // Stream SSE events asynchronously in background
      ;(async () => {
        const reader = resp.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let curEvent = 'message'
        let curEventId: string | undefined
        let curData: string[] = []
        const flushEvent = () => {
          if (curData.length > 0) {
            this.emit('infra:sseEvent', {
              id: options.id,
              type: 'message',
              eventName: curEvent,
              eventId: curEventId,
              data: curData.join('\n'),
            })
            curEvent = 'message'
            curData = []
          }
        }
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) {
              if (buffer.trim()) {
                for (const remLine of buffer.split(/\r?\n/)) {
                  if (remLine.startsWith('event:')) curEvent = remLine.slice(6).trim() || 'message'
                  else if (remLine.startsWith('id:')) curEventId = remLine.slice(3).trim()
                  else if (remLine.startsWith('data:')) curData.push(remLine.slice(5).replace(/^ /, ''))
                }
              }
              flushEvent()
              break
            }
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split(/\r?\n/)
            buffer = lines.pop() || ''
            for (const line of lines) {
              if (line === '') {
                flushEvent()
              } else if (line.startsWith('event:')) {
                curEvent = line.slice(6).trim() || 'message'
              } else if (line.startsWith('id:')) {
                curEventId = line.slice(3).trim()
              } else if (line.startsWith('retry:')) {
                const retryMs = parseInt(line.slice(6).trim(), 10)
                if (Number.isFinite(retryMs)) {
                  this.emit('infra:sseEvent', { id: options.id, type: 'retry', retryMs })
                }
              } else if (line.startsWith('data:')) {
                curData.push(line.slice(5).replace(/^ /, ''))
              }
            }
          }
        } catch (err: any) {
          if (err?.name !== 'AbortError') {
            this.emit('infra:sseEvent', { id: options.id, type: 'error', error: err?.message || String(err) })
          }
        } finally {
          this.sseSessions.delete(options.id)
          this.emit('infra:sseEvent', { id: options.id, type: 'close' })
        }
      })()

      return { ok: true, status: resp.status }
    } catch (err: any) {
      this.sseSessions.delete(options.id)
      return { ok: false, error: err?.message || String(err) }
    }
  }

  public sseDisconnect(id: string): boolean {
    const ac = this.sseSessions.get(id)
    if (!ac) return false
    try { ac.abort() } catch {}
    this.sseSessions.delete(id)
    return true
  }

  public disposeAll(): void {
    for (const id of Array.from(this.wsSessions.keys())) this.wsDisconnect(id)
    for (const id of Array.from(this.tcpSessions.keys())) this.tcpDisconnect(id)
    for (const id of Array.from(this.redisSubSessions.keys())) this.redisUnsubscribe(id)
    for (const id of Array.from(this.sseSessions.keys())) this.sseDisconnect(id)
    void realMockHttpServer.stop()
    void realMockWsServer.stop()
    sshTunnelManager.disposeAll()
    infraPtyManager.disposeAll()
    infraProcessStreamer.disposeAll()
    sqliteWasmService.disposeAll()
  }

  private redisSubSessions = new Map<string, net.Socket>()

  public async redisSubscribe(options: {
    id: string
    host: string
    port: number
    password?: string
    tls?: boolean
    channel: string
  }): Promise<{ ok: boolean; error?: string }> {
    this.redisUnsubscribe(options.id)
    return new Promise((resolve) => {
      const sock: net.Socket = options.tls
        ? tls.connect({ host: options.host, port: options.port, rejectUnauthorized: false })
        : net.createConnection({ host: options.host, port: options.port })
      let settled = false
      let buf = Buffer.alloc(0)
      const connectEvent = options.tls ? 'secureConnect' : 'connect'

      sock.once(connectEvent, () => {
        this.redisSubSessions.set(options.id, sock)
        if (options.password) sock.write(encodeRespCommand(['AUTH', options.password]), 'utf8')
        sock.write(encodeRespCommand(['SUBSCRIBE', options.channel]), 'utf8')
        if (!settled) {
          settled = true
          resolve({ ok: true })
        }
      })

      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        let cursor = 0
        while (cursor < buf.length) {
          const parsed = parseRespValue(buf, cursor)
          if (!parsed) break
          cursor = parsed.nextOffset
          const val = parsed.value
          if (Array.isArray(val) && val[0] === 'message' && val.length >= 3) {
            this.emit('infra:redisPubSubEvent', {
              id: options.id,
              type: 'message',
              channel: String(val[1]),
              payload: String(val[2]),
              timestamp: new Date().toLocaleTimeString(),
            })
          }
        }
        if (cursor > 0) buf = buf.subarray(cursor)
      })

      sock.on('error', (err) => {
        this.redisSubSessions.delete(options.id)
        this.emit('infra:redisPubSubEvent', { id: options.id, type: 'error', error: err.message })
        if (!settled) {
          settled = true
          resolve({ ok: false, error: err.message })
        }
      })

      sock.on('close', () => {
        this.redisSubSessions.delete(options.id)
        this.emit('infra:redisPubSubEvent', { id: options.id, type: 'close' })
      })
    })
  }

  public redisUnsubscribe(id: string): boolean {
    const s = this.redisSubSessions.get(id)
    if (!s) return false
    try {
      s.destroy()
    } catch {}
    this.redisSubSessions.delete(id)
    return true
  }
}

// =========================================================================
// 9. REAL OPENSSH / SFTP / SCP CLIENT (uses built-in OS OpenSSH binaries)
// =========================================================================
export interface SshConnSpec {
  host: string
  port?: number
  username: string
  keyPath?: string
  timeoutMs?: number
}

function buildSshBaseArgs(spec: SshConnSpec, portFlag: '-p' | '-P' = '-p'): string[] {
  const args = [
    portFlag,
    String(spec.port || 22),
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ConnectTimeout=8',
  ]
  if (spec.keyPath?.trim()) {
    args.push('-i', spec.keyPath.trim())
  }
  return args
}

function shellQuotePosix(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

export async function execSshCommand(
  spec: SshConnSpec & { command: string }
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number; latencyMs: number }> {
  const start = Date.now()
  const timeout = Math.min(Math.max(spec.timeoutMs ?? 20000, 1000), 60000)
  const args = [...buildSshBaseArgs(spec, '-p'), `${spec.username}@${spec.host}`, spec.command]
  try {
    const { stdout, stderr } = await execFileAsync('ssh', args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    })
    return { ok: true, stdout: stdout || '', stderr: stderr || '', exitCode: 0, latencyMs: Date.now() - start }
  } catch (err: any) {
    return {
      ok: false,
      stdout: err?.stdout || '',
      stderr: err?.stderr || err?.message || 'SSH execution failed',
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      latencyMs: Date.now() - start,
    }
  }
}

export interface SftpEntry {
  name: string
  type: 'file' | 'directory'
  size: string
  permissions: string
  modified: string
}

export function parsePosixLsOutput(stdout: string): SftpEntry[] {
  const entries: SftpEntry[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('total ') || line.startsWith('sftp>')) continue
    const m = line.match(
      /^([d\-lcbps][rwxstST\-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+((?:[A-Za-z]{3}\s+\d+\s+[\d:]+|\d{4}-\d{2}-\d{2}\s+[\d:]+))\s+(.+)$/
    )
    if (!m) continue
    const perms = m[1]
    const bytes = Number(m[2])
    const modified = m[3]
    const rawName = m[4]
    const symlinkTarget = rawName.includes(' -> ') ? rawName.split(' -> ').pop() || '' : ''
    const name = rawName.replace(/\s+->\s+.*$/, '')
    if (name === '.') continue
    const isDir = perms.startsWith('d') || (perms.startsWith('l') && symlinkTarget.endsWith('/'))
    const size =
      isDir
        ? '--'
        : bytes >= 1024 * 1024
        ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
        : bytes >= 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${bytes} B`
    entries.push({
      name,
      type: isDir ? 'directory' : 'file',
      size,
      permissions: perms,
      modified,
    })
  }
  return entries
}

export async function sftpListDir(
  spec: SshConnSpec & { remotePath: string }
): Promise<{ ok: boolean; entries: SftpEntry[]; error?: string }> {
  const res = await execSshCommand({
    ...spec,
    command: `ls -la ${shellQuotePosix(spec.remotePath || '.')}`,
  })
  if (!res.ok) return { ok: false, entries: [], error: res.stderr }
  return { ok: true, entries: parsePosixLsOutput(res.stdout) }
}

export async function sftpReadFile(
  spec: SshConnSpec & { remoteFile: string }
): Promise<{ ok: boolean; content?: string; error?: string }> {
  const res = await execSshCommand({
    ...spec,
    command: `cat ${shellQuotePosix(spec.remoteFile)}`,
  })
  if (!res.ok) return { ok: false, error: res.stderr }
  return { ok: true, content: res.stdout }
}

export async function sftpWriteFile(
  spec: SshConnSpec & { remoteFile: string; content: string }
): Promise<{ ok: boolean; error?: string }> {
  const args = [...buildSshBaseArgs(spec, '-p'), `${spec.username}@${spec.host}`, `cat > ${shellQuotePosix(spec.remoteFile)}`]
  return new Promise((resolve) => {
    let stderr = ''
    const child = spawn('ssh', args, { windowsHide: true })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      resolve({ ok: false, error: 'SFTP write timed out' })
    }, spec.timeoutMs ?? 20000)
    child.stderr?.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, error: err.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? { ok: true } : { ok: false, error: stderr || `ssh exited with ${code}` })
    })
    child.stdin?.write(spec.content, 'utf8')
    child.stdin?.end()
  })
}

export async function sftpTransferScp(
  direction: 'upload' | 'download',
  spec: SshConnSpec & { localPath: string; remotePath: string }
): Promise<{ ok: boolean; error?: string }> {
  const remoteTarget = `${spec.username}@${spec.host}:${spec.remotePath}`
  const args =
    direction === 'upload'
      ? [...buildSshBaseArgs(spec, '-P'), spec.localPath, remoteTarget]
      : [...buildSshBaseArgs(spec, '-P'), remoteTarget, spec.localPath]
  try {
    await execFileAsync('scp', args, { timeout: spec.timeoutMs ?? 60000, windowsHide: true })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.stderr || err?.message || `scp ${direction} failed` }
  }
}

export async function sftpDeleteFile(
  spec: SshConnSpec & { remoteFile: string }
): Promise<{ ok: boolean; error?: string }> {
  const res = await execSshCommand({
    ...spec,
    command: `rm -f ${shellQuotePosix(spec.remoteFile)}`,
  })
  return res.ok ? { ok: true } : { ok: false, error: res.stderr }
}

// =========================================================================
// 10. REAL RFC 959 FTP CLIENT (Pure Node.js net.Socket — PASV LIST/RETR/STOR/DELE)
// =========================================================================
export interface FtpConnSpec {
  host: string
  port?: number
  username: string
  password?: string
  timeoutMs?: number
}

function parsePasvResponse(replyText: string, fallbackHost: string): { host: string; port: number } | null {
  const m = replyText.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/)
  if (!m) return null
  const ip = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`
  const port = Number(m[5]) * 256 + Number(m[6])
  return { host: ip === '0.0.0.0' ? fallbackHost : ip, port }
}

async function withFtpSession<T>(
  spec: FtpConnSpec,
  action: (helpers: {
    sendCmd: (cmd: string) => Promise<{ code: number; text: string }>
    openPasvSocket: () => Promise<net.Socket>
  }) => Promise<T>
): Promise<T> {
  const timeout = Math.min(Math.max(spec.timeoutMs ?? 15000, 1000), 60000)
  const port = Number(spec.port) || 21
  const ctrl = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ host: spec.host, port })
    const timer = setTimeout(() => { s.destroy(); reject(new Error('FTP connection timed out')) }, timeout)
    s.once('connect', () => { clearTimeout(timer); resolve(s) })
    s.once('error', (err) => { clearTimeout(timer); reject(err) })
  })

  let buffer = ''
  const readReply = (): Promise<{ code: number; text: string }> =>
    new Promise((resolve, reject) => {
      const checkBuffer = (): boolean => {
        const lines = buffer.split(/\r?\n/)
        for (let i = 0; i < lines.length - 1; i++) {
          const m = lines[i].match(/^(\d{3}) (.*)$/)
          if (m) {
            const consumed = lines.slice(0, i + 1).join('\n')
            buffer = lines.slice(i + 1).join('\n')
            resolve({ code: Number(m[1]), text: consumed.trim() })
            return true
          }
        }
        return false
      }
      if (checkBuffer()) return
      const timer = setTimeout(() => { cleanup(); reject(new Error('FTP reply timeout')) }, timeout)
      const onData = (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        if (checkBuffer()) cleanup()
      }
      const onErr = (err: Error) => { cleanup(); reject(err) }
      const onClose = () => { cleanup(); reject(new Error('FTP control socket closed unexpectedly')) }
      const cleanup = () => {
        clearTimeout(timer)
        ctrl.off('data', onData)
        ctrl.off('error', onErr)
        ctrl.off('close', onClose)
      }
      ctrl.on('data', onData)
      ctrl.once('error', onErr)
      ctrl.once('close', onClose)
    })

  const sendCmd = async (cmd: string) => {
    ctrl.write(`${cmd}\r\n`, 'utf8')
    return readReply()
  }

  const openPasvSocket = async (): Promise<net.Socket> => {
    const pasv = await sendCmd('PASV')
    if (pasv.code !== 227) throw new Error(`FTP PASV failed: ${pasv.text}`)
    const target = parsePasvResponse(pasv.text, spec.host)
    if (!target) throw new Error(`Unable to parse FTP PASV endpoint: ${pasv.text}`)
    return new Promise<net.Socket>((resolve, reject) => {
      const ds = net.createConnection({ host: target.host, port: target.port })
      const timer = setTimeout(() => { ds.destroy(); reject(new Error('FTP data channel timeout')) }, timeout)
      ds.once('connect', () => { clearTimeout(timer); resolve(ds) })
      ds.once('error', (err) => { clearTimeout(timer); reject(err) })
    })
  }

  try {
    const greeting = await readReply()
    if (greeting.code >= 400) throw new Error(`FTP greeting error: ${greeting.text}`)
    const uRes = await sendCmd(`USER ${spec.username || 'anonymous'}`)
    if (uRes.code === 331) {
      const pRes = await sendCmd(`PASS ${spec.password || ''}`)
      if (pRes.code >= 400) throw new Error(`FTP authentication failed: ${pRes.text}`)
    } else if (uRes.code >= 400) {
      throw new Error(`FTP USER rejected: ${uRes.text}`)
    }
    await sendCmd('TYPE I').catch(() => {})
    return await action({ sendCmd, openPasvSocket })
  } finally {
    try { ctrl.end('QUIT\r\n') } catch {}
    setTimeout(() => { try { ctrl.destroy() } catch {} }, 50).unref?.()
  }
}

export async function ftpListDir(
  spec: FtpConnSpec & { remotePath: string }
): Promise<{ ok: boolean; entries: SftpEntry[]; error?: string }> {
  try {
    const entries = await withFtpSession(spec, async ({ sendCmd, openPasvSocket }) => {
      if (spec.remotePath?.trim()) {
        const cwd = await sendCmd(`CWD ${spec.remotePath.trim()}`)
        if (cwd.code >= 400) throw new Error(`FTP CWD failed: ${cwd.text}`)
      }
      const dataSock = await openPasvSocket()
      const chunks: Buffer[] = []
      const done = new Promise<string>((resolve, reject) => {
        dataSock.on('data', (c: Buffer) => chunks.push(c))
        dataSock.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        dataSock.once('error', reject)
      })
      const listRes = await sendCmd('LIST')
      if (listRes.code >= 400) {
        dataSock.destroy()
        throw new Error(`FTP LIST failed: ${listRes.text}`)
      }
      const rawListing = await done
      const parsed = parsePosixLsOutput(rawListing)
      if (parsed.length > 0) return parsed
      // Fallback for non-POSIX FTP servers returning plain lines
      return rawListing
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && l !== '.' && l !== '..')
        .map((name) => ({ name, type: 'file' as const, size: '--', permissions: '-rw-r--r--', modified: '' }))
    })
    return { ok: true, entries }
  } catch (err: any) {
    return { ok: false, entries: [], error: err?.message || String(err) }
  }
}

export async function ftpReadFile(
  spec: FtpConnSpec & { remoteFile: string }
): Promise<{ ok: boolean; content?: string; error?: string }> {
  try {
    const content = await withFtpSession(spec, async ({ sendCmd, openPasvSocket }) => {
      const dataSock = await openPasvSocket()
      const chunks: Buffer[] = []
      const done = new Promise<string>((resolve, reject) => {
        dataSock.on('data', (c: Buffer) => chunks.push(c))
        dataSock.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        dataSock.once('error', reject)
      })
      const retr = await sendCmd(`RETR ${spec.remoteFile}`)
      if (retr.code >= 400) {
        dataSock.destroy()
        throw new Error(`FTP RETR failed: ${retr.text}`)
      }
      return await done
    })
    return { ok: true, content }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export async function ftpWriteFile(
  spec: FtpConnSpec & { remoteFile: string; content: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    await withFtpSession(spec, async ({ sendCmd, openPasvSocket }) => {
      const dataSock = await openPasvSocket()
      const stor = await sendCmd(`STOR ${spec.remoteFile}`)
      if (stor.code >= 400) {
        dataSock.destroy()
        throw new Error(`FTP STOR failed: ${stor.text}`)
      }
      await new Promise<void>((resolve, reject) => {
        dataSock.once('error', reject)
        dataSock.end(Buffer.from(spec.content, 'utf8'), () => resolve())
      })
    })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export async function ftpDeleteFile(
  spec: FtpConnSpec & { remoteFile: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    await withFtpSession(spec, async ({ sendCmd }) => {
      const res = await sendCmd(`DELE ${spec.remoteFile}`)
      if (res.code >= 400) throw new Error(`FTP DELE failed: ${res.text}`)
    })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

class RealMockWsServer {
  private wss: WebSocketServer | null = null
  private port = 4041
  private echoMode = true
  private autoReply: string = ''
  private onServerEvent?: (ev: any) => void

  public setEventCallback(cb: (ev: any) => void): void {
    this.onServerEvent = cb
  }

  public async start(options: {
    port?: number
    echoMode?: boolean
    autoReply?: string
  }): Promise<{ running: boolean; port: number; clients: number; error?: string }> {
    await this.stop()
    const port = options.port || 4041
    this.echoMode = options.echoMode !== false
    this.autoReply = options.autoReply || ''
    return new Promise((resolve) => {
      try {
        const wss = new WebSocketServer({ host: '127.0.0.1', port })
        wss.once('listening', () => {
          this.wss = wss
          this.port = port
          this.onServerEvent?.({ type: 'started', port })
          resolve({ running: true, port, clients: 0 })
        })
        wss.once('error', (err: any) => {
          resolve({ running: false, port, clients: 0, error: err?.message || String(err) })
        })
        wss.on('connection', (client, req) => {
          const clientAddr = `${req.socket.remoteAddress || '127.0.0.1'}:${req.socket.remotePort || ''}`
          this.onServerEvent?.({
            type: 'client_connected',
            clientCount: wss.clients.size,
            info: `Client connected (${clientAddr})`,
          })
          client.on('message', (data, isBinary) => {
            const text = isBinary ? `[Binary ${Buffer.byteLength(data as any)} bytes] ${Buffer.from(data as any).toString('hex')}` : String(data)
            this.onServerEvent?.({
              type: 'client_message',
              data: text,
              clientCount: wss.clients.size,
            })
            if (this.echoMode) {
              const reply = this.autoReply
                ? this.autoReply.replace(/\{\{message\}\}/g, text).replace(/\{\{timestamp\}\}/g, new Date().toISOString())
                : `[Echo] ${text}`
              if (client.readyState === WebSocket.OPEN) {
                client.send(reply)
              }
            }
          })
          client.on('close', () => {
            this.onServerEvent?.({
              type: 'client_disconnected',
              clientCount: wss.clients.size,
              info: `Client disconnected (${clientAddr})`,
            })
          })
        })
      } catch (err: any) {
        resolve({ running: false, port, clients: 0, error: err?.message || String(err) })
      }
    })
  }

  public broadcast(message: string): { sent: number } {
    if (!this.wss) return { sent: 0 }
    let sent = 0
    for (const c of this.wss.clients) {
      if (c.readyState === WebSocket.OPEN) {
        c.send(message)
        sent++
      }
    }
    return { sent }
  }

  public async stop(): Promise<boolean> {
    if (!this.wss) return true
    const s = this.wss
    this.wss = null
    return new Promise((resolve) => {
      try {
        for (const c of s.clients) c.terminate()
        s.close(() => resolve(true))
      } catch {
        resolve(true)
      }
    })
  }

  public getStatus(): { running: boolean; port: number; clients: number } {
    return {
      running: this.wss !== null,
      port: this.port,
      clients: this.wss ? this.wss.clients.size : 0,
    }
  }
}

export async function sftpMkdir(
  spec: SshConnSpec & { remoteDir: string }
): Promise<{ ok: boolean; error?: string }> {
  const res = await execSshCommand({
    ...spec,
    command: `mkdir -p ${shellQuotePosix(spec.remoteDir)}`,
  })
  return res.ok ? { ok: true } : { ok: false, error: res.stderr }
}

export async function sftpRename(
  spec: SshConnSpec & { fromPath: string; toPath: string }
): Promise<{ ok: boolean; error?: string }> {
  const res = await execSshCommand({
    ...spec,
    command: `mv ${shellQuotePosix(spec.fromPath)} ${shellQuotePosix(spec.toPath)}`,
  })
  return res.ok ? { ok: true } : { ok: false, error: res.stderr }
}

export async function ftpDownloadBinary(
  spec: FtpConnSpec & { remoteFile: string; localPath: string }
): Promise<{ ok: boolean; bytes?: number; error?: string }> {
  try {
    const buf = await withFtpSession(spec, async ({ sendCmd, openPasvSocket }) => {
      const dataSock = await openPasvSocket()
      const chunks: Buffer[] = []
      const done = new Promise<Buffer>((resolve, reject) => {
        dataSock.on('data', (c: Buffer) => chunks.push(c))
        dataSock.once('end', () => resolve(Buffer.concat(chunks)))
        dataSock.once('error', reject)
      })
      const retr = await sendCmd(`RETR ${spec.remoteFile}`)
      if (retr.code >= 400) {
        dataSock.destroy()
        throw new Error(`FTP RETR failed: ${retr.text}`)
      }
      return await done
    })
    await fs.promises.writeFile(spec.localPath, buf)
    return { ok: true, bytes: buf.byteLength }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export async function ftpUploadBinary(
  spec: FtpConnSpec & { localPath: string; remoteFile: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    const buf = await fs.promises.readFile(spec.localPath)
    await withFtpSession(spec, async ({ sendCmd, openPasvSocket }) => {
      const dataSock = await openPasvSocket()
      const stor = await sendCmd(`STOR ${spec.remoteFile}`)
      if (stor.code >= 400) {
        dataSock.destroy()
        throw new Error(`FTP STOR failed: ${stor.text}`)
      }
      await new Promise<void>((resolve, reject) => {
        dataSock.once('error', reject)
        dataSock.end(buf, () => resolve())
      })
    })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export interface SshConfigHostEntry {
  alias: string
  hostName: string
  port: number
  user: string
  identityFile?: string
}

export async function readSshConfigHosts(): Promise<{ ok: boolean; entries: SshConfigHostEntry[]; error?: string }> {
  try {
    const configPath = path.join(os.homedir(), '.ssh', 'config')
    if (!fs.existsSync(configPath)) return { ok: true, entries: [] }
    const content = await fs.promises.readFile(configPath, 'utf8')
    const entries: SshConfigHostEntry[] = []
    let current: Partial<SshConfigHostEntry> | null = null
    const pushCurrent = () => {
      if (current?.alias && !current.alias.includes('*') && !current.alias.includes('?')) {
        entries.push({
          alias: current.alias,
          hostName: current.hostName || current.alias,
          port: current.port || 22,
          user: current.user || os.userInfo().username || 'root',
          identityFile: current.identityFile,
        })
      }
    }
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim()
      if (!line) continue
      const match = line.match(/^(\S+)\s+(.+)$/)
      if (!match) continue
      const key = match[1].toLowerCase()
      const val = match[2].trim().replace(/^["']|["']$/g, '')
      if (key === 'host') {
        pushCurrent()
        current = { alias: val.split(/\s+/)[0] }
      } else if (current) {
        if (key === 'hostname') current.hostName = val
        else if (key === 'port') current.port = parseInt(val, 10) || 22
        else if (key === 'user') current.user = val
        else if (key === 'identityfile') {
          current.identityFile = val.startsWith('~') ? path.join(os.homedir(), val.slice(1)) : val
        }
      }
    }
    pushCurrent()
    return { ok: true, entries }
  } catch (err: any) {
    return { ok: false, entries: [], error: err?.message || String(err) }
  }
}

export async function readKnownHosts(): Promise<{ ok: boolean; entries: Array<{ host: string; keyType: string; preview: string }>; error?: string }> {
  try {
    const khPath = path.join(os.homedir(), '.ssh', 'known_hosts')
    if (!fs.existsSync(khPath)) return { ok: true, entries: [] }
    const raw = await fs.promises.readFile(khPath, 'utf8')
    const entries = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((line) => {
        const parts = line.split(/\s+/)
        return {
          host: parts[0] || '',
          keyType: parts[1] || '',
          preview: parts[2] ? `${parts[2].slice(0, 18)}…${parts[2].slice(-10)}` : '',
        }
      })
      .filter((e) => e.host)
    return { ok: true, entries }
  } catch (err: any) {
    return { ok: false, entries: [], error: err?.message || String(err) }
  }
}

export async function removeKnownHost(host: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await execFileAsync('ssh-keygen', ['-R', host], { windowsHide: true, timeout: 5000 })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Failed to remove host from known_hosts' }
  }
}

export interface SshTunnelSpec {
  id: string
  type: 'L' | 'R' | 'D'
  localPort: number
  remoteHost?: string
  remotePort?: number
  sshHost: string
  sshPort?: number
  username: string
  keyPath?: string
}

class SshTunnelManager {
  private tunnels = new Map<string, { proc: ChildProcess; spec: SshTunnelSpec; startedAt: string }>()
  private getWin: () => BrowserWindow | null = () => null

  public setWindowGetter(fn: () => BrowserWindow | null): void {
    this.getWin = fn
  }

  public startTunnel(spec: SshTunnelSpec): Promise<{ ok: boolean; error?: string }> {
    this.stopTunnel(spec.id)
    const forwardArg =
      spec.type === 'D'
        ? String(spec.localPort)
        : `${spec.localPort}:${spec.remoteHost || '127.0.0.1'}:${spec.remotePort || spec.localPort}`
    const args = [
      '-N',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'BatchMode=yes',
      '-o',
      'ServerAliveInterval=30',
      '-p',
      String(spec.sshPort || 22),
      ...(spec.keyPath?.trim() ? ['-i', spec.keyPath.trim()] : []),
      `-${spec.type}`,
      forwardArg,
      `${spec.username}@${spec.sshHost}`,
    ]
    return new Promise((resolve) => {
      try {
        const child = spawn('ssh', args, { windowsHide: true })
        let stderr = ''
        let settled = false
        const settleTimer = setTimeout(() => {
          if (!settled) {
            settled = true
            this.tunnels.set(spec.id, { proc: child, spec, startedAt: new Date().toLocaleTimeString() })
            resolve({ ok: true })
          }
        }, 900)
        child.stderr?.on('data', (d) => {
          stderr += d.toString()
        })
        child.on('error', (err) => {
          clearTimeout(settleTimer)
          if (!settled) {
            settled = true
            resolve({ ok: false, error: err.message })
          }
        })
        child.on('close', (code) => {
          clearTimeout(settleTimer)
          this.tunnels.delete(spec.id)
          this.getWin()?.webContents.send('infra:tunnelEvent', { id: spec.id, type: 'closed', code, error: stderr.trim() })
          if (!settled) {
            settled = true
            resolve({ ok: false, error: stderr.trim() || `Tunnel exited with code ${code}` })
          }
        })
      } catch (err: any) {
        resolve({ ok: false, error: err?.message || String(err) })
      }
    })
  }

  public stopTunnel(id: string): boolean {
    const entry = this.tunnels.get(id)
    if (!entry) return false
    this.tunnels.delete(id)
    try {
      entry.proc.kill('SIGTERM')
    } catch {}
    return true
  }

  public listTunnels(): Array<SshTunnelSpec & { startedAt: string }> {
    return Array.from(this.tunnels.values()).map((t) => ({ ...t.spec, startedAt: t.startedAt }))
  }

  public disposeAll(): void {
    for (const id of Array.from(this.tunnels.keys())) {
      this.stopTunnel(id)
    }
  }
}

class InfraPtyManager {
  private sessions = new Map<string, { kind: 'pty'; proc: IPty } | { kind: 'child'; proc: ChildProcess }>()
  private getWin: () => BrowserWindow | null = () => null

  public setWindowGetter(fn: () => BrowserWindow | null): void {
    this.getWin = fn
  }

  private emit(payload: any): void {
    try {
      this.getWin()?.webContents.send('infra:ptyEvent', payload)
    } catch {}
  }

  public spawnPty(options: {
    id: string
    tool: 'ssh' | 'docker' | 'kubectl'
    args: string[]
    cols?: number
    rows?: number
    cwd?: string
  }): { ok: boolean; ptyMode: boolean; error?: string } {
    if (!['ssh', 'docker', 'kubectl'].includes(options.tool)) {
      return { ok: false, ptyMode: false, error: 'Unsupported interactive PTY tool' }
    }
    this.kill(options.id)
    const cols = Math.max(40, options.cols || 80)
    const rows = Math.max(12, options.rows || 24)
    const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : os.homedir()
    try {
      if (nodePtyModule) {
        const exe = process.platform === 'win32' ? `${options.tool}.exe` : options.tool
        const ptyProc = nodePtyModule.spawn(exe, options.args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env: process.env as Record<string, string>,
        })
        this.sessions.set(options.id, { kind: 'pty', proc: ptyProc })
        ptyProc.onData((data) => this.emit({ id: options.id, type: 'data', data }))
        ptyProc.onExit(({ exitCode }) => {
          this.sessions.delete(options.id)
          this.emit({ id: options.id, type: 'exit', exitCode })
        })
        return { ok: true, ptyMode: true }
      }
      const child = spawn(options.tool, options.args, { cwd, windowsHide: true })
      this.sessions.set(options.id, { kind: 'child', proc: child })
      child.stdout?.on('data', (d) => this.emit({ id: options.id, type: 'data', data: d.toString('utf8') }))
      child.stderr?.on('data', (d) => this.emit({ id: options.id, type: 'data', data: d.toString('utf8') }))
      child.on('close', (exitCode) => {
        this.sessions.delete(options.id)
        this.emit({ id: options.id, type: 'exit', exitCode })
      })
      return { ok: true, ptyMode: false }
    } catch (err: any) {
      return { ok: false, ptyMode: false, error: err?.message || String(err) }
    }
  }

  public write(id: string, data: string): boolean {
    const s = this.sessions.get(id)
    if (!s) return false
    if (s.kind === 'pty') {
      s.proc.write(data)
    } else {
      s.proc.stdin?.write(data)
    }
    return true
  }

  public resize(id: string, cols: number, rows: number): boolean {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'pty') return false
    try {
      s.proc.resize(Math.max(20, cols), Math.max(8, rows))
      return true
    } catch {
      return false
    }
  }

  public kill(id: string): boolean {
    const s = this.sessions.get(id)
    if (!s) return false
    this.sessions.delete(id)
    try {
      s.proc.kill()
    } catch {}
    return true
  }

  public disposeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.kill(id)
    }
  }
}

class InfraProcessStreamer {
  private streams = new Map<string, ChildProcess>()
  private getWin: () => BrowserWindow | null = () => null

  public setWindowGetter(fn: () => BrowserWindow | null): void {
    this.getWin = fn
  }

  public startStream(options: {
    id: string
    tool: 'docker' | 'kubectl'
    args: string[]
    cwd?: string
  }): { ok: boolean; error?: string } {
    if (options.tool !== 'docker' && options.tool !== 'kubectl') {
      return { ok: false, error: 'Unsupported streaming tool' }
    }
    this.stopStream(options.id)
    try {
      const child = spawn(options.tool, options.args, {
        cwd: options.cwd && fs.existsSync(options.cwd) ? options.cwd : undefined,
        windowsHide: true,
      })
      this.streams.set(options.id, child)
      const sendData = (chunk: Buffer, isStderr: boolean) => {
        try {
          this.getWin()?.webContents.send('infra:streamEvent', {
            id: options.id,
            type: 'data',
            data: chunk.toString('utf8'),
            isStderr,
          })
        } catch {}
      }
      child.stdout?.on('data', (c) => sendData(c, false))
      child.stderr?.on('data', (c) => sendData(c, true))
      child.on('error', (err) => {
        this.streams.delete(options.id)
        try {
          this.getWin()?.webContents.send('infra:streamEvent', { id: options.id, type: 'error', error: err.message })
        } catch {}
      })
      child.on('close', (exitCode) => {
        this.streams.delete(options.id)
        try {
          this.getWin()?.webContents.send('infra:streamEvent', { id: options.id, type: 'exit', exitCode })
        } catch {}
      })
      return { ok: true }
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) }
    }
  }

  public stopStream(id: string): boolean {
    const proc = this.streams.get(id)
    if (!proc) return false
    this.streams.delete(id)
    try {
      proc.kill()
    } catch {}
    return true
  }

  public disposeAll(): void {
    for (const id of Array.from(this.streams.keys())) {
      this.stopStream(id)
    }
  }
}

export async function inspectTlsEndpoint(options: {
  host: string
  port?: number
  servername?: string
}): Promise<{ ok: boolean; info?: Record<string, any>; error?: string }> {
  const host = (options.host || '').trim().replace(/^https?:\/\//i, '').split('/')[0]
  const port = options.port || 443
  if (!host) return { ok: false, error: 'Host is required' }
  return new Promise((resolve) => {
    const sock = tls.connect(
      { host, port, servername: options.servername || host, rejectUnauthorized: false },
      () => {
        try {
          const cert: any = sock.getPeerCertificate(true)
          const chain: Array<{ subject: string; issuer: string; validTo: string; fingerprint256: string }> = []
          let cursor = cert
          const seen = new Set<string>()
          while (cursor && cursor.fingerprint256 && !seen.has(cursor.fingerprint256)) {
            seen.add(cursor.fingerprint256)
            chain.push({
              subject: cursor.subject?.CN || JSON.stringify(cursor.subject || {}),
              issuer: cursor.issuer?.CN || JSON.stringify(cursor.issuer || {}),
              validTo: cursor.valid_to || '',
              fingerprint256: cursor.fingerprint256 || '',
            })
            cursor = cursor.issuerCertificate
          }
          const info = {
            host,
            port,
            authorized: sock.authorized,
            authorizationError: sock.authorizationError ? String(sock.authorizationError) : undefined,
            protocol: sock.getProtocol(),
            cipher: sock.getCipher()?.name,
            subject: cert?.subject?.CN || JSON.stringify(cert?.subject || {}),
            issuer: cert?.issuer?.CN || JSON.stringify(cert?.issuer || {}),
            validFrom: cert?.valid_from,
            validTo: cert?.valid_to,
            fingerprint256: cert?.fingerprint256,
            serialNumber: cert?.serialNumber,
            subjectAltName: cert?.subjectaltname,
            chain,
          }
          sock.destroy()
          resolve({ ok: true, info })
        } catch (err: any) {
          sock.destroy()
          resolve({ ok: false, error: err?.message || String(err) })
        }
      }
    )
    sock.setTimeout(7000, () => {
      sock.destroy()
      resolve({ ok: false, error: 'TLS probe timed out after 7s' })
    })
    sock.on('error', (err) => {
      sock.destroy()
      resolve({ ok: false, error: err.message })
    })
  })
}

export async function deriveKdfHash(options: {
  algorithm: 'scrypt' | 'pbkdf2'
  password: string
  salt?: string
  keylen?: number
  iterations?: number
}): Promise<{ ok: boolean; hashHex?: string; salt?: string; formatted?: string; error?: string }> {
  try {
    const salt = options.salt || crypto.randomBytes(16).toString('hex')
    const keylen = Math.min(Math.max(options.keylen || 32, 16), 128)
    if (options.algorithm === 'scrypt') {
      const derived = await new Promise<Buffer>((resolve, reject) => {
        crypto.scrypt(options.password || '', salt, keylen, { N: 16384, r: 8, p: 1 }, (err, dk) =>
          err ? reject(err) : resolve(dk)
        )
      })
      const hashHex = derived.toString('hex')
      return { ok: true, hashHex, salt, formatted: `$scrypt$n=16384,r=8,p=1$${salt}$${hashHex}` }
    }
    const iterations = Math.min(Math.max(options.iterations || 100000, 1000), 1000000)
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.pbkdf2(options.password || '', salt, iterations, keylen, 'sha256', (err, dk) =>
        err ? reject(err) : resolve(dk)
      )
    })
    const hashHex = derived.toString('hex')
    return { ok: true, hashHex, salt, formatted: `$pbkdf2-sha256$i=${iterations}$${salt}$${hashHex}` }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export async function computeFileChecksums(filePath: string): Promise<{
  ok: boolean
  sizeBytes?: number
  md5?: string
  sha1?: string
  sha256?: string
  sha512?: string
  error?: string
}> {
  try {
    const stat = await fs.promises.stat(filePath)
    const md5 = crypto.createHash('md5')
    const sha1 = crypto.createHash('sha1')
    const sha256 = crypto.createHash('sha256')
    const sha512 = crypto.createHash('sha512')
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream(filePath)
      stream.on('data', (chunk) => {
        md5.update(chunk)
        sha1.update(chunk)
        sha256.update(chunk)
        sha512.update(chunk)
      })
      stream.on('end', () => resolve())
      stream.on('error', reject)
    })
    return {
      ok: true,
      sizeBytes: stat.size,
      md5: md5.digest('hex'),
      sha1: sha1.digest('hex'),
      sha256: sha256.digest('hex'),
      sha512: sha512.digest('hex'),
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export const sshTunnelManager = new SshTunnelManager()
export const infraPtyManager = new InfraPtyManager()
export const infraProcessStreamer = new InfraProcessStreamer()
export const realMockWsServer = new RealMockWsServer()
export const infraSocketManager = new InfraSocketManager()

export function setupInfraIPC(ipcMain: IpcMain, getWin: () => BrowserWindow | null): void {
  infraSocketManager.setWindowGetter(getWin)
  sshTunnelManager.setWindowGetter(getWin)
  infraPtyManager.setWindowGetter(getWin)
  infraProcessStreamer.setWindowGetter(getWin)
  realMockHttpServer.setTrafficCallback((ev) => {
    try {
      getWin()?.webContents.send('infra:mockTraffic', ev)
    } catch {}
  })
  realMockWsServer.setEventCallback((ev) => {
    try {
      getWin()?.webContents.send('infra:wsServerEvent', ev)
    } catch {}
  })

  ipcMain.handle('infra:httpRequest', (_, req: HttpProxyRequest) => executeHttpProxy(req))

  ipcMain.handle('infra:mockStart', (_, port: number, routes: MockRouteSpec[]) => realMockHttpServer.start(port, routes))
  ipcMain.handle('infra:mockStop', () => realMockHttpServer.stop())
  ipcMain.handle('infra:mockSync', (_, routes: MockRouteSpec[]) => {
    realMockHttpServer.syncRoutes(routes)
    return true
  })
  ipcMain.handle('infra:mockStatus', () => realMockHttpServer.getStatus())

  ipcMain.handle('infra:portsScan', () => scanOsActivePorts())
  ipcMain.handle('infra:portsPing', (_, port: number, host?: string) => probeLocalPort(port, host))
  ipcMain.handle('infra:portsKill', (_, pid: number) => killOsProcess(pid))

  ipcMain.handle('infra:redisExec', (_, options) => executeRedisRespCommand(options))
  ipcMain.handle('infra:redisSubscribe', (_, options) => infraSocketManager.redisSubscribe(options))
  ipcMain.handle('infra:redisUnsubscribe', (_, id: string) => infraSocketManager.redisUnsubscribe(id))

  // Real OpenSSH / SFTP / SCP IPC
  ipcMain.handle('infra:sshExec', (_, spec) => execSshCommand(spec))
  ipcMain.handle('infra:sftpList', (_, spec) => sftpListDir(spec))
  ipcMain.handle('infra:sftpRead', (_, spec) => sftpReadFile(spec))
  ipcMain.handle('infra:sftpWrite', (_, spec) => sftpWriteFile(spec))
  ipcMain.handle('infra:sftpUpload', (_, spec) => sftpTransferScp('upload', spec))
  ipcMain.handle('infra:sftpDownload', (_, spec) => sftpTransferScp('download', spec))
  ipcMain.handle('infra:sftpDelete', (_, spec) => sftpDeleteFile(spec))
  ipcMain.handle('infra:sftpMkdir', (_, spec) => sftpMkdir(spec))
  ipcMain.handle('infra:sftpRename', (_, spec) => sftpRename(spec))
  ipcMain.handle('infra:sshReadConfig', () => readSshConfigHosts())
  ipcMain.handle('infra:sshReadKnownHosts', () => readKnownHosts())
  ipcMain.handle('infra:sshRemoveKnownHost', (_, host: string) => removeKnownHost(host))
  ipcMain.handle('infra:tunnelStart', (_, spec) => sshTunnelManager.startTunnel(spec))
  ipcMain.handle('infra:tunnelStop', (_, id: string) => sshTunnelManager.stopTunnel(id))
  ipcMain.handle('infra:tunnelList', () => sshTunnelManager.listTunnels())

  // Real RFC 959 FTP IPC
  ipcMain.handle('infra:ftpList', (_, spec) => ftpListDir(spec))
  ipcMain.handle('infra:ftpRead', (_, spec) => ftpReadFile(spec))
  ipcMain.handle('infra:ftpWrite', (_, spec) => ftpWriteFile(spec))
  ipcMain.handle('infra:ftpDownloadBinary', (_, spec) => ftpDownloadBinary(spec))
  ipcMain.handle('infra:ftpUploadBinary', (_, spec) => ftpUploadBinary(spec))
  ipcMain.handle('infra:ftpDelete', (_, spec) => ftpDeleteFile(spec))

  ipcMain.handle('infra:dockerExec', (_, args: string[], timeoutOrOpts?: number | InfraCliOptions) =>
    execInfraCli('docker', args, timeoutOrOpts)
  )
  ipcMain.handle('infra:k8sExec', (_, args: string[], timeoutOrOpts?: number | InfraCliOptions) =>
    execInfraCli('kubectl', args, timeoutOrOpts)
  )

  ipcMain.handle('infra:ptySpawn', (_, options) => infraPtyManager.spawnPty(options))
  ipcMain.handle('infra:ptyWrite', (_, id: string, data: string) => infraPtyManager.write(id, data))
  ipcMain.handle('infra:ptyResize', (_, id: string, cols: number, rows: number) => infraPtyManager.resize(id, cols, rows))
  ipcMain.handle('infra:ptyKill', (_, id: string) => infraPtyManager.kill(id))
  ipcMain.handle('infra:streamStart', (_, options) => infraProcessStreamer.startStream(options))
  ipcMain.handle('infra:streamStop', (_, id: string) => infraProcessStreamer.stopStream(id))

  ipcMain.handle('infra:tlsInspect', (_, options) => inspectTlsEndpoint(options))
  ipcMain.handle('infra:kdfHash', (_, options) => deriveKdfHash(options))
  ipcMain.handle('infra:fileChecksum', (_, filePath: string) => computeFileChecksums(filePath))

  // Real SQLite WASM (sql.js) & external SQL CLI IPC
  sqliteWasmService.setupIPC(ipcMain, getWin)

  ipcMain.handle('infra:grpcInspectProto', (_, protoPath: string) => inspectGrpcProto(protoPath))
  ipcMain.handle('infra:grpcInvoke', (_, options) => invokeGrpcUnary(options))

  ipcMain.handle('infra:smtpSend', (_, options) => sendSmtpDiagnostic(options))

  ipcMain.handle('infra:wsConnect', (_, options) => infraSocketManager.wsConnect(options))
  ipcMain.handle('infra:wsSend', (_, id: string, payload: string, isBinaryHex?: boolean) =>
    infraSocketManager.wsSend(id, payload, Boolean(isBinaryHex))
  )
  ipcMain.handle('infra:wsPing', (_, id: string) => infraSocketManager.wsPing(id))
  ipcMain.handle('infra:wsDisconnect', (_, id: string) => infraSocketManager.wsDisconnect(id))
  ipcMain.handle('infra:wsServerStart', (_, options) => realMockWsServer.start(options))
  ipcMain.handle('infra:wsServerStop', () => realMockWsServer.stop())
  ipcMain.handle('infra:wsServerBroadcast', (_, msg: string) => realMockWsServer.broadcast(msg))
  ipcMain.handle('infra:wsServerStatus', () => realMockWsServer.getStatus())
  ipcMain.handle('infra:sseConnect', (_, options) => infraSocketManager.sseConnect(options))
  ipcMain.handle('infra:sseDisconnect', (_, id: string) => infraSocketManager.sseDisconnect(id))

  ipcMain.handle('infra:tcpConnect', (_, options) => infraSocketManager.tcpConnect(options))
  ipcMain.handle('infra:tcpSend', (_, id: string, data: string) => infraSocketManager.tcpSend(id, data))
  ipcMain.handle('infra:tcpDisconnect', (_, id: string) => infraSocketManager.tcpDisconnect(id))
}

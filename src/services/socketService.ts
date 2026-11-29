/**
 * IndoctrinatedEdit - WebSocket, SSE & Event Streams Hub Service
 * Full-duplex WebSocket, Server-Sent Events (EventSource), custom auth headers,
 * heartbeat telemetry, and message forge with JSON-RPC/GraphQL presets.
 */

export interface SocketMessage {
  id: string
  direction: 'in' | 'out'
  data: string
  timestamp: string
  sizeBytes: number
  type: 'text' | 'json' | 'binary' | 'ping' | 'pong' | 'sse'
  eventName?: string
}

export interface SocketConnectionConfig {
  url: string
  protocolType?: 'websocket' | 'sse' | 'tcp'
  protocol?: string
  headers?: Record<string, string>
  authToken?: string
  autoReconnect?: boolean
  heartbeatIntervalMs?: number
  tcpUseTls?: boolean
}

export interface SavedSocketProfile {
  id: string
  name: string
  config: SocketConnectionConfig
}

export interface PresetPayload {
  name: string
  type: 'json-rpc' | 'graphql' | 'socketio' | 'telemetry' | 'stomp'
  payload: string
}

class SocketService {
  private activeWs: WebSocket | null = null
  private activeEventSource: EventSource | null = null
  private isConnected = false
  private messages: SocketMessage[] = []
  private listeners: ((messages: SocketMessage[]) => void)[] = []
  private statusListeners: ((connected: boolean) => void)[] = []
  private heartbeatTimer: any = null

  public presets: PresetPayload[] = [
    {
      name: 'JSON-RPC 2.0 Request',
      type: 'json-rpc',
      payload: JSON.stringify(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        },
        null,
        2
      ),
    },
    {
      name: 'GraphQL Subscription',
      type: 'graphql',
      payload: JSON.stringify(
        {
          type: 'start',
          id: '1',
          payload: {
            query: 'subscription OnFileChanged { fileUpdated { path, timestamp } }',
          },
        },
        null,
        2
      ),
    },
    {
      name: 'Socket.IO Message',
      type: 'socketio',
      payload: '42["chat_message", {"user": "recluse", "text": "Liquid Glass IDE ready"}]',
    },
    {
      name: 'Telemetry Ping',
      type: 'telemetry',
      payload: JSON.stringify(
        {
          event: 'heartbeat',
          nodeId: 'worker-node-01',
          uptimeSec: 41890,
          timestamp: Date.now(),
        },
        null,
        2
      ),
    },
    {
      name: 'STOMP Subscribe',
      type: 'stomp',
      payload: 'SUBSCRIBE\nid:sub-0\ndestination:/topic/events\nack:auto\n\n\u0000',
    },
  ]

  private electronSessionId: string | null = null
  private electronTcpId: string | null = null
  private isMockMode = false
  private unsubElectronWs: (() => void) | null = null
  private unsubElectronTcp: (() => void) | null = null
  private lastConfig: SocketConnectionConfig | null = null
  private manualDisconnect = false
  private reconnectTimer: any = null
  private reconnectAttempts = 0
  private savedProfiles: SavedSocketProfile[] = []
  private static readonly MAX_MESSAGES = 500
  private static readonly PROFILES_KEY = 'indoctrinated:socket:profiles_v1'

  constructor() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(SocketService.PROFILES_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed)) this.savedProfiles = parsed
        }
      }
    } catch {}
  }

  public getSavedProfiles(): SavedSocketProfile[] {
    return [...this.savedProfiles]
  }

  public saveProfile(name: string, config: SocketConnectionConfig): SavedSocketProfile {
    const profile: SavedSocketProfile = {
      id: `wsprof_${Date.now()}`,
      name: name.trim() || config.url,
      config: { ...config },
    }
    this.savedProfiles = [profile, ...this.savedProfiles.filter((p) => p.name !== profile.name)].slice(0, 20)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SocketService.PROFILES_KEY, JSON.stringify(this.savedProfiles))
      }
    } catch {}
    return profile
  }

  public deleteProfile(id: string): void {
    this.savedProfiles = this.savedProfiles.filter((p) => p.id !== id)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SocketService.PROFILES_KEY, JSON.stringify(this.savedProfiles))
      }
    } catch {}
  }

  public decodeFrame(raw: string): { badge?: string; formatted?: string } {
    const trimmed = (raw || '').trim()
    if (/^(0|40|42|2|3)(\[|\{|$)/.test(trimmed)) {
      const code = trimmed.match(/^(42|40|0|2|3)/)?.[1]
      const jsonPart = trimmed.slice(code?.length || 0)
      try {
        return {
          badge: code === '42' ? 'Socket.IO EVENT' : code === '40' ? 'Socket.IO CONNECT' : code === '0' ? 'Engine.IO OPEN' : 'Socket.IO',
          formatted: jsonPart ? JSON.stringify(JSON.parse(jsonPart), null, 2) : trimmed,
        }
      } catch {
        return { badge: 'Socket.IO', formatted: raw }
      }
    }
    if (/^(CONNECT|CONNECTED|SEND|SUBSCRIBE|MESSAGE|ACK|NACK|DISCONNECT)\r?\n/.test(trimmed)) {
      return { badge: 'STOMP', formatted: raw.replace(/\u0000/g, '^@') }
    }
    try {
      const obj = JSON.parse(trimmed)
      return { badge: 'JSON', formatted: JSON.stringify(obj, null, 2) }
    } catch {
      return {}
    }
  }

  private scheduleReconnect(): void {
    if (this.manualDisconnect || !this.lastConfig?.autoReconnect) return
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    const delay = Math.min(12000, 1500 * Math.pow(1.6, this.reconnectAttempts))
    this.reconnectAttempts++
    const cfg = { ...this.lastConfig }
    this.pushMessage({
      direction: 'in',
      data: `[System] Auto-reconnect scheduled in ${Math.round(delay / 100) / 10}s (attempt #${this.reconnectAttempts})...`,
      type: 'text',
    })
    this.reconnectTimer = setTimeout(() => {
      if (!this.manualDisconnect) {
        void this.connect(cfg)
      }
    }, delay)
  }

  public connect(config: SocketConnectionConfig): Promise<boolean> {
    return new Promise((resolve) => {
      this.disconnect(true)
      this.manualDisconnect = false
      this.lastConfig = { ...config }

      const cleanUrl = config.url.trim() || 'wss://echo.websocket.events'
      if (config.protocolType === 'tcp') {
        this.connectTcp(cleanUrl, config).then(resolve)
        return
      }

      // Only treat as SSE when explicitly selected OR http(s) URL (never misroute wss://.../events)
      const isSse =
        config.protocolType === 'sse' ||
        (!/^wss?:\/\//i.test(cleanUrl) && !cleanUrl.startsWith('mock://') && /^https?:\/\//i.test(cleanUrl))

      if (isSse) {
        this.connectSse(cleanUrl, config).then(resolve)
        return
      }

      // Mock / Virtual Echo Mode (explicit opt-in ONLY via mock://)
      if (cleanUrl.startsWith('mock://')) {
        this.isMockMode = true
        this.isConnected = true
        this.notifyStatus(true)
        this.pushMessage({
          direction: 'in',
          data: `[System] Connected to ${cleanUrl} (Virtual Echo Socket)`,
          type: 'text',
        })
        this.startHeartbeat(config.heartbeatIntervalMs || 0)
        resolve(true)
        return
      }
      this.isMockMode = false

      // Prefer real Electron Node `ws` client when available (supports custom Authorization/headers + real Ping/Pong)
      if (typeof window !== 'undefined' && window.electronAPI?.infra?.wsConnect) {
        const sessionId = `ws_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const headers: Record<string, string> = { ...(config.headers || {}) }
        if (config.authToken && !headers['Authorization']) {
          headers['Authorization'] = config.authToken.startsWith('Bearer ') ? config.authToken : `Bearer ${config.authToken}`
        }

        this.unsubElectronWs = window.electronAPI.infra.onWsEvent((ev) => {
          if (ev.id !== sessionId) return
          if (ev.type === 'message') {
            let type: SocketMessage['type'] = ev.isBinary ? 'binary' : 'text'
            if (!ev.isBinary) {
              try {
                JSON.parse(ev.data)
                type = 'json'
              } catch {}
            }
            this.pushMessage({ direction: 'in', data: ev.data, type })
          } else if (ev.type === 'pong') {
            this.pushMessage({ direction: 'in', data: `PONG ${ev.data || ''}`.trim(), type: 'pong' })
          } else if (ev.type === 'close') {
            this.isConnected = false
            this.electronSessionId = null
            this.stopHeartbeat()
            this.notifyStatus(false)
            this.pushMessage({ direction: 'in', data: `[System] WebSocket closed (code ${ev.code ?? 1000})`, type: 'text' })
            this.scheduleReconnect()
          } else if (ev.type === 'error') {
            this.pushMessage({ direction: 'in', data: `[Error] ${ev.error}`, type: 'text' })
          }
        })

        window.electronAPI.infra.wsConnect({
          id: sessionId,
          url: cleanUrl,
          headers,
          protocols: config.protocol || undefined,
        }).then((res) => {
          if (res.ok) {
            this.reconnectAttempts = 0
            this.electronSessionId = sessionId
            this.isConnected = true
            this.notifyStatus(true)
            this.pushMessage({ direction: 'in', data: `[System] WebSocket connected to ${cleanUrl}`, type: 'text' })
            this.startHeartbeat(config.heartbeatIntervalMs || 0)
            resolve(true)
          } else {
            this.unsubElectronWs?.()
            this.unsubElectronWs = null
            this.isConnected = false
            this.notifyStatus(false)
            this.pushMessage({ direction: 'in', data: `[Error] Connection failed: ${res.error}`, type: 'text' })
            this.scheduleReconnect()
            resolve(false)
          }
        })
        return
      }

      try {
        if (typeof WebSocket !== 'undefined') {
          try {
            this.activeWs = config.protocol ? new WebSocket(cleanUrl, config.protocol) : new WebSocket(cleanUrl)

            this.activeWs.onopen = () => {
              this.isConnected = true
              this.notifyStatus(true)
              this.pushMessage({
                direction: 'in',
                data: `[System] WebSocket connected to ${cleanUrl}`,
                type: 'text',
              })
              this.startHeartbeat(config.heartbeatIntervalMs || 0)
              resolve(true)
            }

            this.activeWs.onmessage = (event) => {
              const raw = typeof event.data === 'string' ? event.data : '[Binary Payload]'
              let type: SocketMessage['type'] = 'text'
              try {
                JSON.parse(raw)
                type = 'json'
              } catch {
                type = 'text'
              }

              this.pushMessage({
                direction: 'in',
                data: raw,
                type,
              })
            }

            this.activeWs.onerror = () => {
              this.isConnected = false
              this.notifyStatus(false)
              this.pushMessage({
                direction: 'in',
                data: `[Error] Failed to connect to ${cleanUrl}. Use mock://echo.events for virtual echo mode or launch Desktop App for header/local sockets.`,
                type: 'text',
              })
              resolve(false)
            }

            this.activeWs.onclose = () => {
              this.isConnected = false
              this.notifyStatus(false)
              this.stopHeartbeat()
              this.pushMessage({
                direction: 'in',
                data: `[System] WebSocket connection closed`,
                type: 'text',
              })
            }
          } catch (err: any) {
            this.isConnected = false
            this.notifyStatus(false)
            this.pushMessage({
              direction: 'in',
              data: `[Error] Failed to open WebSocket to ${cleanUrl}: ${err?.message || 'Browser WebSocket error'}. Use mock://echo.events for virtual echo mode.`,
              type: 'text',
            })
            resolve(false)
          }
        } else {
          this.isConnected = false
          this.notifyStatus(false)
          this.pushMessage({
            direction: 'in',
            data: `[Error] WebSocket API unavailable in this environment for ${cleanUrl}. Use mock://echo.events for virtual echo testing or run Electron Desktop App.`,
            type: 'text',
          })
          resolve(false)
        }
      } catch (err: any) {
        this.isConnected = false
        this.notifyStatus(false)
        this.pushMessage({
          direction: 'in',
          data: `[Error] WebSocket connection error for ${cleanUrl}: ${err?.message || String(err)}`,
          type: 'text',
        })
        resolve(false)
      }
    })
  }

  private electronSseId: string | null = null
  private unsubElectronSse: (() => void) | null = null

  private connectSse(url: string, config?: SocketConnectionConfig): Promise<boolean> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    if (infra?.sseConnect && infra?.onSseEvent) {
      return new Promise((resolve) => {
        const sseId = `sse_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const headers: Record<string, string> = { ...(config?.headers || {}) }
        if (config?.authToken && !headers['Authorization']) {
          headers['Authorization'] = config.authToken.startsWith('Bearer ') ? config.authToken : `Bearer ${config.authToken}`
        }
        this.unsubElectronSse = infra.onSseEvent((ev: any) => {
          if (ev.id !== sseId) return
          if (ev.type === 'message') {
            this.pushMessage({
              direction: 'in',
              data: ev.data,
              type: 'sse',
              eventName: ev.eventName || 'message',
            })
          } else if (ev.type === 'error') {
            this.pushMessage({ direction: 'in', data: `[SSE Error] ${ev.error}`, type: 'sse' })
          } else if (ev.type === 'close') {
            this.isConnected = false
            this.electronSseId = null
            this.notifyStatus(false)
            this.pushMessage({ direction: 'in', data: '[System] SSE stream closed', type: 'sse' })
          }
        })
        infra.sseConnect({ id: sseId, url, headers }).then((res: any) => {
          if (res?.ok) {
            this.electronSseId = sseId
            this.isConnected = true
            this.notifyStatus(true)
            this.pushMessage({ direction: 'in', data: `[System] CORS-free SSE stream open at ${url} (HTTP ${res.status})`, type: 'sse' })
            resolve(true)
          } else {
            this.unsubElectronSse?.()
            this.unsubElectronSse = null
            this.isConnected = false
            this.notifyStatus(false)
            this.pushMessage({ direction: 'in', data: `[SSE Error] Failed to connect: ${res?.error || 'Connection failed'}`, type: 'sse' })
            resolve(false)
          }
        }).catch((err: any) => {
          this.unsubElectronSse?.()
          this.unsubElectronSse = null
          this.isConnected = false
          this.notifyStatus(false)
          this.pushMessage({ direction: 'in', data: `[SSE Error] Failed to connect: ${err?.message || String(err)}`, type: 'sse' })
          resolve(false)
        })
      })
    }

    if (typeof EventSource !== 'undefined') {
      try {
        this.activeEventSource = new EventSource(url)
        this.isConnected = true
        this.notifyStatus(true)

        this.pushMessage({
          direction: 'in',
          data: `[System] Server-Sent Events (SSE) stream open at ${url}`,
          type: 'sse',
        })

        this.activeEventSource.onmessage = (e) => {
          this.pushMessage({
            direction: 'in',
            data: e.data,
            type: 'sse',
            eventName: e.type || 'message',
          })
        }

        this.activeEventSource.onerror = () => {
          this.pushMessage({
            direction: 'in',
            data: `[SSE Warning] Stream disconnected or waiting for next event packet...`,
            type: 'sse',
          })
        }
        return Promise.resolve(true)
      } catch (err: any) {
        this.isConnected = false
        this.notifyStatus(false)
        this.pushMessage({
          direction: 'in',
          data: `[SSE Error] Failed to open EventSource for ${url}: ${err?.message || String(err)}`,
          type: 'sse',
        })
        return Promise.resolve(false)
      }
    }
    this.isConnected = false
    this.notifyStatus(false)
    this.pushMessage({
      direction: 'in',
      data: `[SSE Error] EventSource unavailable in this runtime. Launch Desktop App for CORS-free native SSE streaming.`,
      type: 'sse',
    })
    return Promise.resolve(false)
  }

  private connectTcp(rawTarget: string, config: SocketConnectionConfig): Promise<boolean> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    if (!infra?.tcpConnect || !infra?.onTcpEvent) {
      this.pushMessage({
        direction: 'in',
        data: '[Error] Raw TCP/TLS connections require running IndoctrinatedEdit as the Electron desktop app.',
        type: 'text',
      })
      return Promise.resolve(false)
    }

    const stripped = rawTarget.replace(/^(?:tcp|tls):\/\//i, '')
    const [hostPart, portPart] = stripped.split(':')
    const host = (hostPart || '127.0.0.1').trim()
    const port = parseInt(portPart || (config.tcpUseTls ? '443' : '80'), 10) || 80
    const useTls = Boolean(config.tcpUseTls || /^tls:\/\//i.test(rawTarget))
    const tcpId = `tcp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`

    return new Promise((resolve) => {
      this.unsubElectronTcp = infra.onTcpEvent((ev: any) => {
        if (ev.id !== tcpId) return
        if (ev.type === 'data') {
          this.pushMessage({ direction: 'in', data: ev.data, type: 'text' })
        } else if (ev.type === 'error') {
          this.pushMessage({ direction: 'in', data: `[TCP Error] ${ev.error}`, type: 'text' })
        } else if (ev.type === 'close') {
          this.isConnected = false
          this.electronTcpId = null
          this.notifyStatus(false)
          this.pushMessage({ direction: 'in', data: `[System] TCP socket closed`, type: 'text' })
        }
      })

      infra.tcpConnect({ id: tcpId, host, port, useTls }).then((res: any) => {
        if (res?.ok) {
          this.electronTcpId = tcpId
          this.isConnected = true
          this.notifyStatus(true)
          this.pushMessage({
            direction: 'in',
            data: `[System] ${useTls ? 'TLS' : 'TCP'} connected to ${host}:${port}${
              res.tlsInfo ? `\nTLS: ${res.tlsInfo.protocol} | Cipher: ${res.tlsInfo.cipher} | Subject: ${res.tlsInfo.subject || 'n/a'}` : ''
            }`,
            type: 'text',
          })
          resolve(true)
        } else {
          this.unsubElectronTcp?.()
          this.unsubElectronTcp = null
          this.isConnected = false
          this.notifyStatus(false)
          this.pushMessage({ direction: 'in', data: `[TCP Error] ${res?.error || 'Connection failed'}`, type: 'text' })
          resolve(false)
        }
      })
    })
  }

  public disconnect(preserveReconnect = false): void {
    if (!preserveReconnect) {
      this.manualDisconnect = true
      this.reconnectAttempts = 0
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
    }
    this.stopHeartbeat()
    if (this.electronSessionId && typeof window !== 'undefined' && window.electronAPI?.infra?.wsDisconnect) {
      void window.electronAPI.infra.wsDisconnect(this.electronSessionId)
      this.electronSessionId = null
    }
    if (this.electronTcpId && typeof window !== 'undefined' && window.electronAPI?.infra?.tcpDisconnect) {
      void window.electronAPI.infra.tcpDisconnect(this.electronTcpId)
      this.electronTcpId = null
    }
    if (this.electronSseId && typeof window !== 'undefined' && (window as any).electronAPI?.infra?.sseDisconnect) {
      void (window as any).electronAPI.infra.sseDisconnect(this.electronSseId)
      this.electronSseId = null
    }
    if (this.unsubElectronTcp) {
      this.unsubElectronTcp()
      this.unsubElectronTcp = null
    }
    if (this.unsubElectronSse) {
      this.unsubElectronSse()
      this.unsubElectronSse = null
    }
    if (this.unsubElectronWs) {
      this.unsubElectronWs()
      this.unsubElectronWs = null
    }
    if (this.activeWs) {
      try {
        // Detach handlers first so old socket close events never race with a new connection
        this.activeWs.onopen = null
        this.activeWs.onmessage = null
        this.activeWs.onerror = null
        this.activeWs.onclose = null
        this.activeWs.close()
      } catch {
        // ignore
      }
      this.activeWs = null
    }
    if (this.activeEventSource) {
      try {
        this.activeEventSource.close()
      } catch {
        // ignore
      }
      this.activeEventSource = null
    }
    this.isConnected = false
    this.notifyStatus(false)
  }

  public send(payload: string, isBinaryHex = false): boolean {
    if (!this.isConnected) return false

    let type: SocketMessage['type'] = isBinaryHex ? 'binary' : 'text'
    if (!isBinaryHex) {
      try {
        JSON.parse(payload)
        type = 'json'
      } catch {
        type = 'text'
      }
    }

    if (this.electronTcpId && typeof window !== 'undefined' && window.electronAPI?.infra?.tcpSend) {
      const normalized = payload.replace(/\\r/g, '\r').replace(/\\n/g, '\n')
      this.pushMessage({ direction: 'out', data: payload, type })
      void window.electronAPI.infra.tcpSend(this.electronTcpId, normalized)
      return true
    }

    this.pushMessage({
      direction: 'out',
      data: payload,
      type,
    })

    if (this.electronSessionId && typeof window !== 'undefined' && window.electronAPI?.infra?.wsSend) {
      void window.electronAPI.infra.wsSend(this.electronSessionId, payload, isBinaryHex)
      return true
    }

    if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
      try {
        this.activeWs.send(payload)
        return true
      } catch (err: any) {
        this.pushMessage({ direction: 'in', data: `[Error] Send failed: ${err?.message || String(err)}`, type: 'text' })
        return false
      }
    }

    if (this.isMockMode) {
      setTimeout(() => {
        this.pushMessage({
          direction: 'in',
          data: payload,
          type,
        })
      }, 60)
      return true
    }

    this.pushMessage({ direction: 'in', data: '[Error] Cannot send: socket transport is not active.', type: 'text' })
    return false
  }

  public sendPing(): void {
    if (!this.isConnected) return
    const pingTime = Date.now()
    this.pushMessage({
      direction: 'out',
      data: `PING [${pingTime}]`,
      type: 'ping',
    })

    if (this.electronSessionId && typeof window !== 'undefined' && window.electronAPI?.infra?.wsPing) {
      void window.electronAPI.infra.wsPing(this.electronSessionId)
      return
    }

    if (this.isMockMode) {
      setTimeout(() => {
        const rtt = Date.now() - pingTime
        this.pushMessage({
          direction: 'in',
          data: `PONG [RTT: ${rtt}ms]`,
          type: 'pong',
        })
      }, 40)
      return
    }

    this.pushMessage({
      direction: 'in',
      data: '[Info] WebSocket control-frame PING requires the Electron Desktop App or mock:// virtual mode.',
      type: 'text',
    })
  }

  public setHeartbeatInterval(intervalMs: number): void {
    if (!this.isConnected) return
    this.startHeartbeat(intervalMs)
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat()
    if (intervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (this.isConnected) {
          this.sendPing()
        }
      }, intervalMs)
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  public getMessages(): SocketMessage[] {
    return [...this.messages]
  }

  /**
   * Filter socket messages by search query, packet direction, and type.
   */
  public filterMessages(
    messages: SocketMessage[],
    options: { query?: string; direction?: 'in' | 'out' | 'all'; type?: string }
  ): SocketMessage[] {
    let result = [...messages]
    if (options.direction && options.direction !== 'all') {
      result = result.filter((m) => m.direction === options.direction)
    }
    if (options.type && options.type !== 'all') {
      result = result.filter((m) => m.type === options.type)
    }
    if (options.query && options.query.trim()) {
      const q = options.query.toLowerCase().trim()
      result = result.filter(
        (m) =>
          m.data.toLowerCase().includes(q) ||
          (m.eventName && m.eventName.toLowerCase().includes(q)) ||
          m.type.toLowerCase().includes(q)
      )
    }
    return result
  }

  /**
   * Export all recorded stream packets as formatted JSON string.
   */
  public exportMessagesJson(): string {
    return JSON.stringify(this.messages, null, 2)
  }

  public exportMessagesNdjson(): string {
    return this.messages.map((m) => JSON.stringify(m)).join('\n')
  }

  public async startLocalWsServer(port = 4041, autoReply = ''): Promise<{ running: boolean; port: number; clients: number; error?: string }> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    if (!infra?.wsServerStart) {
      return { running: false, port, clients: 0, error: 'Local WS Server requires Electron Desktop app' }
    }
    return await infra.wsServerStart({ port, echoMode: true, autoReply })
  }

  public async stopLocalWsServer(): Promise<boolean> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    return infra?.wsServerStop ? await infra.wsServerStop() : true
  }

  public async broadcastLocalWsServer(msg: string): Promise<{ sent: number }> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    return infra?.wsServerBroadcast ? await infra.wsServerBroadcast(msg) : { sent: 0 }
  }

  /**
   * Alias for send()
   */
  public sendMessage(payload: string): boolean {
    return this.send(payload)
  }

  /**
   * Replays an existing message payload to the currently active socket.
   */
  public replayMessage(messageId: string): boolean {
    const msg = this.messages.find((m) => m.id === messageId)
    if (!msg || !msg.data) return false
    return this.send(msg.data)
  }

  public clearMessages(): void {
    this.messages = []
    this.notifyListeners()
  }

  public getIsConnected(): boolean {
    return this.isConnected
  }

  public subscribe(callback: (messages: SocketMessage[]) => void): () => void {
    this.listeners.push(callback)
    callback(this.messages)
    return () => {
      this.listeners = this.listeners.filter((cb) => cb !== callback)
    }
  }

  public subscribeStatus(callback: (connected: boolean) => void): () => void {
    this.statusListeners.push(callback)
    callback(this.isConnected)
    return () => {
      this.statusListeners = this.statusListeners.filter((cb) => cb !== callback)
    }
  }

  private pushMessage(msg: Omit<SocketMessage, 'id' | 'timestamp' | 'sizeBytes'>): void {
    const newMsg: SocketMessage = {
      id: Math.random().toString(36).substring(2, 9),
      timestamp: new Date().toLocaleTimeString(),
      sizeBytes: typeof Blob !== 'undefined' ? new Blob([msg.data]).size : msg.data.length,
      ...msg,
    }
    this.messages.push(newMsg)
    if (this.messages.length > SocketService.MAX_MESSAGES) {
      this.messages = this.messages.slice(-SocketService.MAX_MESSAGES)
    }
    this.notifyListeners()
  }

  private notifyListeners(): void {
    this.listeners.forEach((cb) => cb([...this.messages]))
  }

  private notifyStatus(connected: boolean): void {
    this.statusListeners.forEach((cb) => cb(connected))
  }
}

export const socketService = new SocketService()

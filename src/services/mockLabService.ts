/**
 * IndoctrinatedEdit - MockLab API Mock Server Service
 * Zero-config local HTTP mock server, endpoint route builder, delay simulation, dynamic Faker-like template expansion, and traffic log inspector.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface MockEndpoint {
  id: string
  name: string
  method: HttpMethod
  path: string
  statusCode: number
  delayMs: number
  latencyJitterMs?: number
  errorRatePercent?: number
  errorStatusCode?: number
  headers: Record<string, string>
  responseBody: string
  contentType: 'application/json' | 'text/plain' | 'text/html' | 'application/xml'
  isEnabled: boolean
  callCount: number
}

const STORAGE_KEY_ROUTES = 'indoctrinated:mocklab:routes_v1'

export interface MockTrafficLog {
  id: string
  timestamp: string
  method: HttpMethod
  url: string
  matchedEndpointId?: string
  statusCode: number
  durationMs: number
  requestHeaders: Record<string, string>
  requestBody?: string
  responseBody: string
}

class MockLabService {
  private isServerRunning = true
  private serverPort = 4040
  private endpoints: MockEndpoint[] = [
    {
      id: 'ep_users',
      name: 'List Users',
      method: 'GET',
      path: '/api/v1/users',
      statusCode: 200,
      delayMs: 120,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'X-Powered-By': 'MockLab/IndoctrinatedEdit',
      },
      responseBody: JSON.stringify(
        {
          success: true,
          page: 1,
          total: 3,
          data: [
            { id: 'usr_1', name: 'Alex Mercer', role: 'Architect', email: 'alex@example.local' },
            { id: 'usr_2', name: 'Elena Rostova', role: 'Lead Frontend', email: 'elena@example.com' },
            { id: 'usr_3', name: 'Marcus Vance', role: 'DevOps Lead', email: 'marcus@example.com' },
          ],
        },
        null,
        2
      ),
      contentType: 'application/json',
      isEnabled: true,
      callCount: 14,
    },
    {
      id: 'ep_user_create',
      name: 'Create User',
      method: 'POST',
      path: '/api/v1/users',
      statusCode: 201,
      delayMs: 250,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      responseBody: JSON.stringify(
        {
          success: true,
          message: 'User created successfully',
          data: {
            id: 'usr_{{faker.id}}',
            name: '{{faker.name}}',
            email: '{{faker.email}}',
            createdAt: '{{timestamp}}',
          },
        },
        null,
        2
      ),
      contentType: 'application/json',
      isEnabled: true,
      callCount: 6,
    },
    {
      id: 'ep_auth_jwt',
      name: 'JWT Login',
      method: 'POST',
      path: '/api/v1/auth/token',
      statusCode: 200,
      delayMs: 180,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      responseBody: JSON.stringify(
        {
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c3JfOTk0MWEiLCJuYW1lIjoiQWJoaXNoZWsgTWl0cmEifQ.mock_signature',
          tokenType: 'Bearer',
          expiresIn: 3600,
        },
        null,
        2
      ),
      contentType: 'application/json',
      isEnabled: true,
      callCount: 8,
    },
    {
      id: 'ep_order_error',
      name: 'Simulated 500 Payment Error',
      method: 'POST',
      path: '/api/v1/checkout/charge',
      statusCode: 500,
      delayMs: 800,
      headers: {
        'Content-Type': 'application/json',
      },
      responseBody: JSON.stringify(
        {
          error: 'PAYMENT_GATEWAY_TIMEOUT',
          message: 'Simulated payment gateway timeout after 800ms',
          retryable: true,
        },
        null,
        2
      ),
      contentType: 'application/json',
      isEnabled: false,
      callCount: 2,
    },
  ]

  private trafficLogs: MockTrafficLog[] = [
    {
      id: 'log_1',
      timestamp: '18:22:10',
      method: 'GET',
      url: '/api/v1/users',
      matchedEndpointId: 'ep_users',
      statusCode: 200,
      durationMs: 124,
      requestHeaders: { 'User-Agent': 'IndoctrinatedEdit-RestClient' },
      responseBody: '{"success":true,"page":1,"total":3}',
    },
  ]

  private listeners = new Set<() => void>()

  constructor() {
    this.loadFromStorage()
  }

  private loadFromStorage(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY_ROUTES)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.endpoints = parsed
          }
        }
      }
    } catch {
      // ignore corrupted storage
    }
  }

  private persistToStorage(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY_ROUTES, JSON.stringify(this.endpoints))
      }
    } catch {
      // ignore quota error
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn())
  }

  private syncToElectron(): void {
    this.persistToStorage()
    if (typeof window !== 'undefined' && window.electronAPI?.infra?.mockSync) {
      void window.electronAPI.infra.mockSync(this.endpoints)
    }
  }

  public isRunning(): boolean {
    return this.isServerRunning
  }

  private lastError: string | null = null
  private unsubTraffic: (() => void) | null = null

  public getLastError(): string | null {
    return this.lastError
  }

  public initElectronSync(): void {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    if (!infra) return
    if (!this.unsubTraffic && infra.onMockTraffic) {
      this.unsubTraffic = infra.onMockTraffic((ev: any) => {
        const ep = this.endpoints.find((e) => e.id === ev.matchedEndpointId)
        if (ep) ep.callCount += 1
        this.trafficLogs.unshift({
          id: ev.id || `tr_${Date.now()}`,
          timestamp: ev.timestamp || new Date().toLocaleTimeString(),
          method: ev.method || 'GET',
          url: ev.path || '/',
          statusCode: Number(ev.statusCode) || 200,
          durationMs: Number(ev.latencyMs) || 0,
          requestHeaders: ev.requestHeaders || {},
          requestBody: ev.requestBody,
          responseBody: ev.responseBody || '',
          matchedEndpointId: ev.matchedEndpointId,
        })
        if (this.trafficLogs.length > 200) this.trafficLogs.pop()
        this.notify()
      })
    }
    if (infra.mockStatus) {
      infra.mockStatus().then((st: any) => {
        if (st) {
          this.isServerRunning = Boolean(st.running)
          if (st.port) this.serverPort = Number(st.port)
          this.notify()
        }
      }).catch(() => {})
    }
  }

  public async toggleServerAsync(running?: boolean): Promise<{ running: boolean; port: number; error?: string }> {
    const next = running !== undefined ? running : !this.isServerRunning
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    if (infra?.mockStart && infra?.mockStop) {
      if (next) {
        const res = await infra.mockStart(this.serverPort, this.endpoints)
        this.isServerRunning = Boolean(res?.running)
        if (res?.port) this.serverPort = res.port
        this.lastError = res?.error || null
        this.notify()
        return { running: this.isServerRunning, port: this.serverPort, error: res?.error }
      } else {
        await infra.mockStop()
        this.isServerRunning = false
        this.lastError = null
        this.notify()
        return { running: false, port: this.serverPort }
      }
    }
    this.isServerRunning = next
    this.notify()
    return { running: this.isServerRunning, port: this.serverPort }
  }

  public async setPortAsync(port: number): Promise<{ running: boolean; port: number; error?: string }> {
    this.serverPort = port
    if (this.isServerRunning) {
      return await this.toggleServerAsync(true)
    }
    this.notify()
    return { running: false, port: this.serverPort }
  }

  public async sendLiveOrSimulatedRequest(
    method: HttpMethod,
    reqPath: string,
    requestBody?: string,
    requestHeaders?: Record<string, string>
  ): Promise<{ statusCode: number; headers: Record<string, string>; body: string; durationMs: number }> {
    const infra = typeof window !== 'undefined' ? (window as any).electronAPI?.infra : undefined
    const mergedHeaders: Record<string, string> = {
      ...(requestBody ? { 'Content-Type': 'application/json' } : {}),
      ...(requestHeaders || {}),
    }
    if (this.isServerRunning && infra?.httpRequest) {
      const normalized = reqPath.startsWith('/') ? reqPath : `/${reqPath}`
      const res = await infra.httpRequest({
        url: `http://127.0.0.1:${this.serverPort}${normalized}`,
        method,
        headers: mergedHeaders,
        body: requestBody,
      })
      if (res.status > 0) {
        return {
          statusCode: res.status,
          headers: res.headers,
          body: res.body,
          durationMs: res.latencyMs,
        }
      }
    }
    return this.handleRequest(method, reqPath, mergedHeaders, requestBody)
  }

  public toggleServer(running?: boolean): boolean {
    this.isServerRunning = running !== undefined ? running : !this.isServerRunning
    if (typeof window !== 'undefined' && window.electronAPI?.infra) {
      if (this.isServerRunning) {
        void window.electronAPI.infra.mockStart(this.serverPort, this.endpoints)
      } else {
        void window.electronAPI.infra.mockStop()
      }
    }
    this.notify()
    return this.isServerRunning
  }

  public getPort(): number {
    return this.serverPort
  }

  public setPort(port: number): void {
    this.serverPort = port
    if (this.isServerRunning && typeof window !== 'undefined' && window.electronAPI?.infra?.mockStart) {
      void window.electronAPI.infra.mockStart(this.serverPort, this.endpoints)
    }
    this.notify()
  }

  public getEndpoints(): MockEndpoint[] {
    return [...this.endpoints]
  }

  public getEndpoint(id: string): MockEndpoint | undefined {
    return this.endpoints.find((ep) => ep.id === id)
  }

  public addEndpoint(endpoint: Omit<MockEndpoint, 'id' | 'callCount'>): MockEndpoint {
    const newEp: MockEndpoint = {
      ...endpoint,
      id: `ep_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      callCount: 0,
    }
    this.endpoints.push(newEp)
    this.syncToElectron()
    this.notify()
    return newEp
  }

  public updateEndpoint(id: string, updates: Partial<MockEndpoint>): MockEndpoint | undefined {
    const ep = this.endpoints.find((e) => e.id === id)
    if (!ep) return undefined
    const sanitized: Partial<MockEndpoint> = { ...updates }
    if (sanitized.statusCode !== undefined && (!Number.isFinite(sanitized.statusCode) || sanitized.statusCode < 100)) {
      sanitized.statusCode = 200
    }
    if (sanitized.delayMs !== undefined && (!Number.isFinite(sanitized.delayMs) || sanitized.delayMs < 0)) {
      sanitized.delayMs = 0
    }
    Object.assign(ep, sanitized)
    this.syncToElectron()
    this.notify()
    return ep
  }

  public deleteEndpoint(id: string): boolean {
    const idx = this.endpoints.findIndex((e) => e.id === id)
    if (idx === -1) return false
    this.endpoints.splice(idx, 1)
    this.syncToElectron()
    this.notify()
    return true
  }

  public duplicateEndpoint(id: string): MockEndpoint | undefined {
    const src = this.endpoints.find((e) => e.id === id)
    if (!src) return undefined
    const copy = this.addEndpoint({
      ...src,
      name: `${src.name} (Copy)`,
      path: `${src.path}-copy`,
      headers: { ...(src.headers || {}) },
    })
    return copy
  }

  public promoteTrafficToRoute(log: MockTrafficLog): MockEndpoint {
    const cleanPath = (log.url || '/').split('?')[0] || '/'
    const isJson = log.responseBody?.trim().startsWith('{') || log.responseBody?.trim().startsWith('[')
    return this.addEndpoint({
      name: `Captured ${log.method} ${cleanPath}`,
      method: log.method,
      path: cleanPath,
      statusCode: log.statusCode === 404 ? 200 : log.statusCode,
      delayMs: 0,
      headers: { 'Content-Type': isJson ? 'application/json' : 'text/plain', 'Access-Control-Allow-Origin': '*' },
      responseBody:
        log.statusCode === 404
          ? JSON.stringify({ success: true, capturedFrom: cleanPath, timestamp: '{{timestamp}}' }, null, 2)
          : log.responseBody || '{"ok":true}',
      contentType: isJson ? 'application/json' : 'text/plain',
      isEnabled: true,
    })
  }

  /**
   * Imports OpenAPI 3.x / Swagger 2.0 JSON into live mock routes with synthesized example payloads.
   */
  public importOpenApiSpec(rawSpec: string | Record<string, any>): { imported: number; error?: string } {
    try {
      const spec = typeof rawSpec === 'string' ? JSON.parse(rawSpec) : rawSpec
      if (!spec || typeof spec !== 'object' || !spec.paths || typeof spec.paths !== 'object') {
        return { imported: 0, error: 'Invalid OpenAPI spec: missing "paths" object.' }
      }
      const allowedMethods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
      let imported = 0
      for (const [rawPath, pathItem] of Object.entries<any>(spec.paths)) {
        if (!pathItem || typeof pathItem !== 'object') continue
        const expressPath = rawPath.replace(/\{([^}]+)\}/g, ':$1')
        for (const methodKey of Object.keys(pathItem)) {
          const upper = methodKey.toUpperCase() as HttpMethod
          if (!allowedMethods.includes(upper)) continue
          const op = pathItem[methodKey]
          const responses = op?.responses || {}
          const successKey = Object.keys(responses).find((k) => /^2\d\d$/.test(k)) || Object.keys(responses)[0] || '200'
          const statusNum = parseInt(successKey, 10) || 200
          const respObj = responses[successKey] || {}
          const appJson = respObj?.content?.['application/json']
          let sampleBody = JSON.stringify({ success: true, endpoint: expressPath, id: '{{$uuid}}' }, null, 2)
          if (appJson?.example) {
            sampleBody = JSON.stringify(appJson.example, null, 2)
          } else if (appJson?.examples && Object.values<any>(appJson.examples)[0]?.value !== undefined) {
            sampleBody = JSON.stringify(Object.values<any>(appJson.examples)[0].value, null, 2)
          } else if (appJson?.schema) {
            sampleBody = JSON.stringify(this.synthesizeSchemaExample(appJson.schema, spec, 0), null, 2)
          }

          this.addEndpoint({
            name: op?.summary || op?.operationId || `${upper} ${expressPath}`,
            method: upper,
            path: expressPath,
            statusCode: statusNum,
            delayMs: 50,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            responseBody: sampleBody,
            contentType: 'application/json',
            isEnabled: true,
          })
          imported++
        }
      }
      if (imported === 0) {
        return { imported: 0, error: 'OpenAPI spec parsed cleanly, but no GET/POST/PUT/PATCH/DELETE paths were found.' }
      }
      return { imported }
    } catch (err: any) {
      return { imported: 0, error: err?.message || 'Failed to parse OpenAPI JSON.' }
    }
  }

  private synthesizeSchemaExample(schema: any, rootSpec: any, depth: number): any {
    if (!schema || depth > 5) return {}
    if (schema.$ref && typeof schema.$ref === 'string') {
      const refName = schema.$ref.split('/').pop() || ''
      const target = rootSpec?.components?.schemas?.[refName] || rootSpec?.definitions?.[refName]
      if (target) return this.synthesizeSchemaExample(target, rootSpec, depth + 1)
    }
    if (schema.example !== undefined) return schema.example
    if (schema.type === 'array') {
      return [this.synthesizeSchemaExample(schema.items || { type: 'object' }, rootSpec, depth + 1)]
    }
    if (schema.type === 'object' || schema.properties) {
      const obj: Record<string, any> = {}
      for (const [k, prop] of Object.entries<any>(schema.properties || {})) {
        obj[k] = this.synthesizeSchemaExample(prop, rootSpec, depth + 1)
      }
      return obj
    }
    if (schema.type === 'integer' || schema.type === 'number') return 42
    if (schema.type === 'boolean') return true
    if (schema.format === 'email') return '{{faker.email}}'
    if (schema.format === 'date-time') return '{{timestamp}}'
    if (schema.format === 'uuid') return '{{$uuid}}'
    return schema.enum?.[0] ?? 'sample'
  }

  public exportAsOpenApiSpec(): string {
    const paths: Record<string, Record<string, any>> = {}
    for (const ep of this.endpoints) {
      const oapiPath = ep.path.replace(/:([a-zA-Z0-9_]+)/g, '{$1}')
      if (!paths[oapiPath]) paths[oapiPath] = {}
      let example: any = ep.responseBody
      try {
        example = JSON.parse(ep.responseBody)
      } catch {
        // leave raw text example
      }
      paths[oapiPath][ep.method.toLowerCase()] = {
        summary: ep.name,
        responses: {
          [String(ep.statusCode)]: {
            description: `${ep.name} mock response`,
            content: {
              [ep.contentType || 'application/json']: { example },
            },
          },
        },
      }
    }
    return JSON.stringify(
      {
        openapi: '3.0.3',
        info: { title: 'IndoctrinatedEdit MockLab Export', version: '1.0.0' },
        servers: [{ url: `http://127.0.0.1:${this.serverPort}` }],
        paths,
      },
      null,
      2
    )
  }

  public exportAsExpressCode(): string {
    const lines = [
      `import express from 'express';`,
      `const app = express();`,
      `app.use(express.json());`,
      ``,
    ]
    for (const ep of this.endpoints.filter((e) => e.isEnabled)) {
      const methodLower = ep.method.toLowerCase()
      const delayLine = ep.delayMs > 0 ? `  await new Promise((r) => setTimeout(r, ${ep.delayMs}));\n` : ''
      lines.push(
        `app.${methodLower}(${JSON.stringify(ep.path)}, async (req, res) => {`,
        `${delayLine}  res.status(${ep.statusCode}).type(${JSON.stringify(ep.contentType || 'application/json')}).send(${JSON.stringify(ep.responseBody)});`,
        `});`,
        ``
      )
    }
    lines.push(`app.listen(${this.serverPort}, () => console.log('Mock server listening on http://127.0.0.1:${this.serverPort}'));`)
    return lines.join('\n')
  }

  public exportTrafficAsHar(): string {
    const har = {
      log: {
        version: '1.2',
        creator: { name: 'IndoctrinatedEdit MockLab', version: '6.3.3' },
        entries: this.trafficLogs.map((log) => ({
          startedDateTime: new Date().toISOString(),
          time: log.durationMs,
          request: {
            method: log.method,
            url: `http://127.0.0.1:${this.serverPort}${log.url.startsWith('/') ? log.url : '/' + log.url}`,
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(log.requestHeaders || {}).map(([name, value]) => ({ name, value })),
            queryString: [],
            headersSize: -1,
            bodySize: log.requestBody ? log.requestBody.length : 0,
            ...(log.requestBody ? { postData: { mimeType: 'application/json', text: log.requestBody } } : {}),
          },
          response: {
            status: log.statusCode,
            statusText: String(log.statusCode),
            httpVersion: 'HTTP/1.1',
            headers: [{ name: 'Content-Type', value: 'application/json' }],
            content: {
              size: (log.responseBody || '').length,
              mimeType: 'application/json',
              text: log.responseBody || '',
            },
            headersSize: -1,
            bodySize: (log.responseBody || '').length,
          },
          cache: {},
          timings: { send: 0, wait: log.durationMs, receive: 0 },
        })),
      },
    }
    return JSON.stringify(har, null, 2)
  }

  public toCurlCommand(
    method: HttpMethod,
    reqPath: string,
    headers?: Record<string, string>,
    body?: string
  ): string {
    const normalized = reqPath.startsWith('/') ? reqPath : `/${reqPath}`
    const parts = [`curl -X ${method} "http://127.0.0.1:${this.serverPort}${normalized}"`]
    for (const [k, v] of Object.entries(headers || {})) {
      parts.push(`  -H "${k}: ${String(v).replace(/"/g, '\\"')}"`)
    }
    if (body && ['POST', 'PUT', 'PATCH'].includes(method)) {
      parts.push(`  -d '${body.replace(/'/g, "'\\''")}'`)
    }
    return parts.join(' \\\n')
  }

  public getTrafficLogs(): MockTrafficLog[] {
    return [...this.trafficLogs]
  }

  public clearTrafficLogs(): void {
    this.trafficLogs = []
    this.notify()
  }

  /**
   * Simulates an incoming request and returns the templated mock response.
   */
  public async handleRequest(
    method: HttpMethod,
    path: string,
    requestHeaders: Record<string, string> = {},
    requestBody?: string
  ): Promise<{ statusCode: number; headers: Record<string, string>; body: string; durationMs: number }> {
    const start = performance.now()

    if (!this.isServerRunning) {
      return {
        statusCode: 503,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'MockLab server is offline' }),
        durationMs: 1,
      }
    }

    const cleanPath = path.split('?')[0]
    let matchedParams: Record<string, string> = {}
    const matched = this.endpoints.find((ep) => {
      if (!ep.isEnabled || ep.method !== method) return false
      if (ep.path === cleanPath) return true
      const params = this.extractDynamicParams(ep.path, cleanPath)
      if (params) {
        matchedParams = params
        return true
      }
      return false
    })

    if (!matched) {
      const durationMs = Math.round(performance.now() - start)
      const notFoundBody = JSON.stringify({
        error: 'ROUTE_NOT_FOUND',
        message: `No mock route matched ${method} ${path}`,
      })
      this.recordLog(method, path, undefined, 404, durationMs, requestHeaders, requestBody, notFoundBody)
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: notFoundBody,
        durationMs,
      }
    }

    // Delay + jitter simulation
    const jitter = matched.latencyJitterMs ? Math.floor(Math.random() * (matched.latencyJitterMs + 1)) : 0
    const effectiveDelay = Math.max(0, (matched.delayMs || 0) + jitter)
    if (effectiveDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, effectiveDelay))
    }

    matched.callCount++

    // Chaos / probabilistic fault injection
    const faultPct = Math.max(0, Math.min(100, Number(matched.errorRatePercent) || 0))
    if (faultPct > 0 && Math.random() * 100 < faultPct) {
      const faultStatus = Number(matched.errorStatusCode) || 503
      const faultBody = JSON.stringify({
        error: 'MOCKLAB_CHAOS_FAULT',
        message: `Injected simulated fault (${faultStatus}) at ${faultPct}% chaos rate`,
      }, null, 2)
      const durationMs = Math.round(performance.now() - start)
      this.recordLog(method, path, matched.id, faultStatus, durationMs, requestHeaders, requestBody, faultBody)
      return {
        statusCode: faultStatus,
        headers: { 'Content-Type': 'application/json', 'X-MockLab-Chaos': 'injected' },
        body: faultBody,
        durationMs,
      }
    }

    const query: Record<string, string> = {}
    const qIdx = path.indexOf('?')
    if (qIdx >= 0) {
      new URLSearchParams(path.slice(qIdx + 1)).forEach((v, k) => {
        query[k] = v
      })
    }
    let parsedBody: Record<string, any> | null = null
    if (requestBody) {
      try {
        parsedBody = JSON.parse(requestBody)
      } catch {
        parsedBody = null
      }
    }
    const normalizedHeaders = Object.fromEntries(
      Object.entries(requestHeaders || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
    )

    const expandedBody = this.expandDynamicTokens(matched.responseBody, {
      params: matchedParams,
      query,
      headers: normalizedHeaders,
      bodyJson: parsedBody,
    })
    const durationMs = Math.round(performance.now() - start)

    this.recordLog(method, path, matched.id, matched.statusCode, durationMs, requestHeaders, requestBody, expandedBody)

    return {
      statusCode: matched.statusCode,
      headers: matched.headers,
      body: expandedBody,
      durationMs,
    }
  }

  private extractDynamicParams(routePattern: string, actualPath: string): Record<string, string> | null {
    const routeParts = routePattern.split('/').filter(Boolean)
    const actualParts = actualPath.split('/').filter(Boolean)
    if (routeParts.length !== actualParts.length) return null
    const params: Record<string, string> = {}
    for (let i = 0; i < routeParts.length; i++) {
      if (routeParts[i].startsWith(':')) {
        params[routeParts[i].slice(1)] = decodeURIComponent(actualParts[i])
      } else if (routeParts[i] !== actualParts[i]) {
        return null
      }
    }
    return params
  }

  private expandDynamicTokens(
    template: string,
    ctx: {
      params?: Record<string, string>
      query?: Record<string, string>
      headers?: Record<string, string>
      bodyJson?: Record<string, any> | null
    } = {}
  ): string {
    let out = template || ''
    for (const [k, v] of Object.entries(ctx.params || {})) {
      out = out.replace(new RegExp(`\\{\\{\\s*(?:(?:req\\.)?params\\.)?${k}\\s*\\}\\}`, 'g'), v)
    }
    out = out.replace(/\{\{\s*req\.query\.([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => ctx.query?.[key] ?? '')
    out = out.replace(/\{\{\s*req\.headers\.([a-zA-Z0-9_-]+)\s*\}\}/gi, (_, key) => ctx.headers?.[key.toLowerCase()] ?? '')
    out = out.replace(/\{\{\s*req\.body\.([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, pathKey) => {
      if (!ctx.bodyJson || typeof ctx.bodyJson !== 'object') return ''
      const val = pathKey.split('.').reduce((acc: any, part: string) => (acc && acc[part] !== undefined ? acc[part] : undefined), ctx.bodyJson)
      return val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val)
    })

    const names = ['Alex Mercer', 'Elena Vance', 'Marcus Reed', 'Sarah Connor', 'Devon Miles']
    return out
      .replace(/\{\{\s*(?:\$uuid|faker\.uuid)\s*\}\}/g, () =>
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
              const r = (Math.random() * 16) | 0
              return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
            })
      )
      .replace(/\{\{\s*\$randomInt\s*\}\}/g, () => String(Math.floor(Math.random() * 10000)))
      .replace(/\{\{faker\.id\}\}/g, () => Math.floor(Math.random() * 90000 + 10000).toString())
      .replace(/\{\{faker\.name\}\}/g, () => names[Math.floor(Math.random() * names.length)])
      .replace(/\{\{faker\.email\}\}/g, () => `user_${Math.floor(Math.random() * 900)}@indoctrinated.io`)
      .replace(/\{\{timestamp\}\}/g, () => new Date().toISOString())
      .replace(/\{\{faker\.price\}\}/g, () => (Math.random() * 200 + 10).toFixed(2))
  }

  private recordLog(
    method: HttpMethod,
    url: string,
    matchedEndpointId: string | undefined,
    statusCode: number,
    durationMs: number,
    requestHeaders: Record<string, string>,
    requestBody: string | undefined,
    responseBody: string
  ): void {
    const log: MockTrafficLog = {
      id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      timestamp: new Date().toLocaleTimeString(),
      method,
      url,
      matchedEndpointId,
      statusCode,
      durationMs,
      requestHeaders,
      requestBody,
      responseBody: responseBody.length > 500 ? responseBody.substring(0, 500) + '...' : responseBody,
    }
    this.trafficLogs.unshift(log)
    if (this.trafficLogs.length > 100) this.trafficLogs.pop()
  }
}

export const mockLabService = new MockLabService()

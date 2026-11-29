/**
 * IndoctrinatedEdit - GraphQL & gRPC Studio Service
 * Schema introspection explorer, query/mutation composer, variables JSON editor, response timeline viewer, and code exporter.
 */

export interface GraphQLField {
  name: string
  type: string
  description?: string
  args?: { name: string; type: string; defaultValue?: string }[]
}

export interface GraphQLType {
  name: string
  kind: 'OBJECT' | 'INTERFACE' | 'UNION' | 'ENUM' | 'INPUT_OBJECT' | 'SCALAR'
  description?: string
  fields?: GraphQLField[]
}

export interface GraphQLSchemaDoc {
  queryType: string
  mutationType?: string
  subscriptionType?: string
  types: GraphQLType[]
}

export interface GraphQLQueryExecutionResult {
  data?: any
  errors?: { message: string; locations?: { line: number; column: number }[]; path?: string[] }[]
  durationMs: number
  sizeBytes: number
  statusCode: number
}

class GraphQLStudioService {
  private defaultEndpoint = 'https://countries.trevorblades.com/graphql'

  private sampleSchema: GraphQLSchemaDoc = {
    queryType: 'Query',
    mutationType: 'Mutation',
    subscriptionType: 'Subscription',
    types: [
      {
        name: 'Query',
        kind: 'OBJECT',
        description: 'Root Query Object for Indoctrinated Microservices',
        fields: [
          {
            name: 'user',
            type: 'User',
            description: 'Fetch user profile by unique ID',
            args: [{ name: 'id', type: 'ID!' }],
          },
          {
            name: 'users',
            type: '[User!]!',
            description: 'List paginated active users',
            args: [
              { name: 'limit', type: 'Int', defaultValue: '10' },
              { name: 'offset', type: 'Int', defaultValue: '0' },
            ],
          },
          {
            name: 'workspaceMetrics',
            type: 'WorkspaceMetrics!',
            description: 'Real-time telemetry and project health metrics',
          },
        ],
      },
      {
        name: 'Mutation',
        kind: 'OBJECT',
        description: 'Root Mutation Object',
        fields: [
          {
            name: 'createUser',
            type: 'User!',
            description: 'Provision a new developer workspace account',
            args: [{ name: 'input', type: 'CreateUserInput!' }],
          },
          {
            name: 'updateUserRole',
            type: 'User!',
            description: 'Assign or revoke team roles',
            args: [
              { name: 'id', type: 'ID!' },
              { name: 'role', type: 'UserRole!' },
            ],
          },
        ],
      },
      {
        name: 'User',
        kind: 'OBJECT',
        description: 'Developer workspace user profile',
        fields: [
          { name: 'id', type: 'ID!' },
          { name: 'username', type: 'String!' },
          { name: 'email', type: 'String!' },
          { name: 'role', type: 'UserRole!' },
          { name: 'createdAt', type: 'String!' },
          { name: 'activeProjectsCount', type: 'Int!' },
        ],
      },
      {
        name: 'WorkspaceMetrics',
        kind: 'OBJECT',
        description: 'Aggregated editor performance and CPU usage',
        fields: [
          { name: 'cpuUsagePercent', type: 'Float!' },
          { name: 'memoryUsageMb', type: 'Float!' },
          { name: 'activeAiSessions', type: 'Int!' },
        ],
      },
      {
        name: 'UserRole',
        kind: 'ENUM',
        description: 'System access roles',
        fields: [
          { name: 'ADMIN', type: 'Role' },
          { name: 'ARCHITECT', type: 'Role' },
          { name: 'DEVELOPER', type: 'Role' },
          { name: 'VIEWER', type: 'Role' },
        ],
      },
      {
        name: 'CreateUserInput',
        kind: 'INPUT_OBJECT',
        description: 'Payload for provisioning a new account',
        fields: [
          { name: 'username', type: 'String!' },
          { name: 'email', type: 'String!' },
          { name: 'role', type: 'UserRole' },
        ],
      },
    ],
  }

  public getSchema(): GraphQLSchemaDoc {
    return this.sampleSchema
  }

  public getDefaultEndpoint(): string {
    return this.defaultEndpoint
  }

  public extractOperationNames(query: string): string[] {
    const names: string[] = []
    const re = /\b(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(query || '')) !== null) {
      if (!names.includes(m[1])) names.push(m[1])
    }
    return names
  }

  public prettifyQuery(query: string): string {
    const tokens = (query || '')
      .replace(/\s*\{/g, ' {\n')
      .replace(/\s*\}/g, '\n}\n')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    let indent = 0
    const out: string[] = []
    for (const line of tokens) {
      if (line.startsWith('}')) indent = Math.max(0, indent - 1)
      out.push(`${'  '.repeat(indent)}${line}`)
      if (line.endsWith('{')) indent++
    }
    return out.join('\n')
  }

  public exportSchemaSdl(types: GraphQLType[]): string {
    return (types || [])
      .map((t) => {
        if (t.kind === 'ENUM') {
          const vals = (t.fields || []).map((f) => `  ${f.name}`).join('\n')
          return `enum ${t.name} {\n${vals}\n}`
        }
        const kw = t.kind === 'INPUT_OBJECT' ? 'input' : t.kind === 'INTERFACE' ? 'interface' : 'type'
        const fields = (t.fields || [])
          .map((f) => {
            const argsStr = f.args && f.args.length > 0 ? `(${f.args.map((a) => `${a.name}: ${a.type}`).join(', ')})` : ''
            return `  ${f.name}${argsStr}: ${f.type}`
          })
          .join('\n')
        return `${kw} ${t.name} {\n${fields}\n}`
      })
      .join('\n\n')
  }

  public async executeQuery(
    endpoint: string,
    query: string,
    variablesJson = '{}',
    headers: Record<string, string> = {},
    operationName?: string
  ): Promise<GraphQLQueryExecutionResult> {
    const start = performance.now()

    let parsedVars = {}
    try {
      if (variablesJson.trim()) {
        parsedVars = JSON.parse(variablesJson)
      }
    } catch {
      return {
        errors: [{ message: 'Variables JSON syntax is invalid' }],
        durationMs: 1,
        sizeBytes: 42,
        statusCode: 400,
      }
    }

    try {
      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...headers,
      }
      const payload: Record<string, any> = { query, variables: parsedVars }
      if (operationName?.trim()) {
        payload.operationName = operationName.trim()
      }
      const reqBody = JSON.stringify(payload)

      // Prefer CORS-free Electron main-process HTTP proxy when available
      if (typeof window !== 'undefined' && window.electronAPI?.infra?.httpRequest) {
        const proxyRes = await window.electronAPI.infra.httpRequest({
          url: endpoint,
          method: 'POST',
          headers: reqHeaders,
          body: reqBody,
          timeoutMs: 15000,
        })
        if (proxyRes.status > 0) {
          try {
            const json = JSON.parse(proxyRes.body)
            return {
              data: json.data,
              errors: json.errors,
              durationMs: proxyRes.latencyMs,
              sizeBytes: proxyRes.sizeBytes,
              statusCode: proxyRes.status,
            }
          } catch {
            return {
              errors: [{ message: `HTTP ${proxyRes.status} ${proxyRes.statusText}: Non-JSON response` }],
              durationMs: proxyRes.latencyMs,
              sizeBytes: proxyRes.sizeBytes,
              statusCode: proxyRes.status,
            }
          }
        }
        // In Electron desktop mode, surface real network/DNS/TLS errors honestly instead of faking 200 OK
        return {
          errors: [{ message: proxyRes.error || `Could not reach GraphQL endpoint: ${endpoint}` }],
          durationMs: proxyRes.latencyMs,
          sizeBytes: 0,
          statusCode: 0,
        }
      }

      // Browser fetch fallback
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 6000)

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: reqHeaders,
          body: reqBody,
          signal: controller.signal,
        })
        const rawText = await response.text()
        const durationMs = Math.round(performance.now() - start)
        const sizeBytes = new Blob([rawText]).size

        try {
          const json = JSON.parse(rawText)
          return {
            data: json.data,
            errors: json.errors,
            durationMs,
            sizeBytes,
            statusCode: response.status,
          }
        } catch {
          return {
            errors: [{ message: `HTTP ${response.status} ${response.statusText}: Non-JSON response` }],
            durationMs,
            sizeBytes,
            statusCode: response.status,
          }
        }
      } catch (err: any) {
        const durationMs = Math.round(performance.now() - start)
        const isLocalSandbox =
          endpoint === '/graphql' ||
          endpoint.startsWith('mock://') ||
          /^https?:\/\/(?:localhost|127\.0\.0\.1):5173\/graphql/i.test(endpoint)

        if (isLocalSandbox) {
          const simulatedData = this.resolveSimulatedQuery(query)
          const sizeBytes = new Blob([JSON.stringify(simulatedData)]).size
          return {
            data: simulatedData,
            durationMs,
            sizeBytes,
            statusCode: 200,
          }
        }

        return {
          errors: [{ message: err?.message || `Failed to reach GraphQL endpoint: ${endpoint}` }],
          durationMs,
          sizeBytes: 0,
          statusCode: 0,
        }
      } finally {
        clearTimeout(timeoutId)
      }
    } catch {
      return {
        errors: [{ message: 'Failed to execute GraphQL query against endpoint' }],
        durationMs: Math.round(performance.now() - start),
        sizeBytes: 64,
        statusCode: 500,
      }
    }
  }

  private formatTypeRef(typeRef: any): string {
    if (!typeRef) return 'Any'
    if (typeRef.kind === 'NON_NULL') return `${this.formatTypeRef(typeRef.ofType)}!`
    if (typeRef.kind === 'LIST') return `[${this.formatTypeRef(typeRef.ofType)}]`
    return typeRef.name || typeRef.kind || 'Any'
  }

  /**
   * Run live GraphQL `__schema` introspection against an endpoint.
   */
  public async introspectSchema(endpoint: string, headers: Record<string, string> = {}): Promise<GraphQLType[] | null> {
    const typeRefFragment = `kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } }`
    const introspectionQuery = `
      query IntrospectionQuery {
        __schema {
          types {
            name
            kind
            description
            fields {
              name
              description
              args {
                name
                defaultValue
                type { ${typeRefFragment} }
              }
              type { ${typeRefFragment} }
            }
            inputFields {
              name
              description
              type { ${typeRefFragment} }
            }
            enumValues {
              name
              description
            }
          }
        }
      }
    `
    const res = await this.executeQuery(endpoint, introspectionQuery, '{}', headers)
    const types = res.data?.__schema?.types
    if (!Array.isArray(types)) return null
    return types
      .filter((t: any) => {
        if (!t?.name || String(t.name).startsWith('__')) return false
        const hasFields = Array.isArray(t.fields) && t.fields.length > 0
        const hasInputFields = Array.isArray(t.inputFields) && t.inputFields.length > 0
        const hasEnums = Array.isArray(t.enumValues) && t.enumValues.length > 0
        return hasFields || hasInputFields || hasEnums || t.kind === 'SCALAR' || t.kind === 'UNION'
      })
      .map((t: any) => {
        let fields: GraphQLField[] = []
        if (Array.isArray(t.fields) && t.fields.length > 0) {
          fields = t.fields.map((f: any) => ({
            name: f.name,
            type: this.formatTypeRef(f.type),
            description: f.description || '',
            args: Array.isArray(f.args)
              ? f.args.map((a: any) => ({
                  name: a.name,
                  type: this.formatTypeRef(a.type),
                  defaultValue: a.defaultValue ?? undefined,
                }))
              : undefined,
          }))
        } else if (Array.isArray(t.inputFields) && t.inputFields.length > 0) {
          fields = t.inputFields.map((f: any) => ({
            name: f.name,
            type: this.formatTypeRef(f.type),
            description: f.description || '',
          }))
        } else if (Array.isArray(t.enumValues) && t.enumValues.length > 0) {
          fields = t.enumValues.map((ev: any) => ({
            name: ev.name,
            type: t.name,
            description: ev.description || '',
          }))
        }
        return {
          name: t.name,
          kind: t.kind || 'OBJECT',
          description: t.description || '',
          fields,
        }
      })
  }

  /**
   * Pure-JS gRPC `.proto` inspection & unary invocation via Electron IPC.
   */
  public async inspectGrpcProto(protoPath: string) {
    if (typeof window === 'undefined' || !window.electronAPI?.infra?.grpcInspectProto) {
      return { ok: false, services: [], error: 'gRPC client requires the Electron desktop runtime.' }
    }
    return window.electronAPI.infra.grpcInspectProto(protoPath)
  }

  public async invokeGrpcUnary(options: {
    protoPath: string
    address: string
    serviceName: string
    methodName: string
    payload: Record<string, any>
    metadata?: Record<string, string>
    useTls?: boolean
  }) {
    if (typeof window === 'undefined' || !window.electronAPI?.infra?.grpcInvoke) {
      return { ok: false, latencyMs: 0, error: 'gRPC client requires the Electron desktop runtime.' }
    }
    return window.electronAPI.infra.grpcInvoke(options)
  }

  public exportGrpcCode(
    protoPath: string,
    address: string,
    serviceName: string,
    methodName: string,
    payloadJson = '{}',
    useTls = false,
    format: 'grpcurl' | 'node' = 'grpcurl'
  ): string {
    if (format === 'grpcurl') {
      const tlsFlag = useTls ? '' : '-plaintext '
      const importFlag = protoPath ? `-proto "${protoPath}" ` : ''
      const cleanPayload = payloadJson.replace(/\s+/g, ' ').trim() || '{}'
      return `grpcurl ${tlsFlag}${importFlag}-d '${cleanPayload.replace(/'/g, "'\\''")}' ${address} ${serviceName}/${methodName}`
    }
    return `import * as grpc from '@grpc/grpc-js'\nimport * as protoLoader from '@grpc/proto-loader'\n\nconst pkgDef = await protoLoader.load(${JSON.stringify(protoPath || 'service.proto')})\nconst loaded: any = grpc.loadPackageDefinition(pkgDef)\nconst ServiceCtor = ${JSON.stringify(serviceName)}.split('.').reduce((acc: any, p: string) => acc?.[p], loaded)\nconst client = new ServiceCtor(${JSON.stringify(address)}, ${useTls ? 'grpc.credentials.createSsl()' : 'grpc.credentials.createInsecure()'})\nclient[${JSON.stringify(methodName)}](${payloadJson || '{}'}, (err: any, res: any) => {\n  if (err) console.error(err)\n  else console.log(res)\n})\n`
  }

  public exportCode(
    query: string,
    language: 'apollo' | 'urql' | 'fetch' | 'curl' | 'typescript',
    endpointUrl = '/graphql',
    variablesJson = '{}',
    headers: Record<string, string> = {}
  ): string {
    let parsedVars: Record<string, any> = {}
    try {
      const v = JSON.parse(variablesJson || '{}')
      if (v && typeof v === 'object') parsedVars = v
    } catch {
      // ignore invalid JSON
    }
    const mergedHeaders: Record<string, string> = { 'Content-Type': 'application/json', ...headers }
    const hasVars = Object.keys(parsedVars).length > 0
    const opMatch = query.match(/(query|mutation|subscription)\s+([A-Za-z0-9_]+)/)
    const rawKind = opMatch ? opMatch[1] : /^\s*mutation\b/i.test(query) ? 'mutation' : /^\s*subscription\b/i.test(query) ? 'subscription' : 'query'
    const opName = opMatch ? opMatch[2] : 'WorkspaceOperation'
    const apolloHook = rawKind === 'mutation' ? 'useMutation' : rawKind === 'subscription' ? 'useSubscription' : 'useQuery'
    const urqlHook = rawKind === 'mutation' ? 'useMutation' : rawKind === 'subscription' ? 'useSubscription' : 'useQuery'

    switch (language) {
      case 'apollo':
        return `import { gql, ${apolloHook} } from '@apollo/client'\n\nexport const ${opName.toUpperCase()}_DOC = gql\`\n${query.trim()}\n\`\n\nexport function use${opName}() {\n  return ${apolloHook}(${opName.toUpperCase()}_DOC${hasVars ? `, {\n    variables: ${JSON.stringify(parsedVars, null, 2).replace(/\n/g, '\n    ')},\n  }` : ''})\n}\n`
      case 'urql':
        return `import { ${urqlHook} } from 'urql'\n\nconst ${rawKind}Doc = \`\n${query.trim()}\n\`\n\nexport function use${opName}() {\n  return ${urqlHook}(${rawKind === 'mutation' ? `${rawKind}Doc` : `{ query: ${rawKind}Doc${hasVars ? `, variables: ${JSON.stringify(parsedVars)}` : ''} }`})\n}\n`
      case 'fetch':
        return `// Native Fetch API GraphQL Request\nconst response = await fetch('${endpointUrl}', {\n  method: 'POST',\n  headers: ${JSON.stringify(mergedHeaders, null, 2).replace(/\n/g, '\n  ')},\n  body: JSON.stringify({\n    query: \`${query.trim()}\`,${hasVars ? `\n    variables: ${JSON.stringify(parsedVars)},` : ''}\n  })\n})\nconst { data, errors } = await response.json()\n`
      case 'curl': {
        const payloadObj = hasVars ? { query: query.trim(), variables: parsedVars } : { query: query.trim() }
        const escapedPayload = JSON.stringify(payloadObj).replace(/'/g, "'\\''")
        const headerFlags = Object.entries(mergedHeaders)
          .map(([k, v]) => `  -H "${k}: ${String(v).replace(/"/g, '\\"')}"`)
          .join(' \\\n')
        return `curl -X POST '${endpointUrl}' \\\n${headerFlags} \\\n  -d '${escapedPayload}'\n`
      }
      case 'typescript': {
        const varProps = Object.entries(parsedVars)
          .map(([k, v]) => `  ${k}: ${typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'}`)
          .join('\n')
        return `// TypeScript GraphQL Document Types (${opName})\nexport const ${opName}Query = \`\n${query.trim()}\n\` as const\n\nexport interface ${opName}Variables {\n${varProps || '  [key: string]: unknown'}\n}\n\nexport interface GraphQLResponse<T> {\n  data?: T\n  errors?: Array<{ message: string; path?: string[] }>\n}\n`
      }
    }
  }

  private resolveSimulatedQuery(query: string): any {
    const q = query.toLowerCase()
    if (q.includes('metrics')) {
      return {
        workspaceMetrics: {
          cpuUsagePercent: 12.8,
          memoryUsageMb: 894.5,
          activeAiSessions: 2,
        },
      }
    }
    if (q.includes('users') || q.includes('user')) {
      return {
        users: [
          {
            id: 'usr_9941a',
            username: 'demo_architect',
            email: 'architect@example.local',
            role: 'ARCHITECT',
            createdAt: '2026-09-18T18:00:00Z',
            activeProjectsCount: 4,
          },
          {
            id: 'usr_208',
            username: 'elena_vance',
            email: 'elena@example.com',
            role: 'DEVELOPER',
            createdAt: '2026-09-17T12:30:00Z',
            activeProjectsCount: 2,
          },
        ],
      }
    }
    return {
      success: true,
      message: 'Query executed successfully against offline sample GraphQL schema.',
    }
  }
}

export const graphQLStudioService = new GraphQLStudioService()

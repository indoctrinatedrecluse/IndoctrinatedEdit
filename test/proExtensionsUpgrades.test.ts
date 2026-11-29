import { describe, it, expect, beforeEach } from 'vitest'
import { mockLabService } from '../src/services/mockLabService'
import { graphQLStudioService } from '../src/services/graphQLStudioService'
import { socketService } from '../src/services/socketService'
import { remoteProtocolService } from '../src/services/remoteProtocolService'
import { dockerService } from '../src/services/dockerService'
import { cryptoDevToolsService } from '../src/services/cryptoDevToolsService'
import { svgStudioService } from '../src/services/svgStudioService'
import { AiTokenizer } from '../src/services/aiTokenizer'
import { AiService } from '../src/services/aiService'
import { normalizeMessagesForProvider } from '../packages/sdk/aiCore'

describe('Pro Extensions Feature Upgrades Verification', () => {
  describe('1. MockLab Pro (OpenAPI, Chaos, HAR, Route Workflows)', () => {
    it('supports route duplication, traffic-to-route promotion, OpenAPI import/export, HAR, and cURL', async () => {
      const created = mockLabService.addEndpoint({
        name: 'Orders Route',
        method: 'POST',
        path: '/api/orders/:orderId',
        statusCode: 201,
        delayMs: 25,
        latencyJitterMs: 5,
        errorRatePercent: 0,
        errorStatusCode: 503,
        headers: { 'Content-Type': 'application/json', 'X-Mock-Suite': 'pro' },
        responseBody: JSON.stringify({ orderId: '{{params.orderId}}', ref: '{{$uuid}}' }),
        contentType: 'application/json',
        isEnabled: true,
      })

      const copy = mockLabService.duplicateEndpoint(created.id)
      expect(copy).toBeDefined()
      expect(copy!.path).toBe('/api/orders/:orderId-copy')

      const res = await mockLabService.handleRequest('POST', '/api/orders/ord_77', undefined, {})
      expect(res.statusCode).toBe(201)
      const parsed = JSON.parse(res.body)
      expect(parsed.orderId).toBe('ord_77')

      const promoted = mockLabService.promoteTrafficToRoute({
        id: 'log-1',
        timestamp: Date.now(),
        method: 'GET',
        url: '/api/unmapped?tab=all',
        statusCode: 404,
        latencyMs: 3,
        responseBody: '{"error":"Not found"}',
      })
      expect(promoted.path).toBe('/api/unmapped')
      expect(promoted.statusCode).toBe(200)

      const specStr = mockLabService.exportAsOpenApiSpec()
      const spec = JSON.parse(specStr)
      expect(spec.openapi).toBe('3.0.3')
      expect(spec.paths['/api/orders/{orderId}']).toBeDefined()

      const expressCode = mockLabService.exportAsExpressCode()
      expect(expressCode).toContain('app.post("/api/orders/:orderId"')

      const har = JSON.parse(mockLabService.exportTrafficAsHar())
      expect(har.log.version).toBe('1.2')
      expect(har.log.entries.length).toBeGreaterThan(0)

      const curl = mockLabService.toCurlCommand(created.method, created.path, created.headers)
      expect(curl).toContain('curl -X POST')
      expect(curl).toContain('http://127.0.0.1:')

      mockLabService.deleteEndpoint(created.id)
      mockLabService.deleteEndpoint(copy!.id)
      mockLabService.deleteEndpoint(promoted.id)
    })
  })

  describe('2. GraphQL & gRPC Studio Pro', () => {
    it('prettifies GraphQL queries, exports SDL, generates mutation/subscription React/urql hooks, and gRPC codegen', () => {
      const pretty = graphQLStudioService.prettifyQuery('query GetUser($id: ID!) { user(id: $id) { id name } }')
      expect(pretty).toContain('\n')
      expect(pretty).toContain('  user(id: $id) {')

      const sdl = graphQLStudioService.exportSchemaSdl(graphQLStudioService.getSchema().types)
      expect(sdl).toContain('type Query')

      const apolloMut = graphQLStudioService.exportCode(
        'mutation UpdateTitle($title: String!) { updateTitle(title: $title) { id } }',
        'apollo',
        'https://api.example.com/graphql',
        '{"title":"Hello"}'
      )
      expect(apolloMut).toContain('useMutation')
      expect(apolloMut).toContain('useUpdateTitle')

      const urqlSub = graphQLStudioService.exportCode(
        'subscription OnBuildEvent { buildEvents { status } }',
        'urql',
        'https://api.example.com/graphql'
      )
      expect(urqlSub).toContain('useSubscription')
      expect(urqlSub).toContain('useOnBuildEvent')

      const grpcCli = graphQLStudioService.exportGrpcCode(
        'protos/auth.proto',
        'localhost:50051',
        'auth.AuthService',
        'Login',
        '{"email":"dev@example.com"}',
        false,
        'grpcurl'
      )
      expect(grpcCli).toContain('grpcurl -plaintext')
      expect(grpcCli).toContain('auth.AuthService/Login')

      const grpcNode = graphQLStudioService.exportGrpcCode(
        'protos/auth.proto',
        'localhost:50051',
        'auth.AuthService',
        'Login',
        '{"email":"dev@example.com"}',
        true,
        'node'
      )
      expect(grpcNode).toContain('@grpc/grpc-js')
      expect(grpcNode).toContain('createSsl()')
    })
  })

  describe('3. WebSocket & Event Streams Pro', () => {
    it('decodes Socket.IO/STOMP/JSON frames, exports NDJSON, and manages saved profiles', () => {
      const sio = socketService.decodeFrame('42["chat:message",{"text":"hello"}]')
      expect(sio.badge).toBe('Socket.IO EVENT')
      expect(sio.formatted).toContain('"chat:message"')

      const stomp = socketService.decodeFrame('MESSAGE\ndestination:/topic/alerts\n\nhi\u0000')
      expect(stomp.badge).toBe('STOMP')
      expect(stomp.formatted).toContain('^@')

      const jsonDec = socketService.decodeFrame('{"ok":true,"n":1}')
      expect(jsonDec.badge).toBe('JSON')

      const prof = socketService.saveProfile('Staging WS', { protocol: 'ws', url: 'wss://echo.example.com' })
      expect(socketService.getSavedProfiles().some((p) => p.id === prof.id)).toBe(true)
      socketService.deleteProfile(prof.id)
      expect(socketService.getSavedProfiles().some((p) => p.id === prof.id)).toBe(false)

      const ndjson = socketService.exportMessagesNdjson()
      expect(typeof ndjson).toBe('string')
    })
  })

  describe('4. Remote Protocol Studio Pro', () => {
    it('normalizes POSIX and root remote paths accurately in joinRemotePath', () => {
      expect(remoteProtocolService.joinRemotePath('/', 'etc')).toBe('/etc')
      expect(remoteProtocolService.joinRemotePath('/var/log/', 'syslog')).toBe('/var/log/syslog')
      expect(remoteProtocolService.joinRemotePath('.', 'app.env')).toBe('./app.env')
    })
  })

  describe('5. Docker & K8s Studio Pro', () => {
    it('handles custom Compose YAML stdin execution gracefully in fallback mode and builds compose files', async () => {
      const compose = dockerService.generateComposeFromContainers(dockerService.getContainers(), {
        name: 'redis-cache',
        image: 'redis:7-alpine',
        port: '6379:6379',
      })
      expect(compose).toContain('redis-cache:')
      expect(compose).toContain('6379:6379')

      const res = await dockerService.runComposeAsync('up', undefined, 'services:\n  api:\n    image: node:22-alpine\n')
      expect(typeof res.output).toBe('string')
      expect(res.output.length).toBeGreaterThan(0)
    })
  })

  describe('6. CryptoLab Pro (RFC 2104 HMAC JWT, Asymmetric ES256 JWKS, Checksums, SAN DER)', () => {
    it('signs sample HS256 JWT with real HMAC-SHA256 verifying against default secret', async () => {
      const token = cryptoDevToolsService.generateSampleJwt('usr_pro', 'admin', 3600, 'my-256-bit-secret')
      const verified = await cryptoDevToolsService.verifyJwtAsync(token, 'my-256-bit-secret')
      expect(verified.valid).toBe(true)
      expect(verified.algorithm).toBe('HS256')

      const wrong = await cryptoDevToolsService.verifyJwtAsync(token, 'wrong-secret')
      expect(wrong.valid).toBe(false)
    })

    it('generates ECDSA-P256 keypair, exports JWKS, signs ES256 JWT and verifies against JWKS', async () => {
      const kp = await cryptoDevToolsService.generateKeyPairAsync('ECDSA-P256')
      expect(kp.fingerprint).toContain('SHA256:')

      const exported = await cryptoDevToolsService.exportPublicKeyAsJwkAsync(kp.publicKey, 'ECDSA-P256', 'k1')
      expect(exported.jwk.kid).toBe('k1')
      expect(exported.jwks.keys).toHaveLength(1)

      const now = Math.floor(Date.now() / 1000)
      const jwt = await cryptoDevToolsService.signJwtAsymmetricAsync(
        { sub: 'svc-worker', iat: now, exp: now + 600 },
        kp.privateKey,
        'ES256',
        'k1'
      )
      const resJwks = await cryptoDevToolsService.verifyJwtAsymmetricAsync(jwt, JSON.stringify(exported.jwks))
      expect(resJwks.valid).toBe(true)
      expect(resJwks.matchedKid).toBe('k1')
    })

    it('computes real MD5, SHA-1, SHA-256, and SHA-512 checksums over binary bytes and rejects invalid certs cleanly', async () => {
      const bytes = new TextEncoder().encode('IndoctrinatedEdit Pro Checksum')
      const sums = await cryptoDevToolsService.computeBytesChecksumsAsync(bytes)
      expect(sums.sizeBytes).toBe(bytes.length)
      expect(sums.md5).toHaveLength(32)
      expect(sums.sha1).toHaveLength(40)
      expect(sums.sha256).toHaveLength(64)
      expect(sums.sha512).toHaveLength(128)

      const invalidCert = cryptoDevToolsService.inspectCertificate('not a pem certificate')
      expect(invalidCert.isValid).toBe(false)
      expect(invalidCert.parsedMode).toBe('invalid')
      expect(invalidCert.validTo).toBe('N/A')

      // Synchronous RFC 6238 TOTP matches Web Crypto async HMAC-SHA1 implementation
      const fixedTs = 1700000000000
      const syncTotp = cryptoDevToolsService.generateTotp('JBSWY3DPEHPK3PXP', 30, 6, fixedTs)
      const asyncTotp = await cryptoDevToolsService.generateTotpAsync('JBSWY3DPEHPK3PXP', 30, 6, fixedTs)
      expect(syncTotp.code).toBe(asyncTotp.code)
    })

    it('surfaces real transport failures for non-mock GraphQL and SSE endpoints', async () => {
      const gqlErr = await graphQLStudioService.executeQuery('http://127.0.0.1:59998/graphql', '{ __typename }')
      expect(gqlErr.statusCode).toBe(0)
      expect(gqlErr.errors?.length).toBeGreaterThan(0)

      const sseConnected = await socketService.connect({
        url: 'http://127.0.0.1:59998/events',
        protocolType: 'sse',
      })
      expect(sseConnected).toBe(false)
      expect(socketService.getIsConnected()).toBe(false)
    })
  })

  describe('7. SVG & Asset Studio Pro (Optimizer, Sprite Fix, Multi-Color, Vue/Svelte/CSS Mask, .ICO Binary)', () => {
    it('strips metadata & empty groups, extracts/swaps colors, generates Vue/Svelte/CSS Mask, and encodes .ICO headers', () => {
      const raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>x</metadata><title>t</title><g></g><path d="M 1.23456 2.34567 H 10 V 20 Z" fill="#112233" stroke="#445566" /></svg>`
      const opt = svgStudioService.optimizeSvg(raw, { precision: 1, stripMetadata: true, removeEmptyGroups: true })
      expect(opt.optimizedSvg).not.toContain('<metadata>')
      expect(opt.optimizedSvg).not.toContain('<g></g>')
      expect(opt.optimizedSvg).toContain('1.2 2.3')

      const sprite = svgStudioService.generateSpriteSheet([{ id: 'home', viewBox: '0 0 24 24', content: raw }])
      expect(sprite).not.toContain('<symbol id="home" viewBox="0 0 24 24">\n    <svg')

      expect(svgStudioService.extractColors(raw)).toEqual(['#112233', '#445566'])
      const swapped = svgStudioService.swapColorMap(raw, { '#112233': '#FF0000' })
      expect(swapped).toContain('fill="#FF0000"')
      expect(swapped).toContain('stroke="#445566"')

      expect(svgStudioService.generateVueComponent(raw)).toContain('<script setup lang="ts">')
      expect(svgStudioService.generateSvelteComponent(raw)).toContain('$props()')
      expect(svgStudioService.toCssMask(raw)).toContain('-webkit-mask: url(')

      const cmds = svgStudioService.parsePathCommands('M 0 0 h 10 v 5 s 2 2 4 0 a 5 5 0 0 1 10 0 z')
      expect(cmds.map((c) => c.type)).toEqual(['M', 'L', 'L', 'C', 'A', 'Z'])

      const ico = svgStudioService.encodePngBuffersToIco([
        { width: 16, height: 16, pngBytes: new Uint8Array([1, 2, 3, 4]) },
        { width: 32, height: 32, pngBytes: new Uint8Array([5, 6, 7, 8]) },
      ])
      expect(ico[2]).toBe(1) // Type 1 = ICO
      expect(ico[4]).toBe(2) // Count = 2 images
      expect(ico[6]).toBe(16) // First entry width
      expect(ico[22]).toBe(32) // Second entry width
    })
  })

  describe('8. AI Multi-Model Assistant Pro (Pricing, Cached Tokens, Threads, Multimodal)', () => {
    beforeEach(() => {
      AiService.saveGenerationConfig({ temperature: 0.2, maxOutputTokens: 8192 })
    })

    it('calculates cached token savings and covers newer preset models', () => {
      const fullCost = AiTokenizer.estimateCost('claude-sonnet-4-5', 1_000_000, 0, 0)
      const cachedCost = AiTokenizer.estimateCost('claude-sonnet-4-5', 1_000_000, 0, 800_000)
      expect(fullCost).toBe(3)
      expect(cachedCost).toBeLessThan(fullCost)

      const dsV4Cost = AiTokenizer.estimateCost('deepseek/deepseek-v4-pro', 1_000_000, 1_000_000)
      expect(dsV4Cost).toBeCloseTo(2.74, 2)
    })

    it('exports Markdown cleanly and converts multimodal image user messages for AI SDK', () => {
      const md = AiService.exportConversationMarkdown([
        { id: '1', role: 'user', content: 'Review this bug', timestamp: 1 },
        { id: '2', role: 'assistant', content: 'Fixed it cleanly.', timestamp: 2 },
      ])
      expect(md).toContain('## User')
      expect(md).toContain('## Assistant')

      const normalized = normalizeMessagesForProvider([
        {
          role: 'user',
          content: 'Inspect screenshot',
          images: [{ dataUrl: 'data:image/png;base64,iVBOR', mimeType: 'image/png' }],
        },
      ])
      expect(Array.isArray(normalized[0].content)).toBe(true)
      expect(normalized[0].content[1]).toEqual({
        type: 'image',
        image: 'data:image/png;base64,iVBOR',
        mediaType: 'image/png',
      })
    })
  })
})

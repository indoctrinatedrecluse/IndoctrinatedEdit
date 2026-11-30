import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AntigravityAcpClient,
  AcpWorkspaceHistoryManager,
  resolveWorkspaceHistoryIdentity,
  detectAcpBinary,
  validateAcpCommand,
  classifyAcpActionCategory,
  shouldAutoApproveAcpAction,
  isAuthErrorText,
  extractAuthUrl,
} from '../electron/antigravity-acp-service'
import { splitMarkdownSegments, renderMarkdownBlock } from '../src/utils/markdownRenderer'
import {
  antigravityAcpService,
  buildWorkspaceHistoryContextPreamble,
  DEFAULT_ACP_PROFILES,
} from '../src/services/antigravityAcpService'
import { extensionRegistry } from '../src/extensions/extensionRegistry'
import { AcpStreamEvent } from '../packages/sdk/types'

// Polyfill localStorage for Node Vitest environment
if (typeof globalThis.localStorage === 'undefined') {
  let store: Record<string, string> = {}
  globalThis.localStorage = {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = String(value)
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      store = {}
    },
    length: 0,
    key: (_i: number) => null,
  }
}

/**
 * Full-capability mock ACP v1 JSON-RPC 2.0 server run via `node <script>` to verify:
 * - initialize (with fs + terminal capabilities)
 * - session/new (with mcpServers forwarding)
 * - available_commands_update (slash commands)
 * - session/prompt streaming (plan, thought, tool_call, tool_call_update, message_chunk)
 * - bidirectional session/request_permission approval
 * - bidirectional fs/read_text_file & fs/write_text_file
 * - bidirectional terminal/create, terminal/wait_for_exit, terminal/output, terminal/release
 */
const MOCK_ACP_SERVER_JS = `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let nextAgentReqId = 9000;
const pendingAgentReqs = new Map();
let lastMcpCount = 0;

function callClient(method, params) {
  const id = ++nextAgentReqId;
  return new Promise((resolve, reject) => {
    pendingAgentReqs.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  // Handle responses to Agent -> Client requests
  if (msg.id !== undefined && !msg.method) {
    const entry = pendingAgentReqs.get(msg.id);
    if (entry) {
      pendingAgentReqs.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message));
      else entry.resolve(msg.result);
    }
    return;
  }

  if (msg.method === 'initialize') {
    const caps = msg.params?.clientCapabilities || {};
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'antigravity-mock', version: '2.0.0', terminalCap: Boolean(caps.terminal) },
        authMethods: [{ id: 'oauth-personal', name: 'Google Personal Account (Pro/Ultra)' }],
      },
    });
  } else if (msg.method === 'session/new') {
    lastMcpCount = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers.length : 0;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess_acp_test_001',
        modes: {
          currentModeId: 'code',
          availableModes: [
            { id: 'code', name: 'Code' },
            { id: 'plan', name: 'Plan' },
          ],
        },
        models: {
          currentModelId: 'gemini-2.5-pro',
          availableModels: [
            { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
          ],
        },
      },
    });
    // Advertise slash commands
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_acp_test_001',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'plan', description: 'Generate implementation plan' },
            { name: 'test', description: 'Run project test suite' },
          ],
        },
      },
    });
  } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_model') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    const promptText = msg.params.prompt[0].text;

    // 1. Stream plan + thought + tool call start
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'plan',
          entries: [{ content: 'Read, edit, and verify via terminal', status: 'in_progress' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Checking file & executing verification command via ACP...' },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc_1',
          title: 'Edit sample.txt & run node check',
          kind: 'edit',
          status: 'in_progress',
        },
      },
    });

    // 2. Request permission
    const permResult = await callClient('session/request_permission', {
      sessionId: sid,
      toolCall: { toolCallId: 'tc_1', title: 'Edit sample.txt', kind: 'edit' },
      options: [
        { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
    });

    // 3. Read workspace file via fs/read_text_file
    const fsRead = await callClient('fs/read_text_file', { path: 'sample.txt' });

    // 4. Write updated workspace file via fs/write_text_file
    await callClient('fs/write_text_file', {
      path: 'output.txt',
      content: 'Written by ACP agent',
    });

    // 5. Run real command via terminal/create -> wait_for_exit -> output -> release
    const term = await callClient('terminal/create', {
      sessionId: sid,
      command: process.execPath,
      args: ['-e', 'console.log("acp-term-ok")'],
    });
    const exitRes = await callClient('terminal/wait_for_exit', { terminalId: term.terminalId });
    const outRes = await callClient('terminal/output', { terminalId: term.terminalId });
    await callClient('terminal/release', { terminalId: term.terminalId });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc_1',
          status: 'completed',
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text:
              'Permission=' + permResult.outcome.optionId +
              ' File=' + (fsRead.content || '').trim() +
              ' Term=' + (outRes.output || '').trim() +
              ' Exit=' + exitRes.exitCode +
              ' McpCount=' + lastMcpCount +
              ' Prompt=' + promptText,
          },
        },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`

describe('Antigravity Official ACP Client & Studio Extension Tests', () => {
  let tmpDir: string
  let mockServerPath: string
  let client: AntigravityAcpClient

  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indoctrinated-acp-'))
    mockServerPath = path.join(tmpDir, 'mock-acp-agent.cjs')
    fs.writeFileSync(mockServerPath, MOCK_ACP_SERVER_JS, 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'sample.txt'), 'Hello from workspace file!', 'utf8')
    client = new AntigravityAcpClient()
  })

  afterEach(async () => {
    await client.disconnect()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup lock
    }
  })

  it('should detect an existing executable and gracefully report missing binaries', async () => {
    const nodeDet = await detectAcpBinary(process.execPath)
    expect(nodeDet.installed).toBe(true)
    expect(nodeDet.resolvedPath).toBe(process.execPath)
    expect(nodeDet.version).toBeTruthy()

    const missingDet = await detectAcpBinary('definitely-not-installed-agy-binary-xyz-999')
    expect(missingDet.installed).toBe(false)
    expect(missingDet.error).toContain('not found')
  })

  it('should block destructive commands and allow safe developer commands via validateAcpCommand', () => {
    expect(validateAcpCommand('rm -rf /').safe).toBe(false)
    expect(validateAcpCommand('git push origin main --force').safe).toBe(false)
    expect(validateAcpCommand('format c:').safe).toBe(false)
    expect(validateAcpCommand('reg delete HKLM\\Software\\Policies').safe).toBe(false)
    expect(validateAcpCommand('').safe).toBe(false)

    expect(validateAcpCommand('npm test').safe).toBe(true)
    expect(validateAcpCommand('git status').safe).toBe(true)
    expect(validateAcpCommand('node -e "console.log(1)"').safe).toBe(true)
  })

  it('should complete full ACP v1 stdio handshake, fs read/write, terminal execution, MCP forwarding, slash commands, and permissions', async () => {
    const events: AcpStreamEvent[] = []
    client.onEvent((ev) => {
      events.push(ev)
      if (ev.type === 'permission_request') {
        client.respondPermission(ev.request.requestId, 'allow_once')
      }
    })

    const status = await client.connect({
      command: process.execPath,
      args: [mockServerPath],
      cwd: tmpDir,
      mcpServers: [{ name: 'test-mcp', command: 'npx', args: ['-y', 'demo-mcp'] }],
    })

    expect(status.state).toBe('ready')
    expect(status.protocolVersion).toBe(1)
    expect(status.agentInfo?.name).toBe('antigravity-mock')
    expect(status.sessionId).toBe('sess_acp_test_001')
    expect(status.modes?.map((m) => m.id)).toEqual(['code', 'plan'])
    expect(status.models?.map((m) => m.modelId)).toContain('gemini-2.5-pro')

    // Switch mode & model cleanly
    await client.setMode('plan')
    await client.setModel('gemini-2.5-flash')
    expect(client.getStatus().currentModeId).toBe('plan')
    expect(client.getStatus().currentModelId).toBe('gemini-2.5-flash')

    // Send prompt and verify full streaming + permission + fs read/write + terminal execution round-trip
    const promptRes = await client.sendPrompt('Inspect and run')
    expect(promptRes.stopReason).toBe('end_turn')

    expect(events.some((e) => e.type === 'commands_updated' && e.commands.some((c) => c.name === 'plan'))).toBe(true)
    expect(events.some((e) => e.type === 'plan' && e.entries.length === 1)).toBe(true)
    expect(events.some((e) => e.type === 'thought_chunk' && e.text.includes('verification command'))).toBe(true)
    expect(events.some((e) => e.type === 'tool_call' && e.toolCall.toolCallId === 'tc_1')).toBe(true)
    expect(events.some((e) => e.type === 'tool_call_update' && e.toolCall.status === 'completed')).toBe(true)
    expect(events.some((e) => e.type === 'permission_request')).toBe(true)

    const fileWritten = events.find((e) => e.type === 'file_written') as Extract<AcpStreamEvent, { type: 'file_written' }>
    expect(fileWritten).toBeDefined()
    expect(fileWritten.afterContent).toBe('Written by ACP agent')
    expect(fileWritten.isNewFile).toBe(true)
    expect(fs.readFileSync(path.join(tmpDir, 'output.txt'), 'utf8')).toBe('Written by ACP agent')

    const msgChunk = events.find((e) => e.type === 'message_chunk') as Extract<AcpStreamEvent, { type: 'message_chunk' }>
    expect(msgChunk).toBeDefined()
    expect(msgChunk.text).toContain('Permission=allow_once')
    expect(msgChunk.text).toContain('File=Hello from workspace file!')
    expect(msgChunk.text).toContain('Term=acp-term-ok')
    expect(msgChunk.text).toContain('Exit=0')
    expect(msgChunk.text).toContain('McpCount=1')
    expect(msgChunk.text).toContain('Prompt=Inspect and run')
  })

  it('should persist custom ACP profiles in AntigravityAcpService and expose default presets', () => {
    expect(DEFAULT_ACP_PROFILES.some((p) => p.id === 'antigravity' && p.command === 'agy')).toBe(true)
    expect(DEFAULT_ACP_PROFILES.some((p) => p.id === 'gemini-cli')).toBe(true)

    antigravityAcpService.saveProfile({
      id: 'custom',
      name: 'Custom ACP',
      command: '/usr/local/bin/agy',
      args: ['acp', '--verbose'],
    })

    const saved = antigravityAcpService.getProfile()
    expect(saved.command).toBe('/usr/local/bin/agy')
    expect(saved.args).toEqual(['acp', '--verbose'])
  })

  it('should have registered the Google Antigravity ACP extension in ExtensionRegistry', () => {
    const ext = extensionRegistry.get('indoctrinated.ext.antigravity')
    expect(ext).toBeDefined()
    expect(ext?.name).toContain('Google Antigravity')
    expect(ext?.category).toBe('AI')
    expect(ext?.status).toBe('Active')
    expect(ext?.languages?.[0]?.id).toBe('python')
    expect(ext?.snippetsCount).toBeGreaterThan(0)
  })

  it('should accurately detect auth/login errors and extract OAuth URLs from CLI output', () => {
    expect(isAuthErrorText('Authentication required: please sign in first')).toBe(true)
    expect(isAuthErrorText('HTTP 401 unauthenticated')).toBe(true)
    expect(isAuthErrorText('Not logged in. Run `agy login` or open https://accounts.google.com/o/oauth2/auth?client_id=123.')).toBe(true)
    expect(isAuthErrorText('Syntax error in tsconfig.json')).toBe(false)

    expect(
      extractAuthUrl('Open https://accounts.google.com/o/oauth2/auth?code=abc123. to continue')
    ).toBe('https://accounts.google.com/o/oauth2/auth?code=abc123')
    expect(extractAuthUrl('No URL present')).toBeUndefined()
  })

  it('should transition to authenticating when session/new rejects with auth error even if authMethods is empty', async () => {
    const authServerPath = path.join(tmpDir, 'mock-acp-no-methods.cjs')
    fs.writeFileSync(
      authServerPath,
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } }) + '\\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32001, message: 'User not logged in. Visit https://accounts.google.com/signin to authenticate.' }
    }) + '\\n');
  }
});
`,
      'utf8'
    )

    const status = await client.connect({
      command: process.execPath,
      args: [authServerPath],
      cwd: tmpDir,
    })

    expect(status.state).toBe('authenticating')
    expect(status.processAlive).toBe(true)
    expect(status.authUrl).toBe('https://accounts.google.com/signin')
    expect(status.lastError).toContain('not logged in')
  })

  it('should transition to authenticating when ACP server prints login stderr and exits early', async () => {
    const crashAuthServerPath = path.join(tmpDir, 'mock-acp-stderr-exit.cjs')
    fs.writeFileSync(
      crashAuthServerPath,
      `
process.stderr.write('Error: Not logged in. Please sign in at https://antigravity.google/auth before starting acp.\\n');
process.exit(1);
`,
      'utf8'
    )

    const status = await client.connect({
      command: process.execPath,
      args: [crashAuthServerPath],
      cwd: tmpDir,
    })

    expect(status.state).toBe('authenticating')
    expect(status.processAlive).toBe(false)
    expect(status.authUrl).toBe('https://antigravity.google/auth')
  })

  it('should authenticate via ACP authenticate RPC and establish a ready session', async () => {
    const rpcAuthPath = path.join(tmpDir, 'mock-acp-rpc-auth.cjs')
    fs.writeFileSync(
      rpcAuthPath,
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let authed = false;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        authMethods: [{ id: 'oauth-personal', name: 'Google Personal' }]
      }
    }) + '\\n');
  } else if (msg.method === 'authenticate') {
    authed = true;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
  } else if (msg.method === 'session/new') {
    if (!authed) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32001, message: 'Authentication required' }
      }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { sessionId: 'sess_after_auth' }
      }) + '\\n');
    }
  }
});
`,
      'utf8'
    )

    const initial = await client.connect({
      command: process.execPath,
      args: [rpcAuthPath],
      cwd: tmpDir,
    })
    expect(initial.state).toBe('authenticating')
    expect(initial.processAlive).toBe(true)

    const ready = await client.authenticate('oauth-personal')
    expect(ready.state).toBe('ready')
    expect(ready.sessionId).toBe('sess_after_auth')
  })

  it('should provide platform-specific manual CLI install commands and fallback dock wiring', () => {
    expect(antigravityAcpService.getManualInstallCommand('agy', 'win32')).toBe(
      'irm https://antigravity.google/cli/install.ps1 | iex'
    )
    expect(antigravityAcpService.getManualInstallCommand('agy', 'linux')).toBe(
      'curl -fsSL https://antigravity.google/cli/install.sh | bash'
    )
    expect(antigravityAcpService.getManualInstallCommand('gemini', 'win32')).toBe(
      'npm install -g @google/gemini-cli'
    )

    const rightPaneSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/RightDock/RightAuxiliaryPane.tsx'),
      'utf8'
    )
    expect(rightPaneSrc).toContain("onFallbackToAiChat={() => onSelectTab('ai')}")
    expect(rightPaneSrc).toContain('onOpenAiKeyVault={onOpenAiKeyVault}')
  })

  it('should classify ACP action categories and enforce interactive / default / turbo policies', () => {
    expect(classifyAcpActionCategory({ kind: 'read', title: 'Read file' })).toBe('read')
    expect(classifyAcpActionCategory({ kind: 'edit', title: 'Edit file' })).toBe('write')
    expect(classifyAcpActionCategory({ kind: 'execute', title: 'Run command' })).toBe('command')
    expect(classifyAcpActionCategory({ title: 'Run npm test in terminal' })).toBe('command')
    expect(classifyAcpActionCategory({ title: 'Modify src/index.ts' })).toBe('write')

    // Interactive asks for every non-read action (reads remain auto-allowed in default/turbo, prompt in interactive if requested)
    expect(shouldAutoApproveAcpAction('interactive', 'read')).toBe(false)
    expect(shouldAutoApproveAcpAction('interactive', 'write')).toBe(false)
    expect(shouldAutoApproveAcpAction('interactive', 'command')).toBe(false)

    // Default auto-approves reads + writes, requires approval for commands & ambiguous actions
    expect(shouldAutoApproveAcpAction('default', 'read')).toBe(true)
    expect(shouldAutoApproveAcpAction('default', 'write')).toBe(true)
    expect(shouldAutoApproveAcpAction('default', 'command')).toBe(false)
    expect(shouldAutoApproveAcpAction('default', 'other')).toBe(false)

    // Turbo / YOLO pre-approves everything
    expect(shouldAutoApproveAcpAction('turbo', 'read')).toBe(true)
    expect(shouldAutoApproveAcpAction('turbo', 'write')).toBe(true)
    expect(shouldAutoApproveAcpAction('turbo', 'command')).toBe(true)
    expect(shouldAutoApproveAcpAction('turbo', 'other')).toBe(true)
  })

  it('should auto-approve edits in default mode, prompt commands until switched to turbo, and emit file_read / terminal_executed telemetry', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indoctrinated-acp-modes-'))
    const sampleFile = path.join(tmpDir, 'notes.txt')
    fs.writeFileSync(sampleFile, 'initial note\n', 'utf8')

    const mockPolicyAgentPath = path.join(tmpDir, 'mock-acp-policy.cjs')
    fs.writeFileSync(
      mockPolicyAgentPath,
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let reqCounter = 500;
const pending = new Map();
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id && msg.result !== undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg.result);
    return;
  }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_policy_1' } });
  } else if (msg.method === 'session/prompt') {
    const askPerm = (kind, title) => new Promise((resolve) => {
      const id = ++reqCounter;
      pending.set(id, resolve);
      send({
        jsonrpc: '2.0',
        id,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_policy_1',
          toolCall: { toolCallId: 'tc_' + id, title, kind },
          options: [
            { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
          ]
        }
      });
    });

    // 1. Read file via fs/read_text_file
    const readId = ++reqCounter;
    await new Promise((r) => {
      pending.set(readId, r);
      send({ jsonrpc: '2.0', id: readId, method: 'fs/read_text_file', params: { path: ${JSON.stringify(sampleFile)} } });
    });

    // 2. Edit permission (should auto-approve in Default mode)
    const editPerm = await askPerm('edit', 'Edit notes.txt');

    // 3. Execute permission (should pause for approval in Default mode until setApprovalMode('turbo'))
    const cmdPerm = await askPerm('execute', 'Run node --version');

    // 4. Create terminal via terminal/create
    const termId = ++reqCounter;
    const termCreated = await new Promise((r) => {
      pending.set(termId, r);
      send({ jsonrpc: '2.0', id: termId, method: 'terminal/create', params: { command: process.execPath, args: ['-v'] } });
    });

    const waitId = ++reqCounter;
    await new Promise((r) => {
      pending.set(waitId, r);
      send({ jsonrpc: '2.0', id: waitId, method: 'terminal/wait_for_exit', params: { terminalId: termCreated.terminalId } });
    });

    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: editPerm?.outcome?.optionId + ':' + cmdPerm?.outcome?.optionId }
    });
  }
});
`,
      'utf8'
    )

    const client = new AntigravityAcpClient()
    const events: AcpStreamEvent[] = []
    client.onEvent((ev) => events.push(ev))

    try {
      const status = await client.connect({
        command: process.execPath,
        args: [mockPolicyAgentPath],
        cwd: tmpDir,
        approvalMode: 'default',
      })
      expect(status.approvalMode).toBe('default')

      // Trigger permission_request listener so when execute stalls in default mode, we flip to turbo and auto-flush it!
      let promptedForCommand = false
      client.onEvent((ev) => {
        if (ev.type === 'permission_request' && ev.request.toolCall.kind === 'execute') {
          promptedForCommand = true
          client.setApprovalMode('turbo')
        }
      })

      const res = await client.sendPrompt('Inspect and verify notes')
      expect(res.stopReason).toBe('allow_once:allow_once')
      expect(promptedForCommand).toBe(true)
      expect(events.some((e) => e.type === 'file_read' && e.path === sampleFile)).toBe(true)
      expect(events.some((e) => e.type === 'permission_auto_approved' && e.category === 'write')).toBe(true)
      expect(events.some((e) => e.type === 'permission_auto_approved' && e.category === 'command')).toBe(true)
      expect(events.some((e) => e.type === 'terminal_executed' && e.exitCode === 0)).toBe(true)
    } finally {
      await client.disconnect()
      await new Promise((r) => setTimeout(r, 80))
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })
      } catch {
        // Ignore transient Windows file lock during process teardown
      }
    }
  })

  it('should parse markdown segments (including unclosed streaming fences), tables, headings, task lists, and protected inline code', () => {
    const md = [
      '# Architecture Overview',
      '',
      'Inspect `my_snake_case_var` inside `src/utils/markdownRenderer.ts:42` carefully.',
      '',
      '- [x] Completed step',
      '- [ ] Pending step',
      '',
      '| Module | Role |',
      '| --- | --- |',
      '| `acp` | Client runtime |',
      '',
      '```typescript',
      'const x = 1',
    ].join('\n')

    const segments = splitMarkdownSegments(md)
    expect(segments).toHaveLength(2)
    expect(segments[0].type).toBe('markdown')
    expect(segments[1]).toEqual({
      type: 'code',
      lang: 'typescript',
      content: 'const x = 1',
      isStreamingUnclosed: true,
    })

    const html = renderMarkdownBlock(segments[0].content)
    expect(html).toContain('<h1 class="md-heading md-h1">Architecture Overview</h1>')
    // Ensure underscores inside backticks are NOT mangled into <em>
    expect(html).toContain('my_snake_case_var</code>')
    expect(html).not.toContain('<em>snake</em>')
    // Ensure clickable file chip has data-file-path and data-line attributes
    expect(html).toContain('data-file-path="src/utils/markdownRenderer.ts"')
    expect(html).toContain('data-line="42"')
    // Ensure task list & table rendered
    expect(html).toContain('md-task-list')
    expect(html).toContain('<table class="md-table">')
    expect(html).toContain('<td>Client runtime</td>')
  })

  it('should isolate Antigravity workspace history on disk, reload on reopen, auto-archive on new chat, and clear archived only', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'indoctrinated-acp-hist-'))
    const wsA = path.join(tmpBase, 'workspace-alpha')
    const wsB = path.join(tmpBase, 'workspace-beta')
    fs.mkdirSync(wsA, { recursive: true })
    fs.mkdirSync(wsB, { recursive: true })

    try {
      // Same workspace with trailing separator resolves identical identity hash
      const idA1 = resolveWorkspaceHistoryIdentity(wsA)
      const idA2 = resolveWorkspaceHistoryIdentity(`${wsA}${path.sep}`)
      const idB = resolveWorkspaceHistoryIdentity(wsB)
      expect(idA1.hash).toBe(idA2.hash)
      expect(idA1.hash).not.toBe(idB.hash)

      const manager1 = new AcpWorkspaceHistoryManager(path.join(tmpBase, 'store'))
      manager1.saveThread(wsA, {
        id: 'thread-a-1',
        workspacePath: wsA,
        title: 'Refactor auth service',
        createdAt: 1000,
        updatedAt: 2000,
        archived: false,
        messageCount: 2,
        filesWrittenCount: 1,
        filesReadCount: 1,
        commandsCount: 1,
        preview: 'Updated token refresh.',
        messages: [
          { id: 'u1', role: 'user', content: 'Refactor auth service', timestamp: 1000 },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Updated token refresh cleanly.',
            timestamp: 2000,
            activity: {
              filesRead: [{ path: path.join(wsA, 'src/auth.ts'), kind: 'read', count: 1, timestamp: 1500 }],
              filesWritten: [{ path: path.join(wsA, 'src/auth.ts'), kind: 'write', count: 1, addedLines: 5, removedLines: 2, timestamp: 1800 }],
              commandsRun: [{ id: 'c1', command: 'npm test', exitCode: 0 }],
              autoApprovedCount: 1,
              startedAt: 1000,
              completedAt: 2000,
            },
          },
        ],
      })

      manager1.saveThread(wsB, {
        id: 'thread-b-1',
        workspacePath: wsB,
        title: 'Build Rust parser',
        createdAt: 1500,
        updatedAt: 2500,
        archived: false,
        messageCount: 1,
        filesWrittenCount: 0,
        filesReadCount: 0,
        commandsCount: 0,
        preview: 'cargo check',
        messages: [{ id: 'ub1', role: 'user', content: 'Build Rust parser', timestamp: 1500 }],
      })

      // Strict workspace isolation: wsB must never see wsA conversations or load wsA threads
      expect(manager1.list(wsB).threads.map((t) => t.id)).toEqual(['thread-b-1'])
      expect(manager1.getThread(wsB, 'thread-a-1')).toBeNull()

      // Reopen IDE with fresh manager instance -> wsA history & latest thread reload intact
      const managerReopened = new AcpWorkspaceHistoryManager(path.join(tmpBase, 'store'))
      const listA = managerReopened.list(wsA)
      expect(listA.threads).toHaveLength(1)
      expect(listA.activeThreadId).toBe('thread-a-1')
      const reloadedA = managerReopened.getThread(wsA, 'thread-a-1')
      expect(reloadedA?.messages).toHaveLength(2)
      expect(reloadedA?.messages[1].activity?.filesWritten[0].addedLines).toBe(5)

      // Starting a new chat automatically archives older non-empty chat in wsA
      const next = managerReopened.archiveActiveAndNew(wsA, 'thread-a-1')
      expect(next.activeThreadId).not.toBe('thread-a-1')
      expect(next.threads.find((t) => t.id === 'thread-a-1')?.archived).toBe(true)

      // Add a new active chat in wsA, then clear archived conversations -> active chat preserved!
      managerReopened.saveThread(wsA, {
        id: next.activeThreadId,
        workspacePath: wsA,
        title: 'Add unit tests',
        createdAt: 3000,
        updatedAt: 4000,
        archived: false,
        messageCount: 1,
        filesWrittenCount: 0,
        filesReadCount: 0,
        commandsCount: 0,
        preview: 'Add unit tests',
        messages: [{ id: 'u2', role: 'user', content: 'Add unit tests', timestamp: 3000 }],
      })

      const preamble = buildWorkspaceHistoryContextPreamble(
        managerReopened.getThread(wsA, next.activeThreadId),
        [managerReopened.getThread(wsA, 'thread-a-1')!]
      )
      expect(preamble).toContain('[Workspace Conversation History Context]')
      expect(preamble).toContain('Refactor auth service')
      expect(preamble).toContain('Edited files: auth.ts')

      const cleared = managerReopened.clearArchived(wsA)
      expect(cleared.removedCount).toBe(1)
      expect(cleared.threads.map((t) => t.id)).toEqual([next.activeThreadId])
      expect(managerReopened.getThread(wsA, 'thread-a-1')).toBeNull()
      // Unrelated wsB remains completely untouched
      expect(managerReopened.list(wsB).threads).toHaveLength(1)
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })

  it('should wrap header & controls bars downward without overlap in AI Chat & Antigravity CSS', () => {
    const aiCss = fs.readFileSync(
      path.join(process.cwd(), 'src/components/AiChat/AiChatPanel.css'),
      'utf8'
    )
    const agCss = fs.readFileSync(
      path.join(process.cwd(), 'src/components/Antigravity/AntigravityStudioView.css'),
      'utf8'
    )
    expect(aiCss).toMatch(/\.ai-panel-header\s*\{[\s\S]*flex-wrap:\s*wrap;/)
    expect(aiCss).toMatch(/\.ai-header-left\s*\{[\s\S]*flex-wrap:\s*wrap;/)
    expect(aiCss).toMatch(/\.ai-mode-toggle-bar\s*\{[\s\S]*flex-wrap:\s*wrap;/)
    expect(aiCss).toMatch(/\.input-box-container\s*\{[\s\S]*border-radius:\s*20px;/)
    expect(aiCss).toMatch(/\.ai-chat-panel\s+\.user-bubble\s*\{[\s\S]*border-radius:\s*18px\s+18px\s+5px\s+18px;/)
    expect(agCss).toMatch(/\.ag-header\s*\{[\s\S]*flex-wrap:\s*wrap;/)
    expect(agCss).toMatch(/\.ag-controls-bar\s*\{[\s\S]*flex-wrap:\s*wrap;/)
    expect(agCss).toMatch(/\.ag-composer-box\s*\{[\s\S]*border-radius:\s*22px;/)
    expect(agCss).toMatch(/\.ag-msg-bubble\.user\s*\{[\s\S]*border-radius:\s*18px\s+18px\s+5px\s+18px;/)
  })
})

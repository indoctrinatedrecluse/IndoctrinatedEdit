/**
 * IndoctrinatedEdit - Antigravity Official ACP Client Service
 * Bridges the renderer UI to the Electron main-process ACP v1 JSON-RPC 2.0 stdio client,
 * spawning the user's locally installed, unmodified official `agy acp` binary (or any
 * ACP-compatible coding agent) so personal Pro/Ultra/Business Google subscriptions work
 * natively without extracting or proxying OAuth credentials.
 */

import {
  AcpAgentProfile,
  AcpApprovalMode,
  AcpBinaryDetection,
  AcpInstallResult,
  AcpMcpServerSpec,
  AcpStatusInfo,
  AcpStreamEvent,
  AcpWorkspaceThread,
  AcpWorkspaceThreadSummary,
} from '@sdk/types'
import { McpService } from './mcpService'

const STORAGE_KEY_PROFILE = 'indoctrinated_antigravity_acp_profile'
const STORAGE_KEY_APPROVAL_MODE = 'indoctrinated_antigravity_acp_approval_mode'
const STORAGE_KEY_CARRY_OVER = 'indoctrinated_antigravity_acp_carry_over'
const STORAGE_KEY_BROWSER_HISTORY_PREFIX = 'indoctrinated_antigravity_ws_history_'
const ANTIGRAVITY_INSTALL_URL = 'https://antigravity.google/docs/cli/reference'

function browserWorkspaceKey(workspaceRoot?: string): string {
  const clean = (workspaceRoot || '').trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  if (!clean || clean === 'default') return '__global__'
  let hash = 2166136261
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `ws_${(hash >>> 0).toString(16)}`
}

/**
 * Formats a concise, bounded history digest strictly from the active workspace's
 * saved conversations so a fresh ACP session inherits project context automatically.
 */
export function buildWorkspaceHistoryContextPreamble(
  activeThread: AcpWorkspaceThread | null,
  recentArchivedThreads: AcpWorkspaceThread[],
  maxChars = 3200
): string {
  const sections: string[] = []

  const formatThread = (t: AcpWorkspaceThread, label: string): string => {
    const msgs = Array.isArray(t.messages) ? t.messages : []
    if (msgs.length === 0) return ''
    const recentMsgs = msgs.slice(-6)
    const filesEdited = new Set<string>()
    const filesRead = new Set<string>()
    const commands = new Set<string>()
    for (const m of msgs) {
      for (const fw of m.activity?.filesWritten || []) filesEdited.add(fw.path.split(/[/\\]/).pop() || fw.path)
      for (const fr of m.activity?.filesRead || []) filesRead.add(fr.path.split(/[/\\]/).pop() || fr.path)
      for (const cmd of m.activity?.commandsRun || []) commands.add(cmd.command)
    }
    const lines: string[] = [`- ${label}: "${t.title}" (${msgs.length} msgs)`]
    if (filesEdited.size > 0) lines.push(`  Edited files: ${[...filesEdited].slice(0, 8).join(', ')}`)
    if (filesRead.size > 0) lines.push(`  Read files: ${[...filesRead].slice(0, 8).join(', ')}`)
    if (commands.size > 0) lines.push(`  Commands: ${[...commands].slice(0, 5).join('; ')}`)
    for (const m of recentMsgs) {
      const snippet = (m.content || '').trim().replace(/\s+/g, ' ').slice(0, 220)
      if (snippet) {
        lines.push(`  ${m.role === 'user' ? 'User' : 'Assistant'}: ${snippet}`)
      }
    }
    return lines.join('\n')
  }

  if (activeThread && activeThread.messages?.length > 0) {
    const formatted = formatThread(activeThread, 'Current Thread')
    if (formatted) sections.push(formatted)
  }

  for (const archived of recentArchivedThreads.slice(0, 3)) {
    const formatted = formatThread(archived, 'Archived Thread')
    if (formatted) sections.push(formatted)
  }

  if (sections.length === 0) return ''
  const combined = `[Workspace Conversation History Context]\n${sections.join('\n')}`
  return combined.length > maxChars ? `${combined.slice(0, maxChars)}\n…(history truncated)` : combined
}

export const DEFAULT_ACP_PROFILES: AcpAgentProfile[] = [
  {
    id: 'antigravity',
    name: 'Google Antigravity (agy acp)',
    command: 'agy',
    args: ['acp'],
    description:
      'Official Google Antigravity CLI ACP server. Uses your authenticated Google personal (Free/Pro/Ultra) or business account directly.',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI (ACP)',
    command: 'gemini',
    args: ['--experimental-acp'],
    description: 'Connects to a locally installed Gemini CLI running in ACP mode.',
  },
  {
    id: 'custom',
    name: 'Custom ACP Agent',
    command: 'agy',
    args: ['acp'],
    description: 'Point to any ACP v1-compatible CLI binary and arguments.',
  },
]

class AntigravityAcpService {
  private profile: AcpAgentProfile
  private approvalMode: AcpApprovalMode
  private status: AcpStatusInfo
  private eventListeners = new Set<(event: AcpStreamEvent) => void>()
  private statusListeners = new Set<(status: AcpStatusInfo) => void>()
  private ipcUnsubscribe: (() => void) | null = null

  constructor() {
    this.profile = this.loadProfile()
    this.approvalMode = this.loadApprovalMode()
    this.status = {
      state: 'disconnected',
      binary: {
        installed: false,
        command: this.profile.command,
        installUrl: ANTIGRAVITY_INSTALL_URL,
      },
      sessionId: null,
      approvalMode: this.approvalMode,
    }
    this.attachIpcEvents()
  }

  private loadApprovalMode(): AcpApprovalMode {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY_APPROVAL_MODE)
        if (raw === 'default' || raw === 'turbo' || raw === 'interactive') {
          return raw
        }
      }
    } catch {
      // ignore storage errors
    }
    return 'default'
  }

  private loadProfile(): AcpAgentProfile {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY_PROFILE)
        if (raw) {
          const parsed = JSON.parse(raw) as AcpAgentProfile
          if (parsed?.command && Array.isArray(parsed.args)) {
            return parsed
          }
        }
      }
    } catch {
      // ignore corrupted storage
    }
    return { ...DEFAULT_ACP_PROFILES[0] }
  }

  private attachIpcEvents(): void {
    if (this.ipcUnsubscribe) return
    if (typeof window !== 'undefined' && window.electronAPI?.antigravity?.onEvent) {
      this.ipcUnsubscribe = window.electronAPI.antigravity.onEvent((event) => {
        if (event.type === 'status') {
          this.status = event.status
          this.notifyStatus()
        }
        this.notifyEvent(event)
      })
    }
  }

  private notifyEvent(event: AcpStreamEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('[AntigravityAcpService] event listener error:', err)
      }
    }
  }

  private notifyStatus(): void {
    const snapshot = this.getStatus()
    for (const listener of this.statusListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('[AntigravityAcpService] status listener error:', err)
      }
    }
  }

  public isElectronAvailable(): boolean {
    return typeof window !== 'undefined' && Boolean(window.electronAPI?.antigravity?.connect)
  }

  public getProfile(): AcpAgentProfile {
    return { ...this.profile, args: [...this.profile.args] }
  }

  public saveProfile(profile: AcpAgentProfile): void {
    this.profile = {
      ...profile,
      command: profile.command.trim() || 'agy',
      args: Array.isArray(profile.args) ? profile.args.filter(Boolean) : ['acp'],
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(this.profile))
      }
    } catch {
      // ignore storage quota errors
    }
  }

  public getStatus(): AcpStatusInfo {
    return { ...this.status }
  }

  public onEvent(listener: (event: AcpStreamEvent) => void): () => void {
    this.attachIpcEvents()
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  public onStatusChanged(listener: (status: AcpStatusInfo) => void): () => void {
    this.attachIpcEvents()
    this.statusListeners.add(listener)
    listener(this.getStatus())
    return () => this.statusListeners.delete(listener)
  }

  public async detectCli(command?: string): Promise<AcpBinaryDetection> {
    const target = command || this.profile.command
    if (!this.isElectronAvailable()) {
      const fallback: AcpBinaryDetection = {
        installed: false,
        command: target,
        installUrl: ANTIGRAVITY_INSTALL_URL,
        error: 'ACP stdio spawning requires running IndoctrinatedEdit as the Electron desktop app.',
      }
      this.status = { ...this.status, binary: fallback, lastError: fallback.error }
      this.notifyStatus()
      return fallback
    }

    this.attachIpcEvents()
    const binary = await window.electronAPI!.antigravity.detectCli(target)
    this.status = { ...this.status, binary }
    this.notifyStatus()
    return binary
  }

  public async syncStatus(): Promise<AcpStatusInfo> {
    if (!this.isElectronAvailable()) return this.getStatus()
    this.attachIpcEvents()
    const remote = await window.electronAPI!.antigravity.getStatus()
    this.status = remote
    this.notifyStatus()
    return remote
  }

  /**
   * Maps enabled external stdio/SSE MCP Studio servers into ACP v1 `mcpServers` format
   * so `agy acp` automatically inherits the user's configured MCP tools.
   */
  public collectAcpMcpServers(): AcpMcpServerSpec[] {
    try {
      return McpService.getServers()
        .filter((s) => s.enabled && (s.transport === 'stdio' || s.transport === 'sse'))
        .map((s) => {
          if (s.transport === 'sse' && s.url) {
            return {
              type: 'sse' as const,
              name: s.name,
              url: s.url,
              headers: s.headers
                ? Object.entries(s.headers).map(([name, value]) => ({ name, value }))
                : [],
            }
          }
          return {
            name: s.name,
            command: s.command || 'npx',
            args: s.args || [],
            env: s.env
              ? Object.entries(s.env).map(([name, value]) => ({ name, value }))
              : [],
          }
        })
    } catch {
      return []
    }
  }

  public getManualInstallCommand(command?: string, platformOverride?: string): string {
    const cmd = (command || this.profile.command || 'agy').trim()
    if (cmd === 'gemini') {
      return 'npm install -g @google/gemini-cli'
    }
    const platform =
      platformOverride ||
      (typeof navigator !== 'undefined' && /win/i.test(navigator.platform)
        ? 'win32'
        : typeof process !== 'undefined'
          ? process.platform
          : 'linux')
    if (platform === 'win32') {
      return 'irm https://antigravity.google/cli/install.ps1 | iex'
    }
    return 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
  }

  public async installCli(command?: string): Promise<AcpInstallResult> {
    if (!this.isElectronAvailable()) {
      return {
        success: false,
        error: 'Automatic CLI installation requires running IndoctrinatedEdit as the Electron desktop app.',
        logs: [],
      }
    }
    this.attachIpcEvents()
    const target = (command || this.profile.command || 'agy').trim()
    const res = await window.electronAPI!.antigravity.installCli(target)
    if (res.binary) {
      this.status = { ...this.status, binary: res.binary }
      this.notifyStatus()
    }
    return res
  }

  public async selectExecutable(): Promise<string | null> {
    if (!this.isElectronAvailable() || !window.electronAPI?.antigravity?.selectExecutable) {
      return null
    }
    return await window.electronAPI.antigravity.selectExecutable()
  }

  public async launchCliLogin(command?: string): Promise<boolean> {
    if (!this.isElectronAvailable()) return false
    return await window.electronAPI!.antigravity.launchCliLogin(command || this.profile.command)
  }

  public async connect(cwd?: string): Promise<AcpStatusInfo> {
    if (!this.isElectronAvailable()) {
      this.status = {
        ...this.status,
        state: 'error',
        lastError: 'ACP stdio connections require the Electron desktop app.',
      }
      this.notifyStatus()
      return this.getStatus()
    }

    this.attachIpcEvents()
    const remote = await window.electronAPI!.antigravity.connect({
      command: this.profile.command,
      args: this.profile.args,
      cwd,
      mcpServers: this.collectAcpMcpServers(),
      approvalMode: this.approvalMode,
    })
    this.status = { ...remote, approvalMode: remote.approvalMode ?? this.approvalMode }
    this.notifyStatus()
    return this.getStatus()
  }

  public async disconnect(): Promise<void> {
    if (this.isElectronAvailable()) {
      await window.electronAPI!.antigravity.disconnect()
    }
    this.status = {
      ...this.status,
      state: 'disconnected',
      pid: undefined,
      sessionId: null,
    }
    this.notifyStatus()
  }

  public async authenticate(methodId: string): Promise<AcpStatusInfo> {
    if (!this.isElectronAvailable()) {
      throw new Error('ACP authentication requires the Electron desktop app.')
    }
    const remote = await window.electronAPI!.antigravity.authenticate(methodId)
    this.status = remote
    this.notifyStatus()
    return remote
  }

  public async newSession(cwd?: string): Promise<string> {
    if (!this.isElectronAvailable()) {
      throw new Error('ACP sessions require the Electron desktop app.')
    }
    return await window.electronAPI!.antigravity.newSession(cwd, this.collectAcpMcpServers())
  }

  public async loadSession(
    sessionId: string,
    cwd?: string
  ): Promise<{ loaded: boolean; sessionId: string }> {
    if (!this.isElectronAvailable()) {
      throw new Error('ACP sessions require the Electron desktop app.')
    }
    return await window.electronAPI!.antigravity.loadSession(sessionId, cwd, this.collectAcpMcpServers())
  }

  public async sendPrompt(text: string): Promise<{ stopReason?: string }> {
    if (!this.isElectronAvailable()) {
      throw new Error('ACP prompt streaming requires the Electron desktop app.')
    }
    return await window.electronAPI!.antigravity.sendPrompt(text)
  }

  public async cancelPrompt(): Promise<void> {
    if (this.isElectronAvailable()) {
      await window.electronAPI!.antigravity.cancelPrompt()
    }
  }

  public async setMode(modeId: string): Promise<void> {
    if (this.isElectronAvailable()) {
      await window.electronAPI!.antigravity.setMode(modeId)
      this.status = { ...this.status, currentModeId: modeId }
      this.notifyStatus()
    }
  }

  public async setModel(modelId: string): Promise<void> {
    if (this.isElectronAvailable()) {
      await window.electronAPI!.antigravity.setModel(modelId)
      this.status = { ...this.status, currentModelId: modelId }
      this.notifyStatus()
    }
  }

  public getApprovalMode(): AcpApprovalMode {
    return this.approvalMode
  }

  public async setApprovalMode(mode: AcpApprovalMode): Promise<AcpApprovalMode> {
    this.approvalMode = mode
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY_APPROVAL_MODE, mode)
      }
    } catch {
      // ignore storage quota errors
    }
    this.status = { ...this.status, approvalMode: mode }
    this.notifyStatus()
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.setApprovalMode) {
      await window.electronAPI.antigravity.setApprovalMode(mode)
    }
    return mode
  }

  public async respondPermission(requestId: string | number, optionId: string | null): Promise<boolean> {
    if (!this.isElectronAvailable()) return false
    return await window.electronAPI!.antigravity.respondPermission(requestId, optionId)
  }

  public async getLogs(): Promise<string[]> {
    if (!this.isElectronAvailable()) return []
    return await window.electronAPI!.antigravity.getLogs()
  }

  public async openExternalUrl(url: string): Promise<void> {
    if (this.isElectronAvailable()) {
      await window.electronAPI!.antigravity.openExternalUrl(url)
    } else if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  public getCarryOverContextEnabled(): boolean {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY_CARRY_OVER)
        return raw === null ? true : raw === 'true'
      }
    } catch {
      // ignore
    }
    return true
  }

  public setCarryOverContextEnabled(enabled: boolean): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY_CARRY_OVER, String(enabled))
      }
    } catch {
      // ignore
    }
  }

  private readBrowserHistory(workspaceRoot?: string): {
    workspaceHash: string
    workspacePath: string
    activeThreadId?: string
    threads: AcpWorkspaceThread[]
  } {
    const hash = browserWorkspaceKey(workspaceRoot)
    const fallback = {
      workspaceHash: hash,
      workspacePath: (workspaceRoot || '').trim(),
      activeThreadId: undefined as string | undefined,
      threads: [] as AcpWorkspaceThread[],
    }
    try {
      if (typeof localStorage === 'undefined') return fallback
      const raw = localStorage.getItem(`${STORAGE_KEY_BROWSER_HISTORY_PREFIX}${hash}`)
      if (!raw) return fallback
      const parsed = JSON.parse(raw)
      if (parsed && Array.isArray(parsed.threads)) {
        return {
          workspaceHash: hash,
          workspacePath: parsed.workspacePath || fallback.workspacePath,
          activeThreadId: parsed.activeThreadId,
          threads: parsed.threads,
        }
      }
    } catch {
      // ignore corrupt storage
    }
    return fallback
  }

  private writeBrowserHistory(
    workspaceRoot: string | undefined,
    data: { workspaceHash: string; workspacePath: string; activeThreadId?: string; threads: AcpWorkspaceThread[] }
  ): void {
    try {
      if (typeof localStorage === 'undefined') return
      const hash = browserWorkspaceKey(workspaceRoot)
      localStorage.setItem(`${STORAGE_KEY_BROWSER_HISTORY_PREFIX}${hash}`, JSON.stringify(data))
    } catch {
      // ignore storage quota
    }
  }

  public async listHistory(workspaceRoot?: string): Promise<{
    workspaceHash: string
    workspacePath: string
    activeThreadId?: string
    threads: AcpWorkspaceThreadSummary[]
  }> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historyList) {
      return await window.electronAPI.antigravity.historyList(workspaceRoot)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    return {
      workspaceHash: store.workspaceHash,
      workspacePath: store.workspacePath,
      activeThreadId: store.activeThreadId,
      threads: [...store.threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    }
  }

  public async getHistoryThread(workspaceRoot: string | undefined, threadId: string): Promise<AcpWorkspaceThread | null> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historyGetThread) {
      return await window.electronAPI.antigravity.historyGetThread(workspaceRoot, threadId)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    return store.threads.find((t) => t.id === threadId) || null
  }

  public async saveHistoryThread(
    workspaceRoot: string | undefined,
    thread: AcpWorkspaceThread
  ): Promise<AcpWorkspaceThreadSummary[]> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historySaveThread) {
      return await window.electronAPI.antigravity.historySaveThread(workspaceRoot, thread)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    const threads = store.threads.map((t) =>
      !thread.archived && t.id !== thread.id ? { ...t, archived: true } : t
    )
    const idx = threads.findIndex((t) => t.id === thread.id)
    if (idx >= 0) {
      threads[idx] = thread
    } else {
      threads.unshift(thread)
    }
    const sorted = [...threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    this.writeBrowserHistory(workspaceRoot, {
      ...store,
      activeThreadId: !thread.archived ? thread.id : store.activeThreadId,
      threads: sorted,
    })
    return sorted
  }

  public async archiveActiveAndNewHistory(
    workspaceRoot: string | undefined,
    activeThreadId?: string
  ): Promise<{ activeThreadId: string; threads: AcpWorkspaceThreadSummary[] }> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historyArchiveAndNew) {
      return await window.electronAPI.antigravity.historyArchiveAndNew(workspaceRoot, activeThreadId)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    const nextThreads = store.threads
      .filter((t) => !((!t.archived || t.id === activeThreadId) && (t.messages?.length || t.messageCount || 0) === 0))
      .map((t) => (!t.archived || t.id === activeThreadId ? { ...t, archived: true } : t))
    const nextActiveId = `acp-thread-${Date.now()}`
    this.writeBrowserHistory(workspaceRoot, { ...store, activeThreadId: nextActiveId, threads: nextThreads })
    return { activeThreadId: nextActiveId, threads: nextThreads }
  }

  public async deleteHistoryThread(
    workspaceRoot: string | undefined,
    threadId: string
  ): Promise<AcpWorkspaceThreadSummary[]> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historyDeleteThread) {
      return await window.electronAPI.antigravity.historyDeleteThread(workspaceRoot, threadId)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    const nextThreads = store.threads.filter((t) => t.id !== threadId)
    const activeThreadId =
      store.activeThreadId === threadId ? nextThreads.find((t) => !t.archived)?.id : store.activeThreadId
    this.writeBrowserHistory(workspaceRoot, { ...store, activeThreadId, threads: nextThreads })
    return nextThreads
  }

  public async clearArchivedHistory(
    workspaceRoot: string | undefined
  ): Promise<{ removedCount: number; threads: AcpWorkspaceThreadSummary[] }> {
    if (this.isElectronAvailable() && window.electronAPI?.antigravity?.historyClearArchived) {
      return await window.electronAPI.antigravity.historyClearArchived(workspaceRoot)
    }
    const store = this.readBrowserHistory(workspaceRoot)
    const kept = store.threads.filter((t) => !t.archived)
    const removedCount = store.threads.length - kept.length
    this.writeBrowserHistory(workspaceRoot, { ...store, threads: kept })
    return { removedCount, threads: kept }
  }
}

export const antigravityAcpService = new AntigravityAcpService()

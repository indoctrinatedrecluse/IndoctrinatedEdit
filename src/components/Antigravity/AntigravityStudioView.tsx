import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  ArrowUp,
  Square,
  Plus,
  Copy,
  Check,
  Code2,
  Sliders,
  RefreshCw,
  Power,
  Sparkles,
  ChevronDown,
  ChevronRight,
  FileCode,
  Paperclip,
  X,
  AlertTriangle,
  Terminal,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  Loader2,
  CheckCircle2,
  XCircle,
  ListTodo,
  Wrench,
  ArrowDownToLine,
  Replace,
  KeyRound,
  Download,
  History,
  RotateCcw,
  FileText,
  FolderSearch,
  Bot,
  Zap,
  Shield,
  Eye,
  FileEdit,
  Activity,
  Archive,
  Trash2,
  MessageSquare,
} from 'lucide-react'
import { AntigravityIcon } from '../Brand/AntigravityIcon'
import {
  antigravityAcpService,
  buildWorkspaceHistoryContextPreamble,
  DEFAULT_ACP_PROFILES,
} from '../../services/antigravityAcpService'
import { AiService } from '../../services/aiService'
import { AiTokenizer } from '../../services/aiTokenizer'
import { AiCheckpointService, AiCheckpoint } from '../../services/aiCheckpointService'
import { DiagnosticsService } from '../../services/diagnosticsService'
import {
  AcpAgentPresetId,
  AcpAgentProfile,
  AcpApprovalMode,
  AcpPermissionRequest,
  AcpPlanEntry,
  AcpSlashCommand,
  AcpStatusInfo,
  AcpStoredMessage,
  AcpStreamEvent,
  AcpToolCallUpdate,
  AcpWorkspaceThread,
  AcpWorkspaceThreadSummary,
} from '@sdk/types'
import { SelectionInfo } from '../Editor/EditorHost'
import { renderMarkdownBlock, splitMarkdownSegments } from '../../utils/markdownRenderer'
import './AntigravityStudioView.css'

export interface AntigravityStudioViewProps {
  workspaceRoot?: string
  activeFileName?: string
  activeFileContent?: string
  currentSelection?: SelectionInfo | null
  onInsertAtCursor?: (code: string) => void
  onReplaceSelection?: (code: string) => void
  onOpenFile?: (filePath: string, line?: number, column?: number) => void
  onApplyFileEdit?: (filePath: string, newContent: string) => Promise<boolean>
  onFallbackToAiChat?: () => void
  onOpenAiKeyVault?: () => void
  onClose?: () => void
}

interface RecordedFileActivity {
  path: string
  kind: 'read' | 'write'
  isNewFile?: boolean
  addedLines?: number
  removedLines?: number
  count: number
  checkpointId?: string
  timestamp: number
}

interface RecordedCommandActivity {
  id: string
  command: string
  exitCode?: number | null
  autoApproved?: boolean
}

interface TurnActivityCatalog {
  filesRead: RecordedFileActivity[]
  filesWritten: RecordedFileActivity[]
  commandsRun: RecordedCommandActivity[]
  autoApprovedCount: number
  startedAt: number
  completedAt?: number
}

interface StudioMessage extends AcpStoredMessage {
  isStreaming?: boolean
}

function getWorkspaceCacheKey(workspaceRoot?: string): string {
  const clean = (workspaceRoot || '').trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  return clean || '__global__'
}

const persistedAcpUiStateByWorkspace = new Map<
  string,
  {
    threadId: string
    threadCreatedAt: number
    messages: StudioMessage[]
    planEntries: AcpPlanEntry[]
  }
>()

const persistedAcpSessionState: {
  slashCommands: AcpSlashCommand[]
  pendingPermissions: AcpPermissionRequest[]
} = {
  slashCommands: [],
  pendingPermissions: [],
}

const QUICK_STARTER_PROMPTS = [
  'Analyze the workspace architecture and key modules',
  'Find and fix any bugs or type issues in the current file',
  'Write unit tests for the current component or service',
  'Summarize recent changes and suggest improvements',
]

const getBaseName = (p?: string): string => {
  if (!p) return ''
  return p.split(/[/\\]/).pop() || p
}

function createEmptyActivity(): TurnActivityCatalog {
  return {
    filesRead: [],
    filesWritten: [],
    commandsRun: [],
    autoApprovedCount: 0,
    startedAt: Date.now(),
  }
}

function computeLineDelta(beforeText: string, afterText: string): { added: number; removed: number } {
  const beforeLines = beforeText ? beforeText.split(/\r?\n/) : []
  const afterLines = afterText ? afterText.split(/\r?\n/) : []
  const beforeFreq = new Map<string, number>()
  for (const l of beforeLines) {
    beforeFreq.set(l, (beforeFreq.get(l) || 0) + 1)
  }
  let kept = 0
  for (const l of afterLines) {
    const cnt = beforeFreq.get(l) || 0
    if (cnt > 0) {
      beforeFreq.set(l, cnt - 1)
      kept++
    }
  }
  return {
    added: Math.max(0, afterLines.length - kept),
    removed: Math.max(0, beforeLines.length - kept),
  }
}

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').toLowerCase()
}

function upsertFileActivity(
  list: RecordedFileActivity[],
  entry: Omit<RecordedFileActivity, 'count' | 'timestamp'>
): RecordedFileActivity[] {
  const key = normalizePathKey(entry.path)
  const idx = list.findIndex((item) => normalizePathKey(item.path) === key)
  if (idx >= 0) {
    const prev = list[idx]
    return list.map((item, i) =>
      i === idx
        ? {
            ...prev,
            ...entry,
            isNewFile: prev.isNewFile || entry.isNewFile,
            addedLines: (prev.addedLines || 0) + (entry.addedLines || 0),
            removedLines: (prev.removedLines || 0) + (entry.removedLines || 0),
            checkpointId: entry.checkpointId || prev.checkpointId,
            count: prev.count + 1,
            timestamp: Date.now(),
          }
        : item
    )
  }
  return [...list, { ...entry, count: 1, timestamp: Date.now() }]
}

function catalogToolCallIntoActivity(
  activity: TurnActivityCatalog,
  tc: Partial<AcpToolCallUpdate>
): TurnActivityCatalog {
  const kind = (tc.kind || '').toLowerCase()
  const locations = Array.isArray(tc.locations) ? tc.locations : []
  let filesRead = activity.filesRead
  let filesWritten = activity.filesWritten
  let commandsRun = activity.commandsRun

  if (kind === 'read' || kind === 'search' || kind === 'view') {
    for (const loc of locations) {
      if (loc.path) {
        filesRead = upsertFileActivity(filesRead, { path: loc.path, kind: 'read' })
      }
    }
  } else if (kind === 'edit' || kind === 'write' || kind === 'create') {
    for (const loc of locations) {
      if (loc.path) {
        filesWritten = upsertFileActivity(filesWritten, { path: loc.path, kind: 'write' })
      }
    }
  } else if (kind === 'execute' || kind === 'command' || kind === 'terminal' || kind === 'shell') {
    const cmdId = String(tc.toolCallId || `cmd-${Date.now()}`)
    const rawCmd =
      (tc.rawInput && (tc.rawInput.command || tc.rawInput.cmd)) ||
      tc.title ||
      'Command'
    if (!commandsRun.some((c) => c.id === cmdId)) {
      commandsRun = [...commandsRun, { id: cmdId, command: String(rawCmd) }]
    }
  }

  // Extract file edits from diff content blocks even if toolCall.kind wasn't set
  if (Array.isArray(tc.content)) {
    for (const blk of tc.content) {
      if (blk.type === 'diff' && blk.path) {
        const delta = computeLineDelta(blk.oldText || '', blk.newText || '')
        filesWritten = upsertFileActivity(filesWritten, {
          path: blk.path,
          kind: 'write',
          isNewFile: blk.oldText === null || blk.oldText === '',
          addedLines: delta.added,
          removedLines: delta.removed,
        })
      }
    }
  }

  return {
    ...activity,
    filesRead,
    filesWritten,
    commandsRun,
  }
}

export const AntigravityStudioView: React.FC<AntigravityStudioViewProps> = ({
  workspaceRoot,
  activeFileName,
  activeFileContent,
  currentSelection,
  onInsertAtCursor,
  onReplaceSelection,
  onOpenFile,
  onApplyFileEdit,
  onFallbackToAiChat,
  onOpenAiKeyVault,
  onClose,
}) => {
  const [status, setStatus] = useState<AcpStatusInfo>(() => antigravityAcpService.getStatus())
  const [profile, setProfile] = useState<AcpAgentProfile>(() => antigravityAcpService.getProfile())
  const [customCmd, setCustomCmd] = useState<string>(() => antigravityAcpService.getProfile().command)
  const [customArgs, setCustomArgs] = useState<string>(() => antigravityAcpService.getProfile().args.join(' '))

  // Auto-install & Workspace Context State
  const [isInstalling, setIsInstalling] = useState(false)
  const [installLogs, setInstallLogs] = useState<string[]>([])
  const [workspaceRules, setWorkspaceRules] = useState<{ fileName: string; content: string } | null>(null)
  const rulesInjectedRef = useRef(false)

  // Chat & Agent State (isolated per workspace & backed by ~/.indoctrinated/workspaces/)
  const initialCache = persistedAcpUiStateByWorkspace.get(getWorkspaceCacheKey(workspaceRoot))
  const [activeThreadId, setActiveThreadId] = useState<string>(
    () => initialCache?.threadId || `acp-thread-${Date.now()}`
  )
  const activeThreadIdRef = useRef(activeThreadId)
  activeThreadIdRef.current = activeThreadId
  const threadCreatedAtRef = useRef<number>(initialCache?.threadCreatedAt || Date.now())
  const threadArchivedRef = useRef<boolean>(false)

  const [messages, setMessages] = useState<StudioMessage[]>(() => initialCache?.messages || [])
  const [inputPrompt, setInputPrompt] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [attachMode, setAttachMode] = useState<'none' | 'file' | 'selection'>('none')
  const [planEntries, setPlanEntries] = useState<AcpPlanEntry[]>(() => initialCache?.planEntries || [])
  const [planExpanded, setPlanExpanded] = useState(true)
  const [slashCommands, setSlashCommands] = useState<AcpSlashCommand[]>(
    () => persistedAcpSessionState.slashCommands
  )
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0)
  const [pendingPermissions, setPendingPermissions] = useState<AcpPermissionRequest[]>(
    () => persistedAcpSessionState.pendingPermissions
  )
  const [expandedDiffKeys, setExpandedDiffKeys] = useState<Record<string, boolean>>({})
  const [attachProblems, setAttachProblems] = useState(false)
  const [historyThreads, setHistoryThreads] = useState<AcpWorkspaceThreadSummary[]>([])
  const [historyQuery, setHistoryQuery] = useState('')
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false)
  const [carryOverContext, setCarryOverContext] = useState<boolean>(() =>
    antigravityAcpService.getCarryOverContextEnabled()
  )
  const contextInjectedRef = useRef(false)
  const workspaceRootRef = useRef(workspaceRoot)
  workspaceRootRef.current = workspaceRoot
  const messagesRef = useRef<StudioMessage[]>(messages)
  messagesRef.current = messages
  const planEntriesRef = useRef<AcpPlanEntry[]>(planEntries)
  planEntriesRef.current = planEntries
  const statusRef = useRef<AcpStatusInfo>(status)
  statusRef.current = status

  useEffect(() => {
    persistedAcpUiStateByWorkspace.set(getWorkspaceCacheKey(workspaceRoot), {
      threadId: activeThreadId,
      threadCreatedAt: threadCreatedAtRef.current,
      messages,
      planEntries,
    })
  }, [workspaceRoot, activeThreadId, messages, planEntries])
  useEffect(() => {
    persistedAcpSessionState.slashCommands = slashCommands
  }, [slashCommands])
  useEffect(() => {
    persistedAcpSessionState.pendingPermissions = pendingPermissions
  }, [pendingPermissions])

  // Checkpoints / Rollback State
  const [checkpoints, setCheckpoints] = useState<AiCheckpoint[]>([])
  const [showCheckpointsDrawer, setShowCheckpointsDrawer] = useState(false)

  // UI Drawers & Expandables
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false)
  const [showLogsDrawer, setShowLogsDrawer] = useState(false)
  const [showManualInstall, setShowManualInstall] = useState(false)
  const [logs, setLogs] = useState<string[]>([])
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({})
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [expandedToolDetails, setExpandedToolDetails] = useState<Record<string, boolean>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [approvalMode, setApprovalMode] = useState<AcpApprovalMode>(() =>
    antigravityAcpService.getApprovalMode()
  )
  const approvalModeRef = useRef<AcpApprovalMode>(approvalMode)
  approvalModeRef.current = approvalMode
  const [expandedSummaries, setExpandedSummaries] = useState<Record<string, boolean>>({})

  const activeAssistantIdRef = useRef<string | null>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const onApplyFileEditRef = useRef(onApplyFileEdit)
  onApplyFileEditRef.current = onApplyFileEdit

  const isElectronApp = antigravityAcpService.isElectronAvailable()
  const isConnected = status.state === 'ready' && Boolean(status.sessionId)
  const isBusyConnecting = status.state === 'connecting' || status.state === 'detecting'

  const buildThreadSnapshot = useCallback(
    (
      targetWorkspace: string | undefined,
      threadId: string,
      msgs: StudioMessage[],
      plans: AcpPlanEntry[],
      archived = false
    ): AcpWorkspaceThread => {
      const storedMsgs: AcpStoredMessage[] = msgs.map(({ isStreaming: _streaming, ...rest }) => rest)
      const firstUser = storedMsgs.find((m) => m.role === 'user' && m.content?.trim())
      const title = firstUser
        ? firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 68)
        : 'New Conversation'
      return {
        id: threadId,
        workspacePath: (targetWorkspace || '').trim(),
        title,
        createdAt: threadCreatedAtRef.current,
        updatedAt: Date.now(),
        archived,
        messageCount: storedMsgs.length,
        filesWrittenCount: storedMsgs.reduce((n, m) => n + (m.activity?.filesWritten?.length || 0), 0),
        filesReadCount: storedMsgs.reduce((n, m) => n + (m.activity?.filesRead?.length || 0), 0),
        commandsCount: storedMsgs.reduce((n, m) => n + (m.activity?.commandsRun?.length || 0), 0),
        preview: (storedMsgs[storedMsgs.length - 1]?.content || '').trim().replace(/\s+/g, ' ').slice(0, 140),
        acpSessionId: statusRef.current.sessionId ?? null,
        messages: storedMsgs,
        planEntries: plans,
        approvalMode: approvalModeRef.current,
        currentModeId: statusRef.current.currentModeId,
        currentModelId: statusRef.current.currentModelId,
      }
    },
    []
  )

  const persistCurrentThread = useCallback(
    async (targetWorkspace?: string, archived = threadArchivedRef.current) => {
      const ws = targetWorkspace !== undefined ? targetWorkspace : workspaceRootRef.current
      const msgs = messagesRef.current
      if (msgs.length === 0) return
      const snapshot = buildThreadSnapshot(
        ws,
        activeThreadIdRef.current,
        msgs,
        planEntriesRef.current,
        archived
      )
      const nextList = await antigravityAcpService.saveHistoryThread(ws, snapshot)
      setHistoryThreads(nextList)
    },
    [buildThreadSnapshot]
  )

  // Hydrate workspace-isolated conversation history whenever opening or switching workspaces
  useEffect(() => {
    let mounted = true
    const wsKey = getWorkspaceCacheKey(workspaceRoot)
    const cached = persistedAcpUiStateByWorkspace.get(wsKey)
    activeAssistantIdRef.current = null
    rulesInjectedRef.current = false
    contextInjectedRef.current = false
    setPendingPermissions([])
    setIsStreaming(false)

    if (cached) {
      setActiveThreadId(cached.threadId)
      threadCreatedAtRef.current = cached.threadCreatedAt
      setMessages(cached.messages)
      setPlanEntries(cached.planEntries)
    } else {
      const freshId = `acp-thread-${Date.now()}`
      setActiveThreadId(freshId)
      threadCreatedAtRef.current = Date.now()
      threadArchivedRef.current = false
      setMessages([])
      setPlanEntries([])
    }

    antigravityAcpService
      .listHistory(workspaceRoot)
      .then(async (res) => {
        if (!mounted) return
        setHistoryThreads(res.threads)

        // Only auto-open latest saved chat when freshly opening/switching into this workspace
        if (cached) return

        // Automatically open the latest chat from this workspace's history
        const targetSummary =
          res.threads.find((t) => !t.archived && t.messageCount > 0) ||
          res.threads.find((t) => t.messageCount > 0)

        if (!targetSummary) return
        const full = await antigravityAcpService.getHistoryThread(workspaceRoot, targetSummary.id)
        if (!mounted || !full || !Array.isArray(full.messages) || full.messages.length === 0) return

        setActiveThreadId(full.id)
        activeThreadIdRef.current = full.id
        threadCreatedAtRef.current = full.createdAt || Date.now()
        threadArchivedRef.current = Boolean(full.archived)
        setMessages(full.messages.map((m) => ({ ...m, isStreaming: false })))
        setPlanEntries(Array.isArray(full.planEntries) ? full.planEntries : [])
      })
      .catch(() => {})

    return () => {
      mounted = false
    }
  }, [workspaceRoot])

  // Auto-save workspace conversation history on message / plan updates (debounced)
  useEffect(() => {
    if (messages.length === 0) return
    const timer = setTimeout(() => {
      void persistCurrentThread(workspaceRoot, threadArchivedRef.current)
    }, isStreaming ? 1200 : 250)
    return () => clearTimeout(timer)
  }, [messages, planEntries, isStreaming, workspaceRoot, persistCurrentThread])

  // Discover workspace rules (.indoctrinatedrules, AGENTS.md, etc.)
  useEffect(() => {
    if (!workspaceRoot) {
      setWorkspaceRules(null)
      return
    }
    let mounted = true
    AiService.loadWorkspaceRules(workspaceRoot).then((rules) => {
      if (mounted) setWorkspaceRules(rules)
    })
    return () => {
      mounted = false
    }
  }, [workspaceRoot])

  // Subscribe to shadow checkpoints for 1-click rollback
  useEffect(() => {
    return AiCheckpointService.subscribe((cps) => setCheckpoints(cps))
  }, [])

  // Sync status, detect CLI, and auto-connect out-of-the-box if `agy` is available
  useEffect(() => {
    let mounted = true
    const unsubStatus = antigravityAcpService.onStatusChanged((next) => {
      if (!mounted) return
      setStatus(next)
      if (next.commands) setSlashCommands(next.commands)
      if (next.approvalMode) setApprovalMode(next.approvalMode)
    })

    const unsubEvent = antigravityAcpService.onEvent((event: AcpStreamEvent) => {
      if (!mounted) return

      if (event.type === 'log') {
        setLogs((prev) => [...prev.slice(-249), event.line])
        return
      }

      if (event.type === 'install_log') {
        setInstallLogs((prev) => [...prev.slice(-80), event.line])
        return
      }

      if (event.type === 'permission_request') {
        setPendingPermissions((prev) => [...prev, event.request])
        return
      }

      if (event.type === 'permission_auto_approved') {
        setPendingPermissions((prev) => prev.filter((p) => p.requestId !== event.request.requestId))
        const targetId = activeAssistantIdRef.current
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetId) return m
              const act = m.activity || createEmptyActivity()
              return {
                ...m,
                activity: {
                  ...act,
                  autoApprovedCount: act.autoApprovedCount + 1,
                },
              }
            })
          )
        }
        return
      }

      if (event.type === 'plan') {
        setPlanEntries(event.entries)
        return
      }

      if (event.type === 'commands_updated') {
        setSlashCommands(event.commands)
        return
      }

      if (event.type === 'file_read') {
        const targetId = activeAssistantIdRef.current
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetId) return m
              const act = m.activity || createEmptyActivity()
              return {
                ...m,
                activity: {
                  ...act,
                  filesRead: upsertFileActivity(act.filesRead, {
                    path: event.path,
                    kind: 'read',
                  }),
                },
              }
            })
          )
        }
        return
      }

      if (event.type === 'terminal_executed') {
        const targetId = activeAssistantIdRef.current
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetId) return m
              const act = m.activity || createEmptyActivity()
              const idx = act.commandsRun.findIndex((c) => c.id === event.terminalId)
              const nextCmd: RecordedCommandActivity = {
                id: event.terminalId,
                command: event.command,
                exitCode: event.exitCode,
                autoApproved: approvalModeRef.current === 'turbo',
              }
              const nextCommands =
                idx >= 0
                  ? act.commandsRun.map((c, i) => (i === idx ? { ...c, ...nextCmd } : c))
                  : [...act.commandsRun, nextCmd]
              return {
                ...m,
                activity: {
                  ...act,
                  commandsRun: nextCommands,
                },
              }
            })
          )
        }
        return
      }

      if (event.type === 'file_written') {
        const targetId = activeAssistantIdRef.current
        const delta = computeLineDelta(event.beforeContent, event.afterContent)
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetId) return m
              const act = m.activity || createEmptyActivity()
              return {
                ...m,
                activity: {
                  ...act,
                  filesWritten: upsertFileActivity(act.filesWritten, {
                    path: event.path,
                    kind: 'write',
                    isNewFile: event.isNewFile,
                    addedLines: delta.added,
                    removedLines: delta.removed,
                  }),
                },
              }
            })
          )
        }

        // Record a shadow checkpoint for 1-click rollback & link its ID into activity telemetry
        void AiCheckpointService.recordSnapshot({
          toolCallId: `acp-write-${Date.now()}`,
          filePath: event.path,
          newContent: event.afterContent,
          description: `ACP ${event.isNewFile ? 'Created' : 'Edited'} ${getBaseName(event.path)}`,
          currentContentResolver: async () => (event.isNewFile ? null : event.beforeContent),
        }).then((cp) => {
          if (!mounted || !targetId || !cp?.id) return
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetId || !m.activity) return m
              const key = normalizePathKey(event.path)
              return {
                ...m,
                activity: {
                  ...m.activity,
                  filesWritten: m.activity.filesWritten.map((fw) =>
                    normalizePathKey(fw.path) === key ? { ...fw, checkpointId: cp.id } : fw
                  ),
                },
              }
            })
          )
        })

        if (onApplyFileEditRef.current) {
          void onApplyFileEditRef.current(event.path, event.afterContent)
        }
        return
      }

      if (event.type === 'error') {
        setActionError(event.message)
        return
      }

      if (event.type === 'prompt_done') {
        const targetId = activeAssistantIdRef.current
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === targetId
                ? {
                    ...m,
                    isStreaming: false,
                    stopReason: event.stopReason,
                    activity: m.activity
                      ? { ...m.activity, completedAt: m.activity.completedAt || Date.now() }
                      : { ...createEmptyActivity(), completedAt: Date.now() },
                  }
                : m
            )
          )
        }
        activeAssistantIdRef.current = null
        setIsStreaming(false)
        return
      }

      const targetId = activeAssistantIdRef.current
      if (!targetId) return

      if (event.type === 'message_chunk') {
        setMessages((prev) =>
          prev.map((m) => (m.id === targetId ? { ...m, content: m.content + event.text } : m))
        )
      } else if (event.type === 'thought_chunk') {
        setMessages((prev) =>
          prev.map((m) => (m.id === targetId ? { ...m, thought: (m.thought || '') + event.text } : m))
        )
      } else if (event.type === 'tool_call') {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== targetId) return m
            const existing = m.toolCalls || []
            const idx = existing.findIndex((t) => t.toolCallId === event.toolCall.toolCallId)
            const merged =
              idx >= 0
                ? { ...existing[idx], ...event.toolCall }
                : event.toolCall
            const nextCalls =
              idx >= 0
                ? existing.map((t, i) => (i === idx ? merged : t))
                : [...existing, merged]
            const nextActivity = catalogToolCallIntoActivity(m.activity || createEmptyActivity(), merged)
            return { ...m, toolCalls: nextCalls, activity: nextActivity }
          })
        )
      } else if (event.type === 'tool_call_update') {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== targetId) return m
            const existing = m.toolCalls || []
            const idx = existing.findIndex((t) => t.toolCallId === event.toolCall.toolCallId)
            const merged: AcpToolCallUpdate =
              idx >= 0
                ? { ...existing[idx], ...event.toolCall }
                : {
                    title: event.toolCall.title || 'Agent Action',
                    status: event.toolCall.status || 'in_progress',
                    ...event.toolCall,
                  }
            const nextCalls =
              idx >= 0
                ? existing.map((t, i) => (i === idx ? merged : t))
                : [...existing, merged]
            const nextActivity = catalogToolCallIntoActivity(m.activity || createEmptyActivity(), merged)
            return { ...m, toolCalls: nextCalls, activity: nextActivity }
          })
        )
      }
    })

    antigravityAcpService.syncStatus().then(async (current) => {
      if (!mounted) return
      const existingLogs = await antigravityAcpService.getLogs()
      if (mounted) setLogs(existingLogs)

      if (current.state === 'disconnected') {
        const det = await antigravityAcpService.detectCli()
        // Auto-connect out-of-the-box if the official binary is already installed
        if (mounted && det.installed && antigravityAcpService.isElectronAvailable()) {
          await antigravityAcpService.connect(workspaceRoot)
        }
      }
    })

    return () => {
      mounted = false
      unsubStatus()
      unsubEvent()
    }
  }, [workspaceRoot])

  // Auto-scroll messages container
  useEffect(() => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight
    }
  }, [messages, pendingPermissions, isStreaming])

  const handleInstallCli = useCallback(async () => {
    setActionError(null)
    setInstallLogs([])
    setIsInstalling(true)
    try {
      const res = await antigravityAcpService.installCli(profile.command)
      if (res.success && res.binary?.installed) {
        await antigravityAcpService.connect(workspaceRoot)
      } else {
        setShowManualInstall(true)
        if (res.error) setActionError(res.error)
      }
    } catch (err: any) {
      setShowManualInstall(true)
      setActionError(err?.message || 'Automatic installation failed. Try the manual terminal command below.')
    } finally {
      setIsInstalling(false)
    }
  }, [profile.command, workspaceRoot])

  const handleBrowseExecutable = useCallback(async () => {
    setActionError(null)
    try {
      const selected = await antigravityAcpService.selectExecutable()
      if (!selected) return
      const updated: AcpAgentProfile = {
        ...profile,
        id: profile.id === 'gemini-cli' ? 'gemini-cli' : 'custom',
        command: selected,
        args: customArgs.trim().split(/\s+/).filter(Boolean),
      }
      setProfile(updated)
      setCustomCmd(selected)
      antigravityAcpService.saveProfile(updated)
      const det = await antigravityAcpService.detectCli(selected)
      if (det.installed) {
        await antigravityAcpService.connect(workspaceRoot)
      } else if (det.error) {
        setActionError(det.error)
      }
    } catch (err: any) {
      setActionError(err?.message || 'Failed to browse or detect ACP executable.')
    }
  }, [customArgs, profile, workspaceRoot])

  const handleConnect = useCallback(async () => {
    setActionError(null)
    try {
      const next = await antigravityAcpService.connect(workspaceRoot)
      if (next.state === 'error' && next.lastError) {
        setActionError(next.lastError)
      }
    } catch (err: any) {
      setActionError(err?.message || 'Failed to connect to ACP backend.')
    }
  }, [workspaceRoot])

  const handleDisconnect = useCallback(async () => {
    setActionError(null)
    setPendingPermissions([])
    setIsStreaming(false)
    activeAssistantIdRef.current = null
    rulesInjectedRef.current = false
    try {
      await antigravityAcpService.disconnect()
    } catch (err: any) {
      setActionError(err?.message || 'Disconnect encountered an error.')
    }
  }, [])

  const handleAuthenticate = useCallback(async (methodId: string) => {
    setActionError(null)
    try {
      await antigravityAcpService.authenticate(methodId)
    } catch (err: any) {
      setActionError(err?.message || 'Authentication failed. Click "Sign In in Terminal" to complete Google login.')
    }
  }, [])

  const handleNewSession = useCallback(async () => {
    setActionError(null)
    if (messagesRef.current.length > 0) {
      await persistCurrentThread(workspaceRoot, true)
    }
    const archiveRes = await antigravityAcpService.archiveActiveAndNewHistory(
      workspaceRoot,
      activeThreadIdRef.current
    )
    setHistoryThreads(archiveRes.threads)
    setActiveThreadId(archiveRes.activeThreadId)
    activeThreadIdRef.current = archiveRes.activeThreadId
    threadCreatedAtRef.current = Date.now()
    threadArchivedRef.current = false

    setPlanEntries([])
    setPendingPermissions([])
    setMessages([])
    setShowHistoryDrawer(false)
    activeAssistantIdRef.current = null
    rulesInjectedRef.current = false
    contextInjectedRef.current = false
    setIsStreaming(false)
    if (isConnected) {
      try {
        await antigravityAcpService.newSession(workspaceRoot)
      } catch (err: any) {
        setActionError(err?.message || 'Failed to start a new ACP session.')
      }
    }
  }, [isConnected, workspaceRoot, persistCurrentThread])

  const handleOpenHistoryThread = useCallback(
    async (summary: AcpWorkspaceThreadSummary) => {
      if (isStreaming) return
      setActionError(null)
      if (messagesRef.current.length > 0 && activeThreadIdRef.current !== summary.id) {
        await persistCurrentThread(workspaceRoot, true)
      }
      const loaded = await antigravityAcpService.getHistoryThread(workspaceRoot, summary.id)
      if (!loaded) {
        setActionError('Could not load saved workspace conversation.')
        return
      }
      const reactivated: AcpWorkspaceThread = {
        ...loaded,
        archived: false,
        updatedAt: loaded.updatedAt || Date.now(),
      }
      const nextList = await antigravityAcpService.saveHistoryThread(workspaceRoot, reactivated)
      setHistoryThreads(nextList)
      setActiveThreadId(reactivated.id)
      activeThreadIdRef.current = reactivated.id
      threadCreatedAtRef.current = reactivated.createdAt || Date.now()
      threadArchivedRef.current = false
      setMessages((reactivated.messages || []).map((m) => ({ ...m, isStreaming: false })))
      setPlanEntries(Array.isArray(reactivated.planEntries) ? reactivated.planEntries : [])
      setPendingPermissions([])
      contextInjectedRef.current = false
      setShowHistoryDrawer(false)

      if (isConnected && reactivated.acpSessionId && statusRef.current.supportsLoadSession) {
        try {
          await antigravityAcpService.loadSession(reactivated.acpSessionId, workspaceRoot)
        } catch {
          // Safe fallback: session preamble will carry context if server session expired
        }
      }
    },
    [isStreaming, workspaceRoot, persistCurrentThread, isConnected]
  )

  const handleDeleteHistoryThread = useCallback(
    async (threadId: string) => {
      const next = await antigravityAcpService.deleteHistoryThread(workspaceRoot, threadId)
      setHistoryThreads(next)
      if (activeThreadIdRef.current === threadId) {
        const freshId = `acp-thread-${Date.now()}`
        setActiveThreadId(freshId)
        activeThreadIdRef.current = freshId
        threadCreatedAtRef.current = Date.now()
        threadArchivedRef.current = false
        setMessages([])
        setPlanEntries([])
      }
    },
    [workspaceRoot]
  )

  const handleClearArchivedHistory = useCallback(async () => {
    const res = await antigravityAcpService.clearArchivedHistory(workspaceRoot)
    setHistoryThreads(res.threads)
  }, [workspaceRoot])

  const handleToggleCarryOverContext = useCallback(() => {
    setCarryOverContext((prev) => {
      const next = !prev
      antigravityAcpService.setCarryOverContextEnabled(next)
      return next
    })
  }, [])

  const handleExportConversation = useCallback(() => {
    if (messagesRef.current.length === 0) return
    const wsLabel = getBaseName(workspaceRoot) || 'workspace'
    const lines: string[] = [
      `# Antigravity ACP Conversation (${wsLabel})`,
      `Exported: ${new Date().toISOString()}`,
      '',
    ]
    for (const m of messagesRef.current) {
      lines.push(`## ${m.role === 'user' ? 'User' : 'Antigravity'} (${new Date(m.timestamp).toLocaleTimeString()})`)
      if (m.attachedContextLabel) {
        lines.push(`> Context: ${m.attachedContextLabel}`)
      }
      if (m.thought) {
        lines.push(`<details><summary>Agent Reasoning</summary>\n\n${m.thought}\n\n</details>`)
      }
      lines.push(m.content || '')
      if (m.activity) {
        const fw = m.activity.filesWritten || []
        const fr = m.activity.filesRead || []
        const cmd = m.activity.commandsRun || []
        if (fw.length + fr.length + cmd.length > 0) {
          lines.push('')
          lines.push('**Run Summary:**')
          fw.forEach((f) => lines.push(`- Written: \`${f.path}\` (+${f.addedLines || 0}/-${f.removedLines || 0})`))
          fr.forEach((f) => lines.push(`- Inspected: \`${f.path}\` (x${f.count})`))
          cmd.forEach((c) => lines.push(`- Command: \`${c.command}\`${typeof c.exitCode === 'number' ? ` (exit ${c.exitCode})` : ''}`))
        }
      }
      lines.push('')
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${wsLabel}-antigravity-${new Date().toISOString().slice(0, 10)}.md`
    a.click()
    URL.revokeObjectURL(url)
  }, [workspaceRoot])

  const handleChangeApprovalMode = useCallback(async (nextMode: AcpApprovalMode) => {
    setApprovalMode(nextMode)
    try {
      const applied = await antigravityAcpService.setApprovalMode(nextMode)
      setApprovalMode(applied)
    } catch (err: any) {
      setActionError(err?.message || 'Failed to switch ACP approval mode.')
    }
  }, [])

  const handleRollbackCheckpoint = async (checkpointId: string) => {
    try {
      await AiCheckpointService.rollbackCheckpoint(checkpointId, async (filePath, content) => {
        if (onApplyFileEdit) return await onApplyFileEdit(filePath, content)
        if (typeof window !== 'undefined' && window.electronAPI?.saveFile) {
          return await window.electronAPI.saveFile(filePath, content)
        }
        return false
      })
    } catch (err: any) {
      setActionError(err?.message || 'Rollback failed.')
    }
  }

  const handleSelectPreset = (presetId: AcpAgentPresetId) => {
    const found = DEFAULT_ACP_PROFILES.find((p) => p.id === presetId) || DEFAULT_ACP_PROFILES[0]
    setProfile(found)
    setCustomCmd(found.command)
    setCustomArgs(found.args.join(' '))
    antigravityAcpService.saveProfile(found)
    void antigravityAcpService.detectCli(found.command).catch(() => {})
  }

  const handleSaveCustomProfile = async () => {
    const updated: AcpAgentProfile = {
      ...profile,
      command: customCmd.trim() || 'agy',
      args: customArgs.trim().split(/\s+/).filter(Boolean),
    }
    setProfile(updated)
    antigravityAcpService.saveProfile(updated)
    try {
      await antigravityAcpService.detectCli(updated.command)
    } catch (err: any) {
      setActionError(err?.message || 'Failed to detect custom ACP command.')
    }
    setShowSettingsDrawer(false)
  }

  const handleResolvePermission = async (requestId: string | number, optionId: string | null) => {
    setPendingPermissions((prev) => prev.filter((p) => p.requestId !== requestId))
    try {
      await antigravityAcpService.respondPermission(requestId, optionId)
    } catch (err: any) {
      setActionError(err?.message || 'Failed to respond to permission request.')
    }
  }

  const handleSendPrompt = async (overridePrompt?: string) => {
    const trimmed = (overridePrompt !== undefined ? overridePrompt : inputPrompt).trim()
    if (!trimmed || isStreaming || !isConnected) return

    setActionError(null)
    setSlashSelectedIdx(0)
    let fullPrompt = trimmed
    let attachedContextLabel: string | undefined

    // Prepend workspace rules once per ACP session for consistent project behavior
    if (workspaceRules && !rulesInjectedRef.current) {
      rulesInjectedRef.current = true
      fullPrompt = `[Project Guidelines from ${workspaceRules.fileName}]:\n${workspaceRules.content.slice(0, 4000)}\n\n${fullPrompt}`
    }

    // Carry over workspace-specific conversation context into a newly spawned ACP session
    if (!contextInjectedRef.current && carryOverContext) {
      contextInjectedRef.current = true
      try {
        const archivedCandidates = historyThreads
          .filter((t) => t.id !== activeThreadIdRef.current && t.archived && t.messageCount > 0)
          .slice(0, 3)
        const archivedFull = (
          await Promise.all(
            archivedCandidates.map((t) => antigravityAcpService.getHistoryThread(workspaceRoot, t.id))
          )
        ).filter((t): t is AcpWorkspaceThread => Boolean(t))

        const currentThreadForContext =
          messagesRef.current.length > 0
            ? buildThreadSnapshot(
                workspaceRoot,
                activeThreadIdRef.current,
                messagesRef.current,
                planEntriesRef.current,
                false
              )
            : null

        const historyPreamble = buildWorkspaceHistoryContextPreamble(
          currentThreadForContext,
          archivedFull
        )
        if (historyPreamble) {
          fullPrompt = `${historyPreamble}\n\n[Current User Request]\n${fullPrompt}`
        }
      } catch {
        // Non-blocking: proceed cleanly even if history digest fails
      }
    }

    threadArchivedRef.current = false

    if (overridePrompt === undefined) {
      const contextLabels: string[] = []
      if (attachMode === 'selection' && currentSelection?.text) {
        contextLabels.push(`${getBaseName(activeFileName)} (L${currentSelection.startLine}-${currentSelection.endLine})`)
        fullPrompt = `${fullPrompt}\n\nSelected code from \`${activeFileName || 'active file'}\` (lines ${currentSelection.startLine}-${currentSelection.endLine}):\n\`\`\`\n${currentSelection.text}\n\`\`\``
      } else if (attachMode === 'file' && activeFileContent) {
        contextLabels.push(getBaseName(activeFileName) || 'Active File')
        const optimized =
          activeFileContent.length > 24000
            ? AiTokenizer.optimizeContextSnippet(activeFileContent, 12000).content
            : activeFileContent
        fullPrompt = `${fullPrompt}\n\nActive file \`${activeFileName || 'untitled'}\`:\n\`\`\`\n${optimized}\n\`\`\``
      }
      if (attachProblems) {
        const groups = DiagnosticsService.getInstance().getAllGroups()
        const diagLines: string[] = []
        let errCount = 0
        let warnCount = 0
        for (const g of groups) {
          errCount += g.errorCount
          warnCount += g.warningCount
          for (const item of g.items.slice(0, 20)) {
            diagLines.push(`[${item.severity.toUpperCase()}] ${g.fileName}:${item.startLineNumber}:${item.startColumn} - ${item.message}`)
          }
        }
        contextLabels.push(`Problems (${errCount}E/${warnCount}W)`)
        fullPrompt = `${fullPrompt}\n\n[Workspace Diagnostics]\n${diagLines.slice(0, 40).join('\n') || 'No active errors or warnings.'}`
      }
      if (contextLabels.length > 0) {
        attachedContextLabel = contextLabels.join(' · ')
      }
    }

    const userMsg: StudioMessage = {
      id: `acp-user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      attachedContextLabel,
      timestamp: Date.now(),
    }

    const assistantId = `acp-assistant-${Date.now() + 1}`
    const assistantMsg: StudioMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      activity: createEmptyActivity(),
      timestamp: Date.now() + 1,
      isStreaming: true,
    }

    activeAssistantIdRef.current = assistantId
    setMessages((prev) => [...prev, userMsg, assistantMsg])
    if (overridePrompt === undefined) {
      setInputPrompt('')
      setAttachMode('none')
      setAttachProblems(false)
    }
    setIsStreaming(true)

    try {
      const res = await antigravityAcpService.sendPrompt(fullPrompt)
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                isStreaming: false,
                stopReason: res?.stopReason,
                activity: m.activity
                  ? { ...m.activity, completedAt: m.activity.completedAt || Date.now() }
                  : { ...createEmptyActivity(), completedAt: Date.now() },
              }
            : m
        )
      )
    } catch (err: any) {
      const errText = err?.message || String(err)
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                isStreaming: false,
                activity: m.activity
                  ? { ...m.activity, completedAt: m.activity.completedAt || Date.now() }
                  : { ...createEmptyActivity(), completedAt: Date.now() },
                content: m.content
                  ? `${m.content}\n\n*(ACP Error: ${errText})*`
                  : `⚠️ **ACP Error**: ${errText}`,
              }
            : m
        )
      )
    } finally {
      activeAssistantIdRef.current = null
      setIsStreaming(false)
    }
  }

  const handleStopPrompt = async () => {
    await antigravityAcpService.cancelPrompt()
    setPendingPermissions([])
    setIsStreaming(false)
  }

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1800)
  }

  const toggleDrawer = (which: 'history' | 'settings' | 'logs' | 'checkpoints') => {
    setShowHistoryDrawer((v) => (which === 'history' ? !v : false))
    setShowSettingsDrawer((v) => (which === 'settings' ? !v : false))
    setShowLogsDrawer((v) => (which === 'logs' ? !v : false))
    setShowCheckpointsDrawer((v) => (which === 'checkpoints' ? !v : false))
  }

  const matchingSlashCommands =
    inputPrompt.startsWith('/') && slashCommands.length > 0
      ? slashCommands.filter((c) => `/${c.name}`.toLowerCase().startsWith(inputPrompt.toLowerCase())).slice(0, 6)
      : []

  const renderToolContentDetails = (tc: AcpToolCallUpdate) => {
    const blocks = tc.content || []
    const outputText =
      typeof tc.rawOutput === 'string'
        ? tc.rawOutput
        : tc.rawOutput && typeof tc.rawOutput === 'object'
        ? JSON.stringify(tc.rawOutput, null, 2)
        : ''

    if (blocks.length === 0 && !outputText) return null

    return (
      <div className="ag-tool-details">
        {blocks.map((block, bIdx) => {
          if (block.type === 'diff' && (block.oldText !== undefined || block.newText !== undefined)) {
            const diffKey = `${tc.toolCallId}-${bIdx}`
            const isFull = Boolean(expandedDiffKeys[diffKey])
            const allOld = (block.oldText || '').split('\n')
            const allNew = (block.newText || '').split('\n')
            const oldLines = isFull ? allOld : allOld.slice(0, 30)
            const newLines = isFull ? allNew : allNew.slice(0, 30)
            const truncated = !isFull && (allOld.length > 30 || allNew.length > 30)
            return (
              <div key={bIdx} className="ag-inline-diff custom-scrollbar">
                {block.path && <div className="ag-diff-path">{getBaseName(block.path)}</div>}
                {block.oldText &&
                  oldLines.map((l, i) => (
                    <div key={`o-${i}`} className="ag-diff-line removed">
                      - {l}
                    </div>
                  ))}
                {block.newText &&
                  newLines.map((l, i) => (
                    <div key={`n-${i}`} className="ag-diff-line added">
                      + {l}
                    </div>
                  ))}
                {truncated && (
                  <button
                    className="ag-diff-expand-btn"
                    style={{
                      marginTop: 4,
                      background: 'rgba(10,132,255,0.14)',
                      border: '1px solid rgba(10,132,255,0.35)',
                      color: '#7DD3FC',
                      borderRadius: 4,
                      padding: '2px 8px',
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                    onClick={() => setExpandedDiffKeys((prev) => ({ ...prev, [diffKey]: true }))}
                  >
                    Show full diff ({allOld.length + allNew.length} lines)
                  </button>
                )}
              </div>
            )
          }
          const txt = block.text || block.content?.text
          if (txt) {
            return (
              <pre key={bIdx} className="ag-tool-output-pre custom-scrollbar">
                {txt.slice(0, 3000)}
              </pre>
            )
          }
          return null
        })}
        {blocks.length === 0 && outputText && (
          <pre className="ag-tool-output-pre custom-scrollbar">{outputText.slice(0, 3000)}</pre>
        )}
      </div>
    )
  }

  const handleProseClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement
      const fileChip = target.closest('[data-file-path]') as HTMLElement | null
      if (fileChip) {
        const filePath = fileChip.getAttribute('data-file-path')
        const lineStr = fileChip.getAttribute('data-line')
        if (filePath) {
          onOpenFile?.(filePath, lineStr ? Number(lineStr) : undefined)
        }
      }
    },
    [onOpenFile]
  )

  const renderMarkdownContent = (msg: StudioMessage) => {
    if (!msg.content) {
      if (msg.isStreaming && (!msg.toolCalls || msg.toolCalls.length === 0)) {
        return (
          <div className="ag-streaming-placeholder">
            <Loader2 size={12} className="ag-spin" />
            <span>Antigravity agent is working…</span>
          </div>
        )
      }
      return null
    }

    const segments = splitMarkdownSegments(msg.content)
    return (
      <div className="ag-msg-body" onClick={handleProseClick}>
        {segments.map((seg, idx) => {
          if (seg.type === 'code') {
            const blockId = `${msg.id}-code-${idx}`
            return (
              <div key={blockId} className="ag-code-card">
                <div className="ag-code-header">
                  <span className="ag-code-lang">
                    <Code2 size={11} />
                    {seg.lang || 'code'}
                    {seg.isStreamingUnclosed && <span className="ag-streaming-code-tag">streaming</span>}
                  </span>
                  <div className="ag-code-actions">
                    <button
                      className="ag-code-btn glass-interactive"
                      onClick={() => handleCopy(seg.content, blockId)}
                      title="Copy code"
                    >
                      {copiedId === blockId ? <Check size={11} /> : <Copy size={11} />}
                      <span>{copiedId === blockId ? 'Copied' : 'Copy'}</span>
                    </button>
                    {onInsertAtCursor && (
                      <button
                        className="ag-code-btn glass-interactive"
                        onClick={() => onInsertAtCursor(seg.content)}
                        title="Insert at cursor"
                      >
                        <ArrowDownToLine size={11} />
                        <span>Insert</span>
                      </button>
                    )}
                    {onReplaceSelection && currentSelection?.text && (
                      <button
                        className="ag-code-btn glass-interactive"
                        onClick={() => onReplaceSelection(seg.content)}
                        title="Replace active selection"
                      >
                        <Replace size={11} />
                        <span>Replace</span>
                      </button>
                    )}
                  </div>
                </div>
                <pre className="ag-code-pre custom-scrollbar">
                  <code>{seg.content}</code>
                </pre>
              </div>
            )
          }

          return (
            <div
              key={idx}
              className="ag-text-segment ag-md-prose"
              dangerouslySetInnerHTML={{ __html: renderMarkdownBlock(seg.content) }}
            />
          )
        })}
      </div>
    )
  }

  const statusBadge = (() => {
    if (isConnected) {
      return {
        cls: 'ready',
        label: status.agentInfo?.name
          ? `${status.agentInfo.name}${status.agentInfo.version ? ` v${status.agentInfo.version}` : ''}`
          : status.binary.version || 'Connected (ACP)',
      }
    }
    if (isInstalling) return { cls: 'connecting', label: 'Installing agy…' }
    if (isBusyConnecting) return { cls: 'connecting', label: 'Connecting…' }
    if (status.state === 'authenticating') return { cls: 'auth', label: 'Sign-In Required' }
    if (!status.binary.installed) return { cls: 'offline', label: `${profile.command} not installed` }
    return { cls: 'offline', label: 'Disconnected' }
  })()

  return (
    <div className="ag-studio-root">
      {/* Liquid Glass Specular Ambient Orbs */}
      <div className="ag-ambient-orb orb-1" aria-hidden="true" />
      <div className="ag-ambient-orb orb-2" aria-hidden="true" />

      {/* Liquid Glass Header — Consistent with AI Chat Panel */}
      <div className="ag-header">
        <div className="ag-header-left">
          <div className="ag-brand-badge">
            <AntigravityIcon size={15} />
          </div>
          <div className="ag-title-stack">
            <div className="ag-title-row">
              <span className="ag-title">Antigravity</span>
              <span className="ag-acp-tag">ACP</span>
              {workspaceRules && (
                <span className="ag-rules-tag" title={`Loaded workspace rules: ${workspaceRules.fileName}`}>
                  <FileText size={9} />
                  {workspaceRules.fileName}
                </span>
              )}
            </div>
            <div className={`ag-status-pill ${statusBadge.cls}`}>
              <span className="ag-status-dot" />
              <span className="ag-status-text">{statusBadge.label}</span>
            </div>
          </div>
        </div>

        <div className="ag-header-actions">
          {isConnected && (
            <button
              className="ag-icon-btn glass-interactive"
              onClick={handleNewSession}
              title="New Chat (archives current conversation)"
            >
              <Plus size={14} />
            </button>
          )}
          <button
            className={`ag-icon-btn ag-history-btn glass-interactive ${showHistoryDrawer ? 'active' : ''}`}
            onClick={() => toggleDrawer('history')}
            title={`Workspace Chat History (${historyThreads.length})`}
          >
            <History size={13} />
            {historyThreads.length > 0 && (
              <span className="ag-history-count">{historyThreads.length}</span>
            )}
          </button>
          {messages.length > 0 && (
            <button
              className="ag-icon-btn glass-interactive"
              onClick={handleExportConversation}
              title="Export Conversation as Markdown (.md)"
            >
              <Download size={13} />
            </button>
          )}
          {checkpoints.length > 0 && (
            <button
              className={`ag-icon-btn glass-interactive ${showCheckpointsDrawer ? 'active' : ''}`}
              onClick={() => toggleDrawer('checkpoints')}
              title={`File Checkpoints & 1-Click Rollback (${checkpoints.length})`}
            >
              <RotateCcw size={13} />
            </button>
          )}
          <button
            className={`ag-icon-btn glass-interactive ${showSettingsDrawer ? 'active' : ''}`}
            onClick={() => toggleDrawer('settings')}
            title="ACP Agent & Binary Configuration"
          >
            <Sliders size={13} />
          </button>
          <button
            className={`ag-icon-btn glass-interactive ${showLogsDrawer ? 'active' : ''}`}
            onClick={() => toggleDrawer('logs')}
            title="ACP Protocol & Stderr Logs"
          >
            <Terminal size={13} />
          </button>
          {isConnected && (
            <button
              className="ag-icon-btn danger glass-interactive"
              onClick={handleDisconnect}
              title="Disconnect ACP Agent"
            >
              <Power size={13} />
            </button>
          )}
          {onClose && (
            <button className="ag-icon-btn glass-interactive" onClick={onClose} title="Close Panel">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Operation Mode & Agent Mode/Model Sub-Bar */}
      {isConnected && (
        <div className="ag-controls-bar">
          <div className="ag-mode-switcher" role="group" aria-label="ACP Execution Policy">
            <button
              type="button"
              className={`ag-mode-pill default glass-interactive ${approvalMode === 'default' ? 'active' : ''}`}
              onClick={() => void handleChangeApprovalMode('default')}
              title="Default: Reads & file edits auto-allowed; terminal commands require approval"
            >
              <Shield size={11} />
              <span>Default</span>
            </button>
            <button
              type="button"
              className={`ag-mode-pill turbo glass-interactive ${approvalMode === 'turbo' ? 'active' : ''}`}
              onClick={() => void handleChangeApprovalMode('turbo')}
              title="Turbo / YOLO: Pre-approves reads, edits, and commands without prompts"
            >
              <Zap size={11} />
              <span>Turbo</span>
            </button>
            <button
              type="button"
              className={`ag-mode-pill interactive glass-interactive ${approvalMode === 'interactive' ? 'active' : ''}`}
              onClick={() => void handleChangeApprovalMode('interactive')}
              title="Ask All: Prompt before every edit or terminal command"
            >
              <ShieldCheck size={11} />
              <span>Ask</span>
            </button>
          </div>
          {status.modes && status.modes.length > 0 && (
            <label className="ag-select-wrap">
              <span>Agent</span>
              <select
                value={status.currentModeId || status.modes[0].id}
                onChange={(e) => void antigravityAcpService.setMode(e.target.value)}
              >
                {status.modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {status.models && status.models.length > 0 && (
            <label className="ag-select-wrap">
              <span>Model</span>
              <select
                value={status.currentModelId || status.models[0].modelId}
                onChange={(e) => void antigravityAcpService.setModel(e.target.value)}
              >
                {status.models.map((m) => (
                  <option key={m.modelId} value={m.modelId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {/* Slide-Down Workspace Conversation History Drawer */}
      {showHistoryDrawer && (() => {
        const archivedCount = historyThreads.filter((t) => t.archived).length
        return (
          <div className="ag-drawer ag-history-drawer glass-card">
            <div className="ag-drawer-header">
              <div className="ag-history-title-group">
                <span className="ag-drawer-title">
                  Workspace History ({historyThreads.length})
                </span>
                <span className="ag-history-ws-pill" title={workspaceRoot || 'Global Workspace'}>
                  {getBaseName(workspaceRoot) || 'Global'}
                </span>
              </div>
              <div className="ag-history-header-actions">
                <button
                  type="button"
                  className={`ag-code-btn glass-interactive ${carryOverContext ? 'active' : ''}`}
                  onClick={handleToggleCarryOverContext}
                  title="Inject recent workspace history context into new ACP sessions"
                >
                  <Sparkles size={10} />
                  <span>Context: {carryOverContext ? 'On' : 'Off'}</span>
                </button>
                {archivedCount > 0 && (
                  <button
                    type="button"
                    className="ag-code-btn ag-clear-archived-btn glass-interactive"
                    onClick={() => void handleClearArchivedHistory()}
                    title={`Delete all ${archivedCount} archived conversations for this workspace`}
                  >
                    <Trash2 size={10} />
                    <span>Clear Archived ({archivedCount})</span>
                  </button>
                )}
                <button
                  className="ag-code-btn glass-interactive"
                  onClick={() => setShowHistoryDrawer(false)}
                >
                  <X size={11} />
                </button>
              </div>
            </div>
            <div className="ag-history-search-row">
              <FolderSearch size={11} className="ag-history-search-icon" />
              <input
                type="text"
                className="ag-history-search-input"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Filter workspace conversations…"
              />
              {historyQuery && (
                <button
                  type="button"
                  className="ag-history-search-clear"
                  onClick={() => setHistoryQuery('')}
                >
                  <X size={10} />
                </button>
              )}
            </div>
            <div className="ag-history-list custom-scrollbar">
              {(() => {
                const q = historyQuery.trim().toLowerCase()
                const filtered = q
                  ? historyThreads.filter(
                      (t) =>
                        t.title.toLowerCase().includes(q) ||
                        (t.preview || '').toLowerCase().includes(q)
                    )
                  : historyThreads
                if (filtered.length === 0) {
                  return (
                    <div className="ag-history-empty">
                      {q ? (
                        <>No matching conversations for &ldquo;{historyQuery}&rdquo;.</>
                      ) : (
                        <>
                          No saved Antigravity conversations yet for{' '}
                          <code>{getBaseName(workspaceRoot) || 'this workspace'}</code>.
                        </>
                      )}
                    </div>
                  )
                }
                return filtered.map((t) => {
                  const isActive = t.id === activeThreadId
                  return (
                    <div
                      key={t.id}
                      className={`ag-history-row ${isActive ? 'current' : ''} ${t.archived ? 'archived' : ''}`}
                    >
                      <button
                        type="button"
                        className="ag-history-row-main"
                        onClick={() => void handleOpenHistoryThread(t)}
                        title="Open this conversation"
                      >
                        <div className="ag-history-row-top">
                          <MessageSquare size={11} className="ag-history-icon" />
                          <span className="ag-history-row-title">{t.title}</span>
                          {isActive && !t.archived ? (
                            <span className="ag-history-badge active">Active</span>
                          ) : t.archived ? (
                            <span className="ag-history-badge archived">
                              <Archive size={9} />
                              Archived
                            </span>
                          ) : null}
                        </div>
                        <div className="ag-history-row-meta">
                          <span>{t.messageCount} msgs</span>
                          {t.filesWrittenCount > 0 && <span>{t.filesWrittenCount} written</span>}
                          {t.commandsCount > 0 && <span>{t.commandsCount} cmds</span>}
                          <span>{new Date(t.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="ag-history-del-btn glass-interactive"
                        onClick={() => void handleDeleteHistoryThread(t.id)}
                        title="Delete conversation"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )
                })
              })()}
            </div>
          </div>
        )
      })()}

      {/* Slide-Down Checkpoints / Rollback Drawer */}
      {showCheckpointsDrawer && (
        <div className="ag-drawer glass-card">
          <div className="ag-drawer-header">
            <span className="ag-drawer-title">Shadow File Checkpoints ({checkpoints.length})</span>
            <button className="ag-code-btn glass-interactive" onClick={() => setShowCheckpointsDrawer(false)}>
              <X size={11} />
            </button>
          </div>
          <div className="ag-checkpoints-list custom-scrollbar">
            {checkpoints.slice(0, 12).map((cp) => (
              <div key={cp.id} className="ag-checkpoint-row">
                <div className="ag-checkpoint-info">
                  <span className="ag-checkpoint-desc">{cp.description}</span>
                  <span className="ag-checkpoint-time">
                    {new Date(cp.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                <button
                  className="ag-code-btn glass-interactive"
                  disabled={cp.restored}
                  onClick={() => void handleRollbackCheckpoint(cp.id)}
                >
                  <RotateCcw size={10} />
                  <span>{cp.restored ? 'Restored' : 'Rollback'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Slide-Down Settings Drawer */}
      {showSettingsDrawer && (
        <div className="ag-drawer glass-card">
          <div className="ag-drawer-title">ACP Agent Binary Configuration</div>
          <div className="ag-preset-chips">
            {DEFAULT_ACP_PROFILES.map((p) => (
              <button
                key={p.id}
                className={`ag-preset-chip glass-interactive ${profile.id === p.id ? 'active' : ''}`}
                onClick={() => handleSelectPreset(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="ag-form-grid">
            <label className="ag-field">
              <span>CLI Executable</span>
              <input
                type="text"
                value={customCmd}
                onChange={(e) => setCustomCmd(e.target.value)}
                placeholder="agy"
              />
            </label>
            <label className="ag-field">
              <span>ACP Arguments</span>
              <input
                type="text"
                value={customArgs}
                onChange={(e) => setCustomArgs(e.target.value)}
                placeholder="acp"
              />
            </label>
          </div>
          <div className="ag-drawer-footer">
            <span className="ag-resolved-path" title={status.binary.resolvedPath || ''}>
              {status.binary.resolvedPath ? `Path: ${status.binary.resolvedPath}` : 'Not detected on PATH'}
            </span>
            <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
              <button className="ag-btn-secondary sm glass-interactive" onClick={() => void handleBrowseExecutable()}>
                <FolderSearch size={11} />
                <span>Browse…</span>
              </button>
              <button className="ag-btn-primary sm glass-interactive" onClick={handleSaveCustomProfile}>
                Save &amp; Re-scan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Down Live ACP Diagnostics Logs */}
      {showLogsDrawer && (
        <div className="ag-drawer glass-card">
          <div className="ag-drawer-header">
            <span className="ag-drawer-title">ACP Stdio &amp; Diagnostic Logs ({logs.length})</span>
            <button
              className="ag-code-btn glass-interactive"
              onClick={() => handleCopy(logs.join('\n'), 'acp-logs')}
            >
              {copiedId === 'acp-logs' ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedId === 'acp-logs' ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="ag-logs-box custom-scrollbar">
            {logs.length > 0 ? logs.join('\n') : 'No ACP logs recorded yet.'}
          </pre>
        </div>
      )}

      {/* Error Banner */}
      {(actionError || (status.state === 'error' && status.lastError)) && (
        <div className="ag-error-banner">
          <AlertTriangle size={13} />
          <span>{actionError || status.lastError}</span>
          <button onClick={() => setActionError(null)}>
            <X size={12} />
          </button>
        </div>
      )}

      {/* Main Canvas: Onboarding / Auto-Install / Auth / Fallback OR Live ACP Agent Chat */}
      {!isConnected ? (
        <div className="ag-onboarding custom-scrollbar">
          <div className="ag-hero-card glass-card">
            <div className="ag-hero-icon">
              <AntigravityIcon size={28} />
            </div>
            <h3>Google Antigravity ACP Studio</h3>
            <p>
              Connect directly to your personal <strong>Google Pro / Ultra</strong> or{' '}
              <strong>Business</strong> Antigravity subscription via the official{' '}
              <code>agy acp</code> protocol — full file read/write, terminal commands, MCP tools, and zero API keys.
            </p>

            {/* Non-Electron Web Preview Fallback */}
            {!isElectronApp ? (
              <div className="ag-install-box">
                <div className="ag-missing-pill">
                  <ShieldAlert size={13} />
                  <span>Desktop App Required for Local CLI Stdio</span>
                </div>
                <p className="ag-auth-desc">
                  Spawning local <code>{profile.command}</code> ACP processes requires running IndoctrinatedEdit as the Electron desktop app. You can continue using IndoctrinatedEdit&apos;s Built-in AI Chat with your API keys or local Ollama right away.
                </p>
                <div className="ag-install-actions">
                  {onFallbackToAiChat && (
                    <button
                      className="ag-btn-primary full glass-interactive"
                      onClick={onFallbackToAiChat}
                    >
                      <Bot size={14} />
                      <span>Switch to Built-in AI Chat</span>
                    </button>
                  )}
                  {onOpenAiKeyVault && (
                    <button
                      className="ag-btn-secondary full glass-interactive"
                      onClick={onOpenAiKeyVault}
                    >
                      <KeyRound size={13} />
                      <span>Open AI Key &amp; Endpoint Vault</span>
                    </button>
                  )}
                </div>
              </div>
            ) : status.state === 'authenticating' ? (
              /* Authentication Required State */
              <div className="ag-auth-box">
                <div className="ag-auth-title">
                  <KeyRound size={13} />
                  <span>Sign In Required for Google Antigravity</span>
                </div>
                <ol className="ag-steps-list">
                  <li>
                    Click an authentication method below or <strong>Sign In in Terminal</strong> to open Google OAuth.
                  </li>
                  <li>
                    Finish signing in with your Google Pro/Ultra or Business account in your browser.
                  </li>
                  <li>
                    Click <strong>Verify &amp; Connect</strong> below once sign-in completes.
                  </li>
                </ol>
                <div className="ag-auth-buttons">
                  {status.processAlive !== false &&
                    status.authMethods?.map((m) => (
                      <button
                        key={m.id}
                        className="ag-btn-primary full glass-interactive"
                        onClick={() => handleAuthenticate(m.id)}
                      >
                        <Sparkles size={13} />
                        <span>{m.name || m.id}</span>
                      </button>
                    ))}
                  {status.authUrl && (
                    <button
                      className="ag-btn-primary full glass-interactive"
                      onClick={() => void antigravityAcpService.openExternalUrl(status.authUrl!)}
                    >
                      <ExternalLink size={13} />
                      <span>Open Sign-In URL in Browser</span>
                    </button>
                  )}
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => void antigravityAcpService.launchCliLogin(profile.command)}
                  >
                    <Terminal size={13} />
                    <span>Sign In in Terminal</span>
                  </button>
                  <button
                    className="ag-btn-primary glass-interactive"
                    onClick={handleConnect}
                    disabled={isBusyConnecting}
                  >
                    {isBusyConnecting ? (
                      <>
                        <Loader2 size={13} className="ag-spin" />
                        <span>Connecting…</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw size={13} />
                        <span>Verify &amp; Connect</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : status.binary.installed ? (
              /* Installed, Ready to Connect */
              <div className="ag-ready-connect">
                <div className="ag-detected-pill">
                  <CheckCircle2 size={13} />
                  <span>
                    Found <code>{profile.command}</code>
                    {status.binary.version ? ` (${status.binary.version})` : ''}
                  </span>
                </div>
                <div className="ag-install-actions">
                  <button
                    className="ag-btn-primary full glass-interactive"
                    onClick={handleConnect}
                    disabled={isBusyConnecting}
                  >
                    {isBusyConnecting ? (
                      <>
                        <Loader2 size={14} className="ag-spin" />
                        <span>Starting {profile.command} {profile.args.join(' ')}…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={14} />
                        <span>Connect ({profile.command} {profile.args.join(' ')})</span>
                      </>
                    )}
                  </button>
                  <button
                    className="ag-btn-secondary full glass-interactive"
                    onClick={() => void antigravityAcpService.launchCliLogin(profile.command)}
                  >
                    <KeyRound size={13} />
                    <span>Sign In / Switch Google Account in Terminal</span>
                  </button>
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => void handleBrowseExecutable()}
                  >
                    <FolderSearch size={13} />
                    <span>Locate Another Binary…</span>
                  </button>
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => toggleDrawer('settings')}
                  >
                    <Sliders size={13} />
                    <span>Configure</span>
                  </button>
                </div>
              </div>
            ) : (
              /* Not Installed — Guided Setup & 1-Click Installer */
              <div className="ag-install-box">
                <div className="ag-missing-pill">
                  <ShieldAlert size={13} />
                  <span>
                    {profile.command === 'gemini'
                      ? 'Gemini CLI not detected yet'
                      : `Official ${profile.command} CLI not detected yet`}
                  </span>
                </div>
                <ol className="ag-steps-list">
                  {profile.command === 'gemini' ? (
                    <>
                      <li>
                        Click <strong>Install Gemini CLI (1-Click)</strong> below or run <code>npm install -g @google/gemini-cli</code>.
                      </li>
                      <li>
                        Sign in once in your terminal with your Google account.
                      </li>
                      <li>
                        IndoctrinatedEdit will connect over <code>gemini --experimental-acp</code> automatically.
                      </li>
                    </>
                  ) : profile.command === 'agy' ? (
                    <>
                      <li>
                        Click <strong>Install Antigravity CLI</strong> below to install Google&apos;s official <code>agy</code> binary automatically (or use the manual terminal command).
                      </li>
                      <li>
                        Sign in once with your Google Pro/Ultra or Business account.
                      </li>
                      <li>
                        IndoctrinatedEdit will connect over <code>agy acp</code> automatically.
                      </li>
                    </>
                  ) : (
                    <>
                      <li>
                        Click <strong>Locate Executable…</strong> to point IndoctrinatedEdit directly to your <code>{profile.command}</code> binary.
                      </li>
                      <li>
                        Verify your CLI is authenticated and supports ACP v1 stdio.
                      </li>
                    </>
                  )}
                </ol>
                <div className="ag-install-actions">
                  {(profile.command === 'agy' || profile.command === 'gemini') && (
                    <button
                      className="ag-btn-primary full glass-interactive"
                      onClick={() => void handleInstallCli()}
                      disabled={isInstalling}
                    >
                      {isInstalling ? (
                        <>
                          <Loader2 size={14} className="ag-spin" />
                          <span>
                            {profile.command === 'gemini'
                              ? 'Installing Gemini CLI…'
                              : 'Installing Official agy CLI…'}
                          </span>
                        </>
                      ) : (
                        <>
                          <Download size={14} />
                          <span>
                            {profile.command === 'gemini'
                              ? 'Install Gemini CLI (1-Click)'
                              : 'Install Antigravity CLI (1-Click)'}
                          </span>
                        </>
                      )}
                    </button>
                  )}
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => void handleBrowseExecutable()}
                    disabled={isInstalling}
                    title="Browse for an existing agy or ACP CLI executable on disk"
                  >
                    <FolderSearch size={13} />
                    <span>Locate Executable…</span>
                  </button>
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => void antigravityAcpService.detectCli(profile.command)}
                    disabled={isBusyConnecting || isInstalling}
                  >
                    <RefreshCw size={13} className={isBusyConnecting ? 'ag-spin' : ''} />
                    <span>Re-scan PATH</span>
                  </button>
                  <button
                    className="ag-btn-secondary glass-interactive"
                    onClick={() => void antigravityAcpService.openExternalUrl(status.binary.installUrl)}
                  >
                    <ExternalLink size={13} />
                    <span>CLI Docs</span>
                  </button>
                </div>

                {/* Manual Terminal Install Fallback */}
                {(profile.command === 'agy' || profile.command === 'gemini') && (
                  <div className="ag-manual-install-wrap">
                    <button
                      type="button"
                      className="ag-manual-toggle"
                      onClick={() => setShowManualInstall((v) => !v)}
                    >
                      <Terminal size={11} />
                      <span>Manual Terminal Install Command</span>
                      {showManualInstall ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    </button>
                    {showManualInstall && (
                      <div className="ag-manual-card">
                        <div className="ag-manual-cmd-row">
                          <code className="ag-manual-cmd">
                            {antigravityAcpService.getManualInstallCommand(profile.command)}
                          </code>
                          <button
                            type="button"
                            className="ag-code-btn glass-interactive"
                            onClick={() =>
                              handleCopy(
                                antigravityAcpService.getManualInstallCommand(profile.command),
                                'manual-install'
                              )
                            }
                          >
                            {copiedId === 'manual-install' ? <Check size={11} /> : <Copy size={11} />}
                            <span>{copiedId === 'manual-install' ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                        <div className="ag-manual-hint">
                          Run this in your terminal, then click <strong>Re-scan PATH</strong> above (or <strong>Locate Executable…</strong> if installed outside PATH).
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {installLogs.length > 0 && (
                  <pre className="ag-logs-box custom-scrollbar" style={{ width: '100%', textAlign: 'left' }}>
                    {installLogs.join('\n')}
                  </pre>
                )}
                <button
                  className="ag-link-btn"
                  onClick={() => toggleDrawer('settings')}
                >
                  Switch to Gemini CLI ACP or Custom Executable →
                </button>
              </div>
            )}

            {/* Consistent Fallback Card to Built-in AI Chat / Key Vault */}
            {isElectronApp && (onFallbackToAiChat || onOpenAiKeyVault) && (
              <div className="ag-fallback-box">
                <div className="ag-fallback-label">
                  Don&apos;t want to install or sign in to <code>{profile.command}</code> right now?
                </div>
                <div className="ag-fallback-actions">
                  {onFallbackToAiChat && (
                    <button
                      type="button"
                      className="ag-btn-secondary sm glass-interactive"
                      onClick={onFallbackToAiChat}
                    >
                      <Bot size={12} />
                      <span>Use Built-in AI Chat</span>
                    </button>
                  )}
                  {onOpenAiKeyVault && (
                    <button
                      type="button"
                      className="ag-btn-secondary sm glass-interactive"
                      onClick={onOpenAiKeyVault}
                    >
                      <KeyRound size={12} />
                      <span>API Key Vault</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Live Agent Plan Checklist */}
          {planEntries.length > 0 && (
            <div className="ag-plan-bar glass-card">
              <button
                className="ag-plan-header"
                onClick={() => setPlanExpanded((v) => !v)}
              >
                <div className="ag-plan-title">
                  <ListTodo size={12} />
                  <span>
                    Agent Plan ({planEntries.filter((e) => e.status === 'completed').length}/{planEntries.length})
                  </span>
                </div>
                {planExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {planExpanded && (
                <div className="ag-plan-items">
                  {planEntries.map((entry, i) => (
                    <div key={i} className={`ag-plan-item ${entry.status}`}>
                      {entry.status === 'completed' ? (
                        <CheckCircle2 size={11} className="text-emerald" />
                      ) : entry.status === 'in_progress' ? (
                        <Loader2 size={11} className="ag-spin text-cyan" />
                      ) : (
                        <span className="ag-plan-bullet" />
                      )}
                      <span>{entry.content}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Messages Feed */}
          <div className="ag-messages custom-scrollbar" ref={messagesContainerRef}>
            {messages.length === 0 && (
              <div className="ag-empty-chat">
                <div className="ag-empty-orb-icon">
                  <AntigravityIcon size={26} />
                </div>
                <div className="ag-empty-title">Connected via Official ACP</div>
                <div className="ag-empty-sub">
                  Workspace: <code>{status.cwd || workspaceRoot || 'Active Workspace'}</code>
                </div>
                <div className="ag-empty-sub">
                  {approvalMode === 'turbo'
                    ? '⚡ Turbo / YOLO active: reads, writes & commands execute autonomously.'
                    : approvalMode === 'default'
                    ? '🛡️ Default policy: file reads & writes are allowed; commands require your OK.'
                    : '🔒 Ask policy: every edit and command requests explicit permission.'}
                </div>
                <div className="ag-starter-chips">
                  {QUICK_STARTER_PROMPTS.map((promptText, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="ag-starter-chip glass-interactive"
                      onClick={() => void handleSendPrompt(promptText)}
                    >
                      <Sparkles size={11} />
                      <span>{promptText}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => {
              const isUser = msg.role === 'user'
              const isThoughtOpen = Boolean(expandedThoughts[msg.id])
              const isToolsOpen = expandedTools[msg.id] !== false && (msg.toolCalls?.length || 0) > 0

              return (
                <div key={msg.id} className={`ag-msg-row ${isUser ? 'user' : 'assistant'}`}>
                  <div className={`ag-msg-bubble ${isUser ? 'user' : 'assistant'}`}>
                    {msg.attachedContextLabel && (
                      <div className="ag-context-chip">
                        <Paperclip size={10} />
                        <span>{msg.attachedContextLabel}</span>
                      </div>
                    )}

                    {/* Collapsible Agent Thought / Reasoning */}
                    {msg.thought && (
                      <div className="ag-thought-card">
                        <button
                          className="ag-thought-header"
                          onClick={() =>
                            setExpandedThoughts((prev) => ({ ...prev, [msg.id]: !isThoughtOpen }))
                          }
                        >
                          <Sparkles size={11} />
                          <span>Agent Reasoning</span>
                          {isThoughtOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        </button>
                        {isThoughtOpen && <div className="ag-thought-body">{msg.thought}</div>}
                      </div>
                    )}

                    {/* Cline/Kilo-Style ACP Tool Activity Dropdown with Diff & Output Preview */}
                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="ag-tools-dropdown">
                        <button
                          className="ag-tools-header"
                          onClick={() =>
                            setExpandedTools((prev) => ({ ...prev, [msg.id]: !isToolsOpen }))
                          }
                        >
                          <div className="ag-tools-header-left">
                            <Wrench size={11} />
                            <span>
                              {msg.toolCalls.length === 1
                                ? msg.toolCalls[0].title
                                : `${msg.toolCalls.length} agent actions`}
                            </span>
                          </div>
                          {isToolsOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        </button>
                        {isToolsOpen && (
                          <div className="ag-tools-list">
                            {msg.toolCalls.map((tc) => {
                              const hasDetails = Boolean(
                                (tc.content && tc.content.length > 0) || tc.rawOutput
                              )
                              const isDetailOpen = Boolean(expandedToolDetails[tc.toolCallId])
                              return (
                                <div key={tc.toolCallId} className={`ag-tool-row ${tc.status}`}>
                                  <div className="ag-tool-row-top">
                                    <span className="ag-tool-status-icon">
                                      {tc.status === 'completed' ? (
                                        <CheckCircle2 size={11} className="text-emerald" />
                                      ) : tc.status === 'failed' ? (
                                        <XCircle size={11} className="text-red" />
                                      ) : (
                                        <Loader2 size={11} className="ag-spin text-cyan" />
                                      )}
                                    </span>
                                    <span className="ag-tool-title">{tc.title}</span>
                                    {tc.kind && <span className="ag-tool-kind">{tc.kind}</span>}
                                    {hasDetails && (
                                      <button
                                        className="ag-peek-btn glass-interactive"
                                        onClick={() =>
                                          setExpandedToolDetails((prev) => ({
                                            ...prev,
                                            [tc.toolCallId]: !isDetailOpen,
                                          }))
                                        }
                                      >
                                        {isDetailOpen ? 'Hide' : 'Details'}
                                      </button>
                                    )}
                                  </div>
                                  {tc.locations && tc.locations.length > 0 && (
                                    <div className="ag-tool-locations">
                                      {tc.locations.map((loc, locIdx) => (
                                        <button
                                          key={locIdx}
                                          className="ag-loc-chip glass-interactive"
                                          onClick={() => onOpenFile?.(loc.path, loc.line)}
                                          title={`Open ${loc.path}`}
                                        >
                                          <FileCode size={10} />
                                          <span>
                                            {getBaseName(loc.path)}
                                            {loc.line ? `:${loc.line}` : ''}
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                  {isDetailOpen && renderToolContentDetails(tc)}
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {renderMarkdownContent(msg)}

                    {!isUser && !msg.isStreaming && msg.content && (
                      <div className="ag-msg-actions-bar">
                        <button
                          type="button"
                          className="ag-code-btn glass-interactive"
                          onClick={() => handleCopy(msg.content, `${msg.id}-full`)}
                          title="Copy full response"
                        >
                          {copiedId === `${msg.id}-full` ? <Check size={10} /> : <Copy size={10} />}
                          <span>{copiedId === `${msg.id}-full` ? 'Copied' : 'Copy'}</span>
                        </button>
                        {msg.stopReason && (
                          <span className="ag-stop-reason-pill">{msg.stopReason}</span>
                        )}
                      </div>
                    )}

                    {/* End-of-Run Telemetry Summary Dropdown (when finished) */}
                    {!isUser && !msg.isStreaming && (() => {
                      const act = msg.activity
                      const filesRead = act?.filesRead || []
                      const filesWritten = act?.filesWritten || []
                      const commandsRun = act?.commandsRun || []
                      const toolCount = msg.toolCalls?.length || 0
                      const totalEvents =
                        filesRead.length + filesWritten.length + commandsRun.length + toolCount
                      if (totalEvents === 0) return null

                      const isSummaryOpen = Boolean(expandedSummaries[msg.id])
                      const durationSec =
                        act?.completedAt && act?.startedAt
                          ? Math.max(0.1, (act.completedAt - act.startedAt) / 1000).toFixed(1)
                          : null
                      const totalAdded = filesWritten.reduce((acc, f) => acc + (f.addedLines || 0), 0)
                      const totalRemoved = filesWritten.reduce((acc, f) => acc + (f.removedLines || 0), 0)

                      return (
                        <div className="ag-run-summary-card">
                          <button
                            type="button"
                            className="ag-run-summary-header glass-interactive"
                            onClick={() =>
                              setExpandedSummaries((prev) => ({
                                ...prev,
                                [msg.id]: !isSummaryOpen,
                              }))
                            }
                          >
                            <div className="ag-run-summary-left">
                              <Activity size={12} className="ag-summary-accent" />
                              <span className="ag-run-summary-title">Run Summary</span>
                              <div className="ag-run-summary-pills">
                                {filesWritten.length > 0 && (
                                  <span className="ag-summary-pill write">
                                    <FileEdit size={10} />
                                    {filesWritten.length} written
                                    {(totalAdded > 0 || totalRemoved > 0) && (
                                      <span className="ag-summary-delta">
                                        +{totalAdded}/-{totalRemoved}
                                      </span>
                                    )}
                                  </span>
                                )}
                                {filesRead.length > 0 && (
                                  <span className="ag-summary-pill read">
                                    <Eye size={10} />
                                    {filesRead.length} read
                                  </span>
                                )}
                                {commandsRun.length > 0 && (
                                  <span className="ag-summary-pill cmd">
                                    <Terminal size={10} />
                                    {commandsRun.length} cmd{commandsRun.length > 1 ? 's' : ''}
                                  </span>
                                )}
                                {toolCount > 0 && (
                                  <span className="ag-summary-pill tool">
                                    <Wrench size={10} />
                                    {toolCount} tool{toolCount > 1 ? 's' : ''}
                                  </span>
                                )}
                                {durationSec && (
                                  <span className="ag-summary-pill time">{durationSec}s</span>
                                )}
                              </div>
                            </div>
                            {isSummaryOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </button>

                          {isSummaryOpen && (
                            <div className="ag-run-summary-body">
                              {filesWritten.length > 0 && (
                                <div className="ag-summary-section">
                                  <div className="ag-summary-section-title">
                                    <FileEdit size={11} />
                                    <span>Files Modified / Created ({filesWritten.length})</span>
                                  </div>
                                  <div className="ag-summary-items">
                                    {filesWritten.map((fw, fIdx) => (
                                      <div key={fIdx} className="ag-summary-row">
                                        <button
                                          type="button"
                                          className="ag-summary-file-link glass-interactive"
                                          onClick={() => onOpenFile?.(fw.path)}
                                          title={fw.path}
                                        >
                                          <FileCode size={11} />
                                          <span>{getBaseName(fw.path)}</span>
                                          {fw.isNewFile && <span className="ag-summary-tag new">NEW</span>}
                                        </button>
                                        <div className="ag-summary-row-meta">
                                          {(fw.addedLines || fw.removedLines) ? (
                                            <span className="ag-diff-counters">
                                              <span className="added">+{fw.addedLines || 0}</span>
                                              <span className="removed">-{fw.removedLines || 0}</span>
                                            </span>
                                          ) : null}
                                          {fw.checkpointId && (
                                            <button
                                              type="button"
                                              className="ag-rollback-chip glass-interactive"
                                              onClick={() => void handleRollbackCheckpoint(fw.checkpointId!)}
                                              title="Rollback to pre-edit checkpoint"
                                            >
                                              <RotateCcw size={10} />
                                              <span>Rollback</span>
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {filesRead.length > 0 && (
                                <div className="ag-summary-section">
                                  <div className="ag-summary-section-title">
                                    <Eye size={11} />
                                    <span>Files Inspected ({filesRead.length})</span>
                                  </div>
                                  <div className="ag-summary-chip-wrap">
                                    {filesRead.map((fr, rIdx) => (
                                      <button
                                        key={rIdx}
                                        type="button"
                                        className="ag-summary-file-link glass-interactive"
                                        onClick={() => onOpenFile?.(fr.path)}
                                        title={fr.path}
                                      >
                                        <FileCode size={10} />
                                        <span>{getBaseName(fr.path)}</span>
                                        {fr.count > 1 && <span className="ag-summary-count">×{fr.count}</span>}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {commandsRun.length > 0 && (
                                <div className="ag-summary-section">
                                  <div className="ag-summary-section-title">
                                    <Terminal size={11} />
                                    <span>Commands Executed ({commandsRun.length})</span>
                                  </div>
                                  <div className="ag-summary-items">
                                    {commandsRun.map((cmd) => (
                                      <div key={cmd.id} className="ag-summary-row cmd-row">
                                        <code className="ag-summary-cmd">{cmd.command}</code>
                                        <div className="ag-summary-row-meta">
                                          {cmd.autoApproved && (
                                            <span className="ag-summary-tag turbo">AUTO</span>
                                          )}
                                          {typeof cmd.exitCode === 'number' && (
                                            <span
                                              className={`ag-summary-exit ${
                                                cmd.exitCode === 0 ? 'ok' : 'err'
                                              }`}
                                            >
                                              exit {cmd.exitCode}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {msg.toolCalls && msg.toolCalls.length > 0 && (
                                <div className="ag-summary-section">
                                  <div className="ag-summary-section-title">
                                    <Wrench size={11} />
                                    <span>Tool Calls ({msg.toolCalls.length})</span>
                                  </div>
                                  <div className="ag-summary-chip-wrap">
                                    {msg.toolCalls.map((tc) => (
                                      <span
                                        key={tc.toolCallId}
                                        className={`ag-summary-tool-badge ${tc.status}`}
                                        title={tc.title}
                                      >
                                        {tc.status === 'completed' ? (
                                          <CheckCircle2 size={10} />
                                        ) : tc.status === 'failed' ? (
                                          <XCircle size={10} />
                                        ) : (
                                          <Loader2 size={10} />
                                        )}
                                        <span>{tc.title}</span>
                                        {tc.kind && <em>{tc.kind}</em>}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {(act?.autoApprovedCount || 0) > 0 && (
                                <div className="ag-summary-footer-note">
                                  <Zap size={10} />
                                  <span>
                                    {act!.autoApprovedCount} action{act!.autoApprovedCount > 1 ? 's' : ''} auto-approved under{' '}
                                    <strong>{approvalMode}</strong> mode
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )
            })}

            {/* Interactive ACP Permission Requests (`session/request_permission`) */}
            {pendingPermissions.map((req) => (
              <div key={String(req.requestId)} className="ag-permission-card glass-card">
                <div className="ag-permission-header">
                  <ShieldCheck size={14} className="text-amber" />
                  <div className="ag-permission-info">
                    <div className="ag-permission-title">{req.toolCall.title}</div>
                    {req.toolCall.kind && (
                      <div className="ag-permission-sub">Action kind: {req.toolCall.kind}</div>
                    )}
                  </div>
                </div>
                <div className="ag-permission-actions">
                  {req.options.map((opt) => {
                    const isReject = opt.kind.startsWith('reject')
                    const isAlways = opt.kind === 'allow_always'
                    return (
                      <button
                        key={opt.optionId}
                        className={`ag-perm-btn glass-interactive ${isReject ? 'reject' : isAlways ? 'always' : 'allow'}`}
                        onClick={() => void handleResolvePermission(req.requestId, opt.optionId)}
                      >
                        {opt.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Liquid Glass Prompt Composer */}
          <div className="ag-composer-wrap">
            {/* ACP Slash Command Autocomplete Popover */}
            {matchingSlashCommands.length > 0 && (
              <div className="ag-slash-popup glass-card">
                {matchingSlashCommands.map((cmd, idx) => (
                  <button
                    key={cmd.name}
                    className={`ag-slash-item glass-interactive ${idx === slashSelectedIdx ? 'selected' : ''}`}
                    style={idx === slashSelectedIdx ? { background: 'rgba(10, 132, 255, 0.22)' } : undefined}
                    onClick={() => {
                      setInputPrompt(`/${cmd.name} `)
                      setSlashSelectedIdx(0)
                      textareaRef.current?.focus()
                    }}
                  >
                    <span className="ag-slash-name">/{cmd.name}</span>
                    {cmd.description && <span className="ag-slash-desc">{cmd.description}</span>}
                  </button>
                ))}
              </div>
            )}

            <div className="ag-attach-bar">
              {activeFileName && (
                <button
                  className={`ag-attach-pill glass-interactive ${attachMode === 'file' ? 'active' : ''}`}
                  onClick={() => setAttachMode((m) => (m === 'file' ? 'none' : 'file'))}
                  title="Include active file content (auto-optimized for token efficiency)"
                >
                  <FileCode size={11} />
                  <span>{getBaseName(activeFileName)}</span>
                </button>
              )}
              {currentSelection?.text && (
                <button
                  className={`ag-attach-pill glass-interactive ${attachMode === 'selection' ? 'active' : ''}`}
                  onClick={() => setAttachMode((m) => (m === 'selection' ? 'none' : 'selection'))}
                  title="Include current editor selection"
                >
                  <Paperclip size={11} />
                  <span>
                    Selection (L{currentSelection.startLine}-{currentSelection.endLine})
                  </span>
                </button>
              )}
              <button
                type="button"
                className={`ag-attach-pill glass-interactive ${attachProblems ? 'active' : ''}`}
                onClick={() => setAttachProblems((v) => !v)}
                title="Attach workspace diagnostics (errors & warnings)"
              >
                <AlertTriangle size={11} />
                <span>Problems</span>
              </button>
            </div>

            <div className="ag-composer-box">
              <textarea
                ref={textareaRef}
                className="ag-composer-input"
                rows={2}
                value={inputPrompt}
                onChange={(e) => setInputPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (matchingSlashCommands.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setSlashSelectedIdx((prev) => (prev + 1) % matchingSlashCommands.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSlashSelectedIdx((prev) => (prev - 1 + matchingSlashCommands.length) % matchingSlashCommands.length)
                      return
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                      e.preventDefault()
                      const chosen = matchingSlashCommands[slashSelectedIdx] || matchingSlashCommands[0]
                      if (chosen) {
                        setInputPrompt(`/${chosen.name} `)
                        setSlashSelectedIdx(0)
                      }
                      return
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handleSendPrompt()
                  }
                }}
                placeholder="Ask Google Antigravity via ACP… (Enter to send, / for commands)"
                disabled={isStreaming}
              />
              {isStreaming ? (
                <button
                  className="ag-send-btn stop glass-interactive"
                  onClick={() => void handleStopPrompt()}
                  title="Cancel turn (session/cancel)"
                >
                  <Square size={12} />
                </button>
              ) : (
                <button
                  className="ag-send-btn glass-interactive"
                  onClick={() => void handleSendPrompt()}
                  disabled={!inputPrompt.trim()}
                  title="Send prompt (Enter)"
                >
                  <ArrowUp size={14} />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

import {
  ToolchainDefinition,
  DetectedToolchain,
  ToolchainPathDiagnostics,
  ToolchainStartupScanResult,
  IToolchainRegistry,
} from '@sdk/types'
import { DEFAULT_TOOLCHAINS } from '@sdk/toolchains'
import { notificationService } from './notificationService'

const LEGACY_CACHE_KEY = 'indoctrinated:toolchain:cache'
const CUSTOM_PATHS_KEY = 'indoctrinated:toolchain:custom_paths'
const MUTED_KEY = 'indoctrinated:toolchain:muted'

export interface ToolchainWatcherConfig {
  toolchainId: string
  extensionName: string
  compilerLabel: string
  downloadUrl: string
  language?: string
}

export interface ToolchainScanSummary {
  scanTimeMs: number
  completedAt: number
  diagnostics: ToolchainPathDiagnostics | null
}

export class ToolchainService implements IToolchainRegistry {
  private static instance: ToolchainService | null = null
  private definitions: Map<string, ToolchainDefinition> = new Map()
  private detectedResults: Map<string, DetectedToolchain> = new Map()
  private watchers: Map<string, ToolchainWatcherConfig> = new Map()
  private customPaths: Record<string, string> = {}
  private mutedToolchains: Set<string> = new Set()
  private listeners: Set<(results: DetectedToolchain[]) => void> = new Set()
  private isDetecting: boolean = false
  private hasInitialized: boolean = false
  private hasLiveScanCompleted: boolean = false
  private startupSyncPromise: Promise<DetectedToolchain[]> | null = null
  private pendingExtraDetectTimer: ReturnType<typeof setTimeout> | null = null
  private pendingExtraIds: Set<string> = new Set()
  private lastScanMeta: ToolchainScanSummary | null = null

  public static getInstance(): ToolchainService {
    if (!ToolchainService.instance) {
      ToolchainService.instance = new ToolchainService()
    }
    return ToolchainService.instance
  }

  constructor() {
    this.clearLegacyCache()
    this.loadPreferences()
    this.registerBuiltinDefinitions()
  }

  private hasElectronToolchainApi(): boolean {
    return typeof window !== 'undefined' && Boolean(window.electronAPI?.toolchain)
  }

  private clearLegacyCache(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(LEGACY_CACHE_KEY)
      }
    } catch {
      // Ignore storage errors
    }
  }

  private loadPreferences(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const rawPaths = localStorage.getItem(CUSTOM_PATHS_KEY)
      if (rawPaths) {
        const parsed = JSON.parse(rawPaths)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.customPaths = parsed
        }
      }
      const rawMuted = localStorage.getItem(MUTED_KEY)
      if (rawMuted) {
        const parsedMuted = JSON.parse(rawMuted)
        if (Array.isArray(parsedMuted)) {
          this.mutedToolchains = new Set(parsedMuted.filter((x) => typeof x === 'string'))
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private savePreferences(): void {
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(CUSTOM_PATHS_KEY, JSON.stringify(this.customPaths))
      localStorage.setItem(MUTED_KEY, JSON.stringify(Array.from(this.mutedToolchains)))
    } catch {
      // Ignore storage errors
    }
  }

  /**
   * Register default toolchains supported out-of-the-box from the shared canonical list.
   */
  private registerBuiltinDefinitions() {
    for (const def of DEFAULT_TOOLCHAINS) {
      this.definitions.set(def.id, def)
    }
  }

  /**
   * Register a new toolchain definition. Called by language extensions.
   * Merges missing fields (such as canonical `wellKnownPaths`) with any existing definition.
   */
  public registerToolchain(definition: ToolchainDefinition): void {
    const existing = this.definitions.get(definition.id)
    const merged: ToolchainDefinition = existing
      ? {
          ...existing,
          ...definition,
          binaryNames: Array.from(
            new Set([...(definition.binaryNames || []), ...(existing.binaryNames || [])])
          ),
          wellKnownPaths: definition.wellKnownPaths ?? existing.wellKnownPaths,
          downloadUrl: definition.downloadUrl || existing.downloadUrl,
        }
      : definition

    this.definitions.set(merged.id, merged)
    if (this.hasLiveScanCompleted && this.hasElectronToolchainApi()) {
      this.pendingExtraIds.add(merged.id)
      if (this.pendingExtraDetectTimer) clearTimeout(this.pendingExtraDetectTimer)
      this.pendingExtraDetectTimer = setTimeout(() => {
        const ids = Array.from(this.pendingExtraIds)
        this.pendingExtraIds.clear()
        void this.detectBatchByIds(ids)
      }, 60)
    }
  }

  /**
   * Unregister a toolchain definition.
   */
  public unregisterToolchain(id: string): void {
    this.definitions.delete(id)
    this.detectedResults.delete(id)
    this.notifyListeners()
  }

  /**
   * Subscribe an extension's missing-compiler notification to live detection results.
   * Reconciles automatically once real OS/PATH verification finishes (never on stale cache).
   */
  public watchMissingToolchain(config: ToolchainWatcherConfig): () => void {
    const key = `${config.toolchainId}::${config.extensionName}`
    this.watchers.set(key, config)

    if (this.hasLiveScanCompleted) {
      const existing = this.detectedResults.get(config.toolchainId)
      if (existing) {
        this.reconcileSingleWatcher(existing, config, false)
      }
    }

    return () => {
      this.watchers.delete(key)
    }
  }

  public getDefinitions(): ToolchainDefinition[] {
    return Array.from(this.definitions.values())
  }

  public getDetectedToolchains(): DetectedToolchain[] {
    return Array.from(this.detectedResults.values())
  }

  public getToolchainForLanguage(languageId: string): DetectedToolchain | undefined {
    return Array.from(this.detectedResults.values()).find(
      (tc) => tc.language === languageId && tc.found
    )
  }

  public getToolchainById(id: string): DetectedToolchain | undefined {
    return this.detectedResults.get(id)
  }

  public getCustomPaths(): Record<string, string> {
    return { ...this.customPaths }
  }

  public getCustomPath(id: string): string | undefined {
    return this.customPaths[id]
  }

  public isToolchainMuted(id: string): boolean {
    return this.mutedToolchains.has(id)
  }

  public getLastScanSummary(): ToolchainScanSummary | null {
    return this.lastScanMeta
  }

  public setToolchainMuted(id: string, muted: boolean): void {
    if (muted) {
      this.mutedToolchains.add(id)
      const aliases = this.collectWatcherAliases(id)
      notificationService.clearMissingToolchainNotification(id, aliases)
    } else {
      this.mutedToolchains.delete(id)
      const existing = this.detectedResults.get(id)
      if (existing && !existing.found && this.hasLiveScanCompleted) {
        this.reconcileNotifications([existing], false)
      }
    }
    this.savePreferences()
    this.notifyListeners()
  }

  public async setCustomPath(id: string, binaryPath: string | null): Promise<DetectedToolchain | null> {
    if (binaryPath && binaryPath.trim()) {
      this.customPaths[id] = binaryPath.trim()
    } else {
      delete this.customPaths[id]
    }
    this.savePreferences()
    return await this.detectOne(id)
  }

  public async browseBinary(id: string): Promise<DetectedToolchain | null> {
    if (!this.hasElectronToolchainApi() || !window.electronAPI?.toolchain?.browseBinary) {
      return null
    }
    const current = this.customPaths[id] || this.detectedResults.get(id)?.path
    const picked = await window.electronAPI.toolchain.browseBinary(current)
    if (!picked) return null
    return await this.setCustomPath(id, picked)
  }

  public async getPathDiagnostics(forceRefresh: boolean = false): Promise<ToolchainPathDiagnostics | null> {
    if (!this.hasElectronToolchainApi() || !window.electronAPI?.toolchain?.getPathDiagnostics) {
      return null
    }
    const diag = await window.electronAPI.toolchain.getPathDiagnostics(forceRefresh)
    this.lastScanMeta = {
      scanTimeMs: this.lastScanMeta?.scanTimeMs ?? 0,
      completedAt: diag.refreshedAt,
      diagnostics: diag,
    }
    return diag
  }

  /**
   * Subscribe to detection result updates.
   */
  public onDidDetect(listener: (results: DetectedToolchain[]) => void): () => void {
    this.listeners.add(listener)
    const deliver = () => {
      if (this.listeners.has(listener)) {
        try {
          listener(this.getDetectedToolchains())
        } catch (err) {
          console.error('Toolchain listener error:', err)
        }
      }
    }

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(deliver)
    } else {
      setTimeout(deliver, 0)
    }

    return () => {
      this.listeners.delete(listener)
    }
  }

  private notifyListeners(): void {
    const list = this.getDetectedToolchains()
    for (const listener of this.listeners) {
      try {
        listener(list)
      } catch (err) {
        console.error('Toolchain listener error:', err)
      }
    }
  }

  private collectWatcherAliases(toolchainId: string): string[] {
    const def = this.definitions.get(toolchainId)
    const aliases: string[] = []
    if (def) {
      aliases.push(def.language, ...def.binaryNames)
    }
    for (const watcher of this.watchers.values()) {
      if (watcher.toolchainId === toolchainId) {
        aliases.push(watcher.compilerLabel)
      }
    }
    return aliases
  }

  private reconcileSingleWatcher(
    result: DetectedToolchain,
    watcher: ToolchainWatcherConfig,
    showToast: boolean
  ): void {
    if (result.found) {
      notificationService.clearMissingToolchainNotification(result.id, [
        watcher.compilerLabel,
        result.binaryName || '',
        result.language,
      ])
      return
    }

    if (result.source !== 'startup' && result.source !== 'live') {
      return
    }

    if (this.mutedToolchains.has(result.id)) {
      return
    }

    const def = this.definitions.get(result.id)
    const resolvedDownloadUrl =
      watcher.downloadUrl?.trim() ||
      result.downloadUrl?.trim() ||
      def?.downloadUrl?.trim() ||
      ''

    notificationService.notifyMissingToolchain(
      watcher.extensionName,
      watcher.compilerLabel,
      resolvedDownloadUrl,
      { toolchainId: result.id, showToast }
    )
  }

  private reconcileNotifications(results: DetectedToolchain[], showToast: boolean): void {
    for (const result of results) {
      const matchingWatchers = Array.from(this.watchers.values()).filter(
        (w) => w.toolchainId === result.id
      )

      if (result.found) {
        notificationService.clearMissingToolchainNotification(
          result.id,
          this.collectWatcherAliases(result.id)
        )
        continue
      }

      if (result.source !== 'startup' && result.source !== 'live') {
        continue
      }

      for (const watcher of matchingWatchers) {
        this.reconcileSingleWatcher(result, watcher, showToast)
      }
    }
  }

  /**
   * Synchronizes with the Electron splash-screen boot scan on startup (always fresh),
   * and scans any extension-registered or custom-overridden toolchains in one batch.
   */
  public async initializeOnStartup(): Promise<DetectedToolchain[]> {
    if (this.startupSyncPromise) {
      return this.startupSyncPromise
    }

    this.hasInitialized = true

    if (!this.hasElectronToolchainApi()) {
      return this.detectAll(true)
    }

    this.isDetecting = true
    this.startupSyncPromise = (async () => {
      try {
        const api = window.electronAPI!.toolchain!
        const startup: ToolchainStartupScanResult | undefined = api.getStartupResults
          ? await api.getStartupResults()
          : undefined

        if (startup && Array.isArray(startup.results)) {
          for (const res of startup.results) {
            this.detectedResults.set(res.id, { ...res, source: 'startup' })
          }
          this.lastScanMeta = {
            scanTimeMs: startup.scanTimeMs,
            completedAt: startup.completedAt,
            diagnostics: startup.diagnostics,
          }
        }

        // Detect any extension-registered toolchains OR definitions with user customPath overrides
        const startupIds = new Set((startup?.results || []).map((r) => r.id))
        const deltaDefs = this.getDefinitions().filter(
          (def) => !startupIds.has(def.id) || Boolean(this.customPaths[def.id])
        )

        if (deltaDefs.length > 0) {
          const deltaResults = await api.detectAll(deltaDefs, {
            forceRefresh: false,
            customPaths: this.customPaths,
          })
          for (const res of deltaResults) {
            this.detectedResults.set(res.id, { ...res, source: 'live' })
          }
        }

        this.hasLiveScanCompleted = true
        const all = this.getDetectedToolchains()
        this.reconcileNotifications(all, true)
        this.notifyListeners()
        return all
      } catch (err) {
        console.warn('Startup toolchain sync failed, running live detectAll:', err)
        return this.detectAll(true)
      } finally {
        this.isDetecting = false
      }
    })()

    return this.startupSyncPromise
  }

  /**
   * Triggers startup toolchain sync (retained name for backwards compatibility).
   */
  public scheduleBackgroundDetection(delayMs: number = 0): void {
    if (this.hasInitialized) return
    if (delayMs <= 0) {
      void this.initializeOnStartup()
      return
    }
    this.hasInitialized = true
    setTimeout(() => {
      void this.initializeOnStartup()
    }, delayMs)
  }

  private async detectBatchByIds(ids: string[]): Promise<DetectedToolchain[]> {
    const defs = ids
      .map((id) => this.definitions.get(id))
      .filter((d): d is ToolchainDefinition => Boolean(d))
    if (defs.length === 0) return []
    if (!this.hasElectronToolchainApi()) return []

    const results = await window.electronAPI!.toolchain!.detectAll(defs, {
      forceRefresh: false,
      customPaths: this.customPaths,
    })
    const normalized = results.map((r) => ({ ...r, source: 'live' as const }))
    for (const res of normalized) {
      this.detectedResults.set(res.id, res)
    }
    this.reconcileNotifications(normalized, true)
    this.notifyListeners()
    return normalized
  }

  /**
   * Detect a single toolchain by ID.
   */
  public async detectOne(id: string): Promise<DetectedToolchain | null> {
    const def = this.definitions.get(id)
    if (!def) return null

    if (this.hasElectronToolchainApi()) {
      try {
        const result = await window.electronAPI!.toolchain!.detectOne(def, this.customPaths[id])
        const normalized: DetectedToolchain = { ...result, source: 'live' }
        this.detectedResults.set(normalized.id, normalized)
        this.hasLiveScanCompleted = true
        this.reconcileNotifications([normalized], false)
        this.notifyListeners()
        return normalized
      } catch (err) {
        console.warn(`Failed to detect toolchain ${id}:`, err)
      }
    }

    const fallback: DetectedToolchain = {
      id: def.id,
      name: def.name,
      language: def.language,
      found: false,
      downloadUrl: def.downloadUrl,
      source: 'fallback',
      lastChecked: Date.now(),
    }
    this.detectedResults.set(fallback.id, fallback)
    this.notifyListeners()
    return fallback
  }

  /**
   * Force a full PATH/Registry refresh and re-scan of every registered toolchain.
   */
  public async forceRescanAll(): Promise<DetectedToolchain[]> {
    this.startupSyncPromise = null
    return await this.detectAll(true)
  }

  /**
   * Run detection for all registered toolchains.
   */
  public async detectAll(force: boolean = false): Promise<DetectedToolchain[]> {
    if (!force && this.hasLiveScanCompleted && this.detectedResults.size >= this.definitions.size) {
      return this.getDetectedToolchains()
    }

    if (this.isDetecting && !force) {
      return this.getDetectedToolchains()
    }

    this.isDetecting = true
    const startedAt = Date.now()

    try {
      const defs = this.getDefinitions()
      if (this.hasElectronToolchainApi()) {
        const api = window.electronAPI!.toolchain!
        const results = await api.detectAll(defs, {
          forceRefresh: force,
          customPaths: this.customPaths,
        })
        const normalized = results.map((res) => ({ ...res, source: 'live' as const }))
        for (const res of normalized) {
          this.detectedResults.set(res.id, res)
        }
        this.hasLiveScanCompleted = true
        const diagnostics = api.getPathDiagnostics
          ? await api.getPathDiagnostics(false).catch(() => null)
          : null
        this.lastScanMeta = {
          scanTimeMs: Date.now() - startedAt,
          completedAt: Date.now(),
          diagnostics,
        }
        this.reconcileNotifications(normalized, force)
      } else {
        for (const def of defs) {
          if (!this.detectedResults.has(def.id)) {
            this.detectedResults.set(def.id, {
              id: def.id,
              name: def.name,
              language: def.language,
              found: false,
              downloadUrl: def.downloadUrl,
              source: 'fallback',
              lastChecked: Date.now(),
            })
          }
        }
      }

      this.notifyListeners()
    } finally {
      this.isDetecting = false
    }

    return this.getDetectedToolchains()
  }
}

export const toolchainService = ToolchainService.getInstance()

import React, { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  X,
  Cpu,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  FolderOpen,
  RotateCcw,
  Search,
  Copy,
  BellOff,
  Bell,
  Terminal,
  Sparkles,
} from 'lucide-react'
import { DetectedToolchain, ToolchainDefinition, ToolchainPathDiagnostics } from '../../../packages/sdk/types'
import { toolchainService } from '../../services/toolchainService'
import { notificationService } from '../../services/notificationService'

interface ToolchainManagerModalProps {
  isOpen: boolean
  onClose: () => void
}

type StatusFilter = 'all' | 'installed' | 'missing' | 'muted'
type ActiveTab = 'toolchains' | 'path'

export const ToolchainManagerModal: React.FC<ToolchainManagerModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [definitions, setDefinitions] = useState<ToolchainDefinition[]>(() =>
    toolchainService.getDefinitions()
  )
  const [results, setResults] = useState<DetectedToolchain[]>(() =>
    toolchainService.getDetectedToolchains()
  )
  const [customPaths, setCustomPaths] = useState<Record<string, string>>(() =>
    toolchainService.getCustomPaths()
  )
  const [diagnostics, setDiagnostics] = useState<ToolchainPathDiagnostics | null>(
    () => toolchainService.getLastScanSummary()?.diagnostics ?? null
  )
  const [scanTimeMs, setScanTimeMs] = useState<number>(
    () => toolchainService.getLastScanSummary()?.scanTimeMs ?? 0
  )
  const [activeTab, setActiveTab] = useState<ActiveTab>('toolchains')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [isScanning, setIsScanning] = useState(false)
  const [scanningId, setScanningId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [mutedTick, setMutedTick] = useState(0)

  const syncFromService = () => {
    setDefinitions(toolchainService.getDefinitions())
    setResults(toolchainService.getDetectedToolchains())
    setCustomPaths(toolchainService.getCustomPaths())
    const meta = toolchainService.getLastScanSummary()
    if (meta) {
      setScanTimeMs(meta.scanTimeMs)
      if (meta.diagnostics) setDiagnostics(meta.diagnostics)
    }
    setMutedTick((t) => t + 1)
  }

  useEffect(() => {
    if (!isOpen) return
    syncFromService()
    const unsub = toolchainService.onDidDetect(() => {
      syncFromService()
    })
    toolchainService.getPathDiagnostics(false).then((diag) => {
      if (diag) setDiagnostics(diag)
    }).catch(() => {})
    return () => {
      unsub()
    }
  }, [isOpen])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  const resultMap = useMemo(() => {
    const map = new Map<string, DetectedToolchain>()
    for (const r of results) map.set(r.id, r)
    return map
  }, [results])

  const mergedItems = useMemo(() => {
    return definitions.map((def) => {
      const detected = resultMap.get(def.id)
      const muted = toolchainService.isToolchainMuted(def.id)
      const customPath = customPaths[def.id]
      return { def, detected, muted, customPath }
    })
  }, [definitions, resultMap, customPaths, mutedTick])

  const stats = useMemo(() => {
    let installed = 0
    let missing = 0
    let muted = 0
    for (const item of mergedItems) {
      if (item.detected?.found) installed++
      else missing++
      if (item.muted) muted++
    }
    return { installed, missing, muted, total: mergedItems.length }
  }, [mergedItems])

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return mergedItems.filter(({ def, detected, muted }) => {
      if (filter === 'installed' && !detected?.found) return false
      if (filter === 'missing' && detected?.found) return false
      if (filter === 'muted' && !muted) return false

      if (q) {
        const matchName = def.name.toLowerCase().includes(q)
        const matchLang = def.language.toLowerCase().includes(q)
        const matchBins = def.binaryNames.some((b) => b.toLowerCase().includes(q))
        const matchPath = (detected?.path || '').toLowerCase().includes(q)
        if (!matchName && !matchLang && !matchBins && !matchPath) return false
      }
      return true
    })
  }, [mergedItems, filter, searchQuery])

  const handleRescanAll = async () => {
    setIsScanning(true)
    try {
      const updated = await toolchainService.forceRescanAll()
      const diag = await toolchainService.getPathDiagnostics(false)
      if (diag) setDiagnostics(diag)
      syncFromService()
      const count = updated.filter((t) => t.found).length
      notificationService.notifySuccess(
        'Toolchain Scan Complete',
        `Verified ${count} of ${updated.length} toolchains using refreshed system PATH.`,
        'Toolchain Auto-Detect'
      )
    } catch (err) {
      notificationService.notifyError('Toolchain Rescan Failed', err, 'Toolchain Auto-Detect')
    } finally {
      setIsScanning(false)
    }
  }

  const handleCheckOne = async (id: string) => {
    setScanningId(id)
    try {
      await toolchainService.detectOne(id)
      syncFromService()
    } finally {
      setScanningId(null)
    }
  }

  const handleBrowseBinary = async (id: string) => {
    setScanningId(id)
    try {
      await toolchainService.browseBinary(id)
      syncFromService()
    } finally {
      setScanningId(null)
    }
  }

  const handleClearCustomPath = async (id: string) => {
    setScanningId(id)
    try {
      await toolchainService.setCustomPath(id, null)
      syncFromService()
    } finally {
      setScanningId(null)
    }
  }

  const handleCopyPath = async (id: string, targetPath: string) => {
    try {
      await navigator.clipboard.writeText(targetPath)
      setCopiedId(id)
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500)
    } catch {
      // Ignore clipboard error
    }
  }

  const openExternal = (url: string) => {
    if (!url) return
    if (window.electronAPI?.antigravity?.openExternalUrl) {
      void window.electronAPI.antigravity.openExternalUrl(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const resolveSourceBadge = (source?: string) => {
    switch (source) {
      case 'custom':
        return 'Custom Override'
      case 'registry-path':
        return 'Registry PATH'
      case 'well-known':
        return 'Standard Install'
      case 'which':
        return 'System Lookup'
      case 'path':
      default:
        return 'PATH'
    }
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="tc-modal-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="tc-modal-shell glass-panel"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <header className="tc-modal-header">
              <div className="tc-title-group">
                <div className="tc-title-icon">
                  <Cpu size={17} />
                </div>
                <div>
                  <h2>Compiler &amp; SDK Toolchain Studio</h2>
                  <p>
                    {stats.installed} installed · {stats.missing} missing
                    {scanTimeMs > 0 ? ` · last scan ${scanTimeMs}ms` : ''}
                    {diagnostics && diagnostics.staleEntries.length > 0
                      ? ` · ${diagnostics.staleEntries.length} Windows Registry PATH entries synced`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="tc-header-actions">
                <button
                  className="tc-primary-btn"
                  onClick={handleRescanAll}
                  disabled={isScanning}
                  title="Refresh OS PATH & Registry and re-scan every compiler and SDK"
                >
                  <RefreshCw size={13} className={isScanning ? 'spin' : ''} />
                  <span>{isScanning ? 'Scanning...' : 'Refresh PATH & Re-scan'}</span>
                </button>
                <button className="tc-close-btn" onClick={onClose} title="Close (Esc)">
                  <X size={16} />
                </button>
              </div>
            </header>

            {/* Tabs & Search */}
            <div className="tc-toolbar">
              <div className="tc-view-tabs">
                <button
                  className={`tc-tab-btn ${activeTab === 'toolchains' ? 'active' : ''}`}
                  onClick={() => setActiveTab('toolchains')}
                >
                  <Sparkles size={12} />
                  <span>Compilers &amp; SDKs ({stats.total})</span>
                </button>
                <button
                  className={`tc-tab-btn ${activeTab === 'path' ? 'active' : ''}`}
                  onClick={() => setActiveTab('path')}
                >
                  <Terminal size={12} />
                  <span>
                    System PATH ({diagnostics?.mergedPathDirs.length ?? 0})
                  </span>
                </button>
              </div>

              {activeTab === 'toolchains' && (
                <div className="tc-filter-controls">
                  <div className="tc-search-wrap">
                    <Search size={12} />
                    <input
                      type="text"
                      placeholder="Filter by language, compiler, or path..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <div className="tc-pill-row">
                    {(
                      [
                        { id: 'all', label: `All (${stats.total})` },
                        { id: 'installed', label: `Installed (${stats.installed})` },
                        { id: 'missing', label: `Missing (${stats.missing})` },
                        { id: 'muted', label: `Muted (${stats.muted})` },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        className={`tc-pill ${filter === item.id ? 'active' : ''}`}
                        onClick={() => setFilter(item.id)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Body */}
            <div className="tc-body custom-scrollbar">
              {activeTab === 'toolchains' ? (
                filteredItems.length === 0 ? (
                  <div className="tc-empty">
                    <Cpu size={28} style={{ opacity: 0.35 }} />
                    <p>No toolchains match your current filter.</p>
                  </div>
                ) : (
                  <div className="tc-list">
                    {filteredItems.map(({ def, detected, muted, customPath }) => {
                      const found = Boolean(detected?.found)
                      const isRowBusy = scanningId === def.id || isScanning
                      const downloadUrl =
                        detected?.downloadUrl ||
                        def.downloadUrl ||
                        `https://www.google.com/search?q=${encodeURIComponent(def.name + ' download')}`

                      return (
                        <div key={def.id} className={`tc-row ${found ? 'found' : 'missing'}`}>
                          <div className="tc-row-main">
                            <div className="tc-row-top">
                              <span className={`tc-status-dot ${found ? 'ok' : 'warn'}`} />
                              <span className="tc-name">{def.name}</span>
                              <span className="tc-lang-badge">{def.language}</span>
                              {found && detected?.version && (
                                <span className="tc-ver-badge">v{detected.version}</span>
                              )}
                              {found && detected?.flavor && (
                                <span className="tc-flavor-badge">{detected.flavor}</span>
                              )}
                              {found && detected?.resolvedVia && (
                                <span className="tc-via-badge">
                                  {resolveSourceBadge(detected.resolvedVia)}
                                </span>
                              )}
                              {muted && <span className="tc-muted-badge">Alerts Muted</span>}
                            </div>

                            <div className="tc-row-sub">
                              {found && detected?.path ? (
                                <div className="tc-path-line">
                                  <code>{detected.path}</code>
                                  <button
                                    className="tc-mini-icon-btn"
                                    onClick={() => handleCopyPath(def.id, detected.path!)}
                                    title="Copy executable path"
                                  >
                                    <Copy size={11} />
                                    {copiedId === def.id && <span>Copied</span>}
                                  </button>
                                </div>
                              ) : (
                                <span className="tc-missing-desc">
                                  Looked for: <code>{def.binaryNames.join(', ')}</code>
                                  {customPath ? ` · Custom: ${customPath}` : ''}
                                </span>
                              )}

                              {detected?.installations && detected.installations.length > 1 && (
                                <div className="tc-variants-row">
                                  <span className="tc-variants-label">
                                    {detected.installations.length} variants found:
                                  </span>
                                  {detected.installations.map((inst) => {
                                    const isActive = inst.path === detected.path
                                    return (
                                      <button
                                        key={inst.path}
                                        className={`tc-variant-chip ${isActive ? 'active' : ''}`}
                                        disabled={isActive || isRowBusy}
                                        title={
                                          isActive
                                            ? `Active: ${inst.path}`
                                            : `Switch active ${def.name} to ${inst.path}`
                                        }
                                        onClick={async () => {
                                          setScanningId(def.id)
                                          try {
                                            await toolchainService.setCustomPath(def.id, inst.path)
                                            syncFromService()
                                          } finally {
                                            setScanningId(null)
                                          }
                                        }}
                                      >
                                        <span>
                                          {inst.flavor || inst.binaryName}
                                          {inst.version ? ` v${inst.version}` : ''}
                                        </span>
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="tc-row-actions">
                            <button
                              className="tc-act-btn"
                              onClick={() => handleBrowseBinary(def.id)}
                              disabled={isRowBusy}
                              title="Locate executable manually"
                            >
                              <FolderOpen size={12} />
                              <span>Browse</span>
                            </button>

                            {customPath && (
                              <button
                                className="tc-act-btn"
                                onClick={() => handleClearCustomPath(def.id)}
                                disabled={isRowBusy}
                                title="Clear custom path override and revert to PATH"
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}

                            <button
                              className="tc-act-btn"
                              onClick={() => handleCheckOne(def.id)}
                              disabled={isRowBusy}
                              title="Re-check this toolchain"
                            >
                              <RefreshCw size={12} className={isRowBusy ? 'spin' : ''} />
                            </button>

                            {!found && (
                              <button
                                className="tc-act-btn download"
                                onClick={() => openExternal(downloadUrl)}
                                title={`Open download page (${downloadUrl})`}
                              >
                                <span>Download</span>
                                <ExternalLink size={11} />
                              </button>
                            )}

                            <button
                              className={`tc-act-btn ${muted ? 'active-mute' : ''}`}
                              onClick={() => {
                                toolchainService.setToolchainMuted(def.id, !muted)
                                syncFromService()
                              }}
                              title={muted ? 'Unmute missing compiler startup alert' : 'Mute missing compiler startup alert'}
                            >
                              {muted ? <BellOff size={12} /> : <Bell size={12} />}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )
              ) : (
                <div className="tc-path-panel">
                  <div className="tc-path-summary">
                    <div>
                      <strong>Platform:</strong> <code>{diagnostics?.platform || 'web'}</code>
                    </div>
                    <div>
                      <strong>Inherited PATH entries:</strong>{' '}
                      <code>{diagnostics?.processPathDirs.length ?? 0}</code>
                    </div>
                    <div>
                      <strong>Registry / Supplemental synced:</strong>{' '}
                      <code>{diagnostics?.staleEntries.length ?? 0}</code>
                    </div>
                    <button
                      className="tc-act-btn"
                      onClick={async () => {
                        const fresh = await toolchainService.getPathDiagnostics(true)
                        if (fresh) setDiagnostics(fresh)
                      }}
                    >
                      <RefreshCw size={12} />
                      <span>Re-read OS PATH</span>
                    </button>
                  </div>

                  {!diagnostics || diagnostics.mergedPathDirs.length === 0 ? (
                    <div className="tc-empty">
                      <AlertTriangle size={24} style={{ color: '#FF9F0A' }} />
                      <p>System PATH diagnostics require the Electron desktop runtime.</p>
                    </div>
                  ) : (
                    <div className="tc-path-list">
                      {diagnostics.mergedPathDirs.map((dir, i) => {
                        const isSynced = diagnostics.staleEntries.includes(dir)
                        return (
                          <div key={`${dir}-${i}`} className="tc-path-entry">
                            <span className="tc-path-idx">{i + 1}</span>
                            <code className="tc-path-dir">{dir}</code>
                            {isSynced ? (
                              <span className="tc-via-badge">Registry Synced</span>
                            ) : (
                              <span className="tc-ok-pill">
                                <CheckCircle2 size={10} /> PATH
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <style>{`
              .tc-modal-overlay {
                position: fixed;
                inset: 0;
                z-index: 2600;
                background: rgba(4, 7, 15, 0.72);
                backdrop-filter: blur(10px);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 24px;
              }
              .tc-modal-shell {
                width: 920px;
                max-width: 96vw;
                height: 640px;
                max-height: 90vh;
                border-radius: 16px;
                background: rgba(14, 18, 29, 0.95);
                border: 1px solid rgba(255, 255, 255, 0.16);
                box-shadow: 0 28px 70px rgba(0, 0, 0, 0.75);
                display: flex;
                flex-direction: column;
                overflow: hidden;
                color: #E2E8F0;
              }
              .tc-modal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 20px;
                border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                background: rgba(255, 255, 255, 0.02);
              }
              .tc-title-group {
                display: flex;
                align-items: center;
                gap: 12px;
              }
              .tc-title-icon {
                width: 36px;
                height: 36px;
                border-radius: 10px;
                background: linear-gradient(135deg, rgba(0, 240, 255, 0.18), rgba(10, 132, 255, 0.22));
                border: 1px solid rgba(100, 210, 255, 0.35);
                color: #64D2FF;
                display: flex;
                align-items: center;
                justify-content: center;
              }
              .tc-title-group h2 {
                margin: 0;
                font-size: 15px;
                font-weight: 700;
                color: #F8FAFC;
              }
              .tc-title-group p {
                margin: 2px 0 0;
                font-size: 11.5px;
                color: #94A3B8;
              }
              .tc-header-actions {
                display: flex;
                align-items: center;
                gap: 10px;
              }
              .tc-primary-btn {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 7px 12px;
                border-radius: 8px;
                border: none;
                background: linear-gradient(135deg, #0A84FF, #5E5CE6);
                color: #FFF;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
              }
              .tc-primary-btn:disabled {
                opacity: 0.6;
                cursor: default;
              }
              .tc-close-btn {
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.1);
                color: #CBD5E1;
                width: 30px;
                height: 30px;
                border-radius: 8px;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
              }
              .tc-close-btn:hover {
                background: rgba(255, 255, 255, 0.14);
                color: #FFF;
              }
              .tc-toolbar {
                padding: 12px 20px;
                border-bottom: 1px solid rgba(255, 255, 255, 0.07);
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
              }
              .tc-view-tabs {
                display: flex;
                gap: 6px;
              }
              .tc-tab-btn {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 5px 10px;
                border-radius: 7px;
                border: 1px solid rgba(255, 255, 255, 0.1);
                background: rgba(255, 255, 255, 0.04);
                color: #94A3B8;
                font-size: 11.5px;
                font-weight: 600;
                cursor: pointer;
              }
              .tc-tab-btn.active {
                background: rgba(10, 132, 255, 0.22);
                border-color: rgba(100, 210, 255, 0.45);
                color: #F8FAFC;
              }
              .tc-filter-controls {
                display: flex;
                align-items: center;
                gap: 10px;
                flex-wrap: wrap;
              }
              .tc-search-wrap {
                display: flex;
                align-items: center;
                gap: 6px;
                background: rgba(0, 0, 0, 0.35);
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 7px;
                padding: 4px 9px;
                color: #64748B;
              }
              .tc-search-wrap input {
                background: transparent;
                border: none;
                outline: none;
                color: #F1F5F9;
                font-size: 11.5px;
                width: 210px;
              }
              .tc-pill-row {
                display: flex;
                gap: 4px;
              }
              .tc-pill {
                padding: 4px 8px;
                border-radius: 6px;
                border: 1px solid rgba(255, 255, 255, 0.08);
                background: rgba(255, 255, 255, 0.03);
                color: #94A3B8;
                font-size: 11px;
                cursor: pointer;
              }
              .tc-pill.active {
                background: rgba(255, 255, 255, 0.14);
                color: #FFF;
                border-color: rgba(255, 255, 255, 0.25);
              }
              .tc-body {
                flex: 1;
                overflow-y: auto;
                padding: 14px 20px;
              }
              .tc-list {
                display: flex;
                flex-direction: column;
                gap: 8px;
              }
              .tc-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 10px 14px;
                border-radius: 10px;
                background: rgba(255, 255, 255, 0.035);
                border: 1px solid rgba(255, 255, 255, 0.08);
              }
              .tc-row.found {
                border-left: 3px solid #30D158;
              }
              .tc-row.missing {
                border-left: 3px solid #FF9F0A;
              }
              .tc-row-main {
                flex: 1;
                min-width: 0;
              }
              .tc-row-top {
                display: flex;
                align-items: center;
                gap: 7px;
                flex-wrap: wrap;
              }
              .tc-status-dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
              }
              .tc-status-dot.ok { background: #30D158; box-shadow: 0 0 8px rgba(48, 209, 88, 0.65); }
              .tc-status-dot.warn { background: #FF9F0A; }
              .tc-name {
                font-size: 12.5px;
                font-weight: 600;
                color: #F8FAFC;
              }
              .tc-lang-badge, .tc-ver-badge, .tc-flavor-badge, .tc-via-badge, .tc-muted-badge {
                font-size: 10px;
                padding: 1px 6px;
                border-radius: 999px;
                font-family: var(--font-mono, monospace);
              }
              .tc-lang-badge {
                background: rgba(255, 255, 255, 0.08);
                color: #CBD5E1;
              }
              .tc-ver-badge {
                background: rgba(48, 209, 88, 0.16);
                border: 1px solid rgba(48, 209, 88, 0.35);
                color: #4ADE80;
              }
              .tc-flavor-badge {
                background: rgba(191, 90, 242, 0.16);
                border: 1px solid rgba(191, 90, 242, 0.35);
                color: #E9D5FF;
              }
              .tc-via-badge {
                background: rgba(10, 132, 255, 0.18);
                border: 1px solid rgba(100, 210, 255, 0.3);
                color: #7DD3FC;
              }
              .tc-muted-badge {
                background: rgba(255, 159, 10, 0.16);
                border: 1px solid rgba(255, 159, 10, 0.35);
                color: #FCD34D;
              }
              .tc-row-sub {
                margin-top: 4px;
                font-size: 11px;
                color: #94A3B8;
              }
              .tc-path-line {
                display: flex;
                align-items: center;
                gap: 6px;
              }
              .tc-path-line code, .tc-missing-desc code {
                font-family: var(--font-mono, monospace);
                font-size: 10.5px;
                color: #CBD5E1;
                word-break: break-all;
              }
              .tc-mini-icon-btn {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                padding: 1px 5px;
                border-radius: 4px;
                border: 1px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.06);
                color: #CBD5E1;
                font-size: 10px;
                cursor: pointer;
              }
              .tc-variants-row {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 5px;
                margin-top: 6px;
              }
              .tc-variants-label {
                font-size: 10px;
                color: #64748B;
              }
              .tc-variant-chip {
                font-size: 10px;
                padding: 2px 7px;
                border-radius: 5px;
                border: 1px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.04);
                color: #CBD5E1;
                cursor: pointer;
              }
              .tc-variant-chip:hover:not(:disabled) {
                background: rgba(10, 132, 255, 0.2);
                border-color: rgba(100, 210, 255, 0.4);
                color: #FFF;
              }
              .tc-variant-chip.active {
                background: rgba(48, 209, 88, 0.16);
                border-color: rgba(48, 209, 88, 0.45);
                color: #4ADE80;
                cursor: default;
              }
              .tc-row-actions {
                display: flex;
                align-items: center;
                gap: 5px;
                flex-shrink: 0;
              }
              .tc-act-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 5px 8px;
                border-radius: 6px;
                border: 1px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.06);
                color: #E2E8F0;
                font-size: 11px;
                font-weight: 500;
                cursor: pointer;
              }
              .tc-act-btn:hover:not(:disabled) {
                background: rgba(255, 255, 255, 0.14);
                color: #FFF;
              }
              .tc-act-btn.download {
                background: linear-gradient(135deg, rgba(10, 132, 255, 0.85), rgba(94, 92, 230, 0.85));
                border-color: rgba(100, 210, 255, 0.45);
                color: #FFF;
              }
              .tc-act-btn.active-mute {
                border-color: rgba(255, 159, 10, 0.45);
                color: #FCD34D;
              }
              .tc-empty {
                height: 240px;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 8px;
                color: #94A3B8;
                font-size: 12.5px;
              }
              .tc-path-panel {
                display: flex;
                flex-direction: column;
                gap: 12px;
              }
              .tc-path-summary {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 10px 14px;
                border-radius: 10px;
                background: rgba(255, 255, 255, 0.04);
                border: 1px solid rgba(255, 255, 255, 0.08);
                font-size: 11.5px;
              }
              .tc-path-list {
                display: flex;
                flex-direction: column;
                gap: 5px;
              }
              .tc-path-entry {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 7px 10px;
                border-radius: 7px;
                background: rgba(255, 255, 255, 0.025);
                border: 1px solid rgba(255, 255, 255, 0.06);
              }
              .tc-path-idx {
                width: 24px;
                font-size: 10px;
                color: #64748B;
                text-align: right;
                font-family: var(--font-mono, monospace);
              }
              .tc-path-dir {
                flex: 1;
                font-size: 11px;
                font-family: var(--font-mono, monospace);
                color: #E2E8F0;
                word-break: break-all;
              }
              .tc-ok-pill {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                font-size: 10px;
                color: #4ADE80;
              }
              .spin {
                animation: tc-spin 0.9s linear infinite;
              }
              @keyframes tc-spin {
                from { transform: rotate(0deg); }
                to { transform: rotate(360deg); }
              }
            `}</style>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

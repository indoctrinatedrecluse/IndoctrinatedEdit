import React, { useState, useMemo } from 'react'
import {
  Server,
  Play,
  Square,
  Plus,
  Send,
  Trash2,
  Copy,
  Check,
  Zap,
  Upload,
  Download,
  CopyPlus,
  RotateCcw,
  Terminal,
} from 'lucide-react'
import {
  mockLabService,
  MockEndpoint,
  MockTrafficLog,
  HttpMethod,
} from '../../services/mockLabService'
import './MockLabView.css'

const SAMPLE_OPENAPI_JSON = JSON.stringify(
  {
    openapi: '3.0.3',
    info: { title: 'Sample Store API', version: '1.0.0' },
    paths: {
      '/api/v1/products': {
        get: {
          summary: 'List Products',
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  example: { items: [{ id: '{{$uuid}}', name: 'Pro Keyboard', price: '{{faker.price}}' }] },
                },
              },
            },
          },
        },
      },
      '/api/v1/products/{id}': {
        get: {
          summary: 'Get Product by ID',
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  example: { id: '{{req.params.id}}', fetchedAt: '{{timestamp}}' },
                },
              },
            },
          },
        },
      },
    },
  },
  null,
  2
)

const QUICK_TOKENS = [
  '{{req.params.id}}',
  '{{req.query.q}}',
  '{{req.body.name}}',
  '{{$uuid}}',
  '{{faker.name}}',
  '{{faker.email}}',
  '{{timestamp}}',
]

export const MockLabView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'endpoints' | 'traffic' | 'runner'>('endpoints')
  const [isServerOn, setIsServerOn] = useState<boolean>(() => mockLabService.isRunning())
  const [selectedEndpoint, setSelectedEndpoint] = useState<MockEndpoint | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [routeSearch, setRouteSearch] = useState<string>('')
  const [trafficSearch, setTrafficSearch] = useState<string>('')

  // Request Runner Test State
  const [runnerMethod, setRunnerMethod] = useState<HttpMethod>('GET')
  const [runnerPath, setRunnerPath] = useState<string>('/api/v1/users')
  const [runnerHeadersText, setRunnerHeadersText] = useState<string>('{}')
  const [showRunnerHeaders, setShowRunnerHeaders] = useState<boolean>(false)
  const [runnerResult, setRunnerResult] = useState<{
    statusCode: number
    headers: Record<string, string>
    body: string
    durationMs: number
  } | null>(null)
  const [isTesting, setIsTesting] = useState<boolean>(false)

  // Add Endpoint Modal
  const [showAddModal, setShowAddModal] = useState<boolean>(false)
  const [newName, setNewName] = useState<string>('Custom Route')
  const [newMethod, setNewMethod] = useState<HttpMethod>('GET')
  const [newPath, setNewPath] = useState<string>('/api/v1/items')
  const [newStatus, setNewStatus] = useState<string>('200')
  const [newDelay, setNewDelay] = useState<string>('100')
  const [newContentType, setNewContentType] = useState<MockEndpoint['contentType']>('application/json')
  const [newBody, setNewBody] = useState<string>('{\n  "status": "ok"\n}')

  // OpenAPI Import / Code Export Modal
  const [showImportModal, setShowImportModal] = useState<boolean>(false)
  const [openApiDraft, setOpenApiDraft] = useState<string>(SAMPLE_OPENAPI_JSON)
  const [importFeedback, setImportFeedback] = useState<string | null>(null)

  const [portInput, setPortInput] = useState<string>(() => String(mockLabService.getPort()))
  const [serverError, setServerError] = useState<string | null>(null)
  const [runnerBody, setRunnerBody] = useState<string>('')
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null)
  const [headersDraft, setHeadersDraft] = useState<string>('')
  const [headersJsonError, setHeadersJsonError] = useState<string | null>(null)
  const [revision, setRevision] = useState<number>(0)

  React.useEffect(() => {
    if (selectedEndpoint) {
      setHeadersDraft(JSON.stringify(selectedEndpoint.headers || {}, null, 2))
      setHeadersJsonError(null)
    }
  }, [selectedEndpoint?.id])

  React.useEffect(() => {
    mockLabService.initElectronSync()
    const unsub = mockLabService.subscribe(() => {
      setIsServerOn(mockLabService.isRunning())
      setPortInput(String(mockLabService.getPort()))
      setServerError(mockLabService.getLastError())
      setRevision((r) => r + 1)
    })
    return unsub
  }, [])

  const endpoints = useMemo(() => {
    const all = mockLabService.getEndpoints()
    const q = routeSearch.trim().toLowerCase()
    if (!q) return all
    return all.filter(
      (ep) =>
        ep.path.toLowerCase().includes(q) ||
        ep.method.toLowerCase().includes(q) ||
        ep.name.toLowerCase().includes(q)
    )
  }, [revision, routeSearch])

  const trafficLogs = useMemo(() => {
    const all = mockLabService.getTrafficLogs()
    const q = trafficSearch.trim().toLowerCase()
    if (!q) return all
    return all.filter(
      (l) =>
        l.url.toLowerCase().includes(q) ||
        l.method.toLowerCase().includes(q) ||
        String(l.statusCode).includes(q)
    )
  }, [revision, trafficSearch])

  const parseRunnerHeaders = (): Record<string, string> | undefined => {
    try {
      const parsed = JSON.parse(runnerHeadersText || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]))
      }
    } catch {
      // ignore invalid runner headers draft
    }
    return undefined
  }

  const handleToggleServer = async () => {
    try {
      const res = await mockLabService.toggleServerAsync()
      setIsServerOn(res.running)
      setServerError(res.error || null)
    } catch (err: any) {
      setServerError(err?.message || 'Failed to toggle mock server')
    }
  }

  const handleTestRequest = async () => {
    setIsTesting(true)
    try {
      const res = await mockLabService.sendLiveOrSimulatedRequest(
        runnerMethod,
        runnerPath,
        runnerBody.trim() || undefined,
        parseRunnerHeaders()
      )
      setRunnerResult(res)
    } catch (err: any) {
      setServerError(err?.message || 'Mock request execution failed')
    } finally {
      setIsTesting(false)
    }
  }

  const handleAddEndpoint = () => {
    const parsedStatus = parseInt(newStatus, 10)
    const parsedDelay = parseInt(newDelay, 10)
    const created = mockLabService.addEndpoint({
      name: newName.trim() || `${newMethod} ${newPath}`,
      method: newMethod,
      path: newPath.startsWith('/') ? newPath : `/${newPath}`,
      statusCode: Number.isFinite(parsedStatus) ? parsedStatus : 200,
      delayMs: Number.isFinite(parsedDelay) ? Math.max(0, parsedDelay) : 0,
      headers: { 'Content-Type': newContentType, 'Access-Control-Allow-Origin': '*' },
      responseBody: newBody,
      contentType: newContentType,
      isEnabled: true,
    })
    setSelectedEndpoint(created)
    setShowAddModal(false)
  }

  const handleDeleteEndpoint = (id: string) => {
    mockLabService.deleteEndpoint(id)
    if (selectedEndpoint?.id === id) {
      setSelectedEndpoint(null)
    }
  }

  const handleDuplicateEndpoint = (id: string) => {
    const dup = mockLabService.duplicateEndpoint(id)
    if (dup) setSelectedEndpoint(dup)
  }

  const handlePromoteTraffic = (log: MockTrafficLog) => {
    const created = mockLabService.promoteTrafficToRoute(log)
    setSelectedEndpoint(created)
    setActiveTab('endpoints')
  }

  const handleReplayTraffic = (log: MockTrafficLog) => {
    setRunnerMethod(log.method)
    setRunnerPath(log.url)
    setRunnerBody(log.requestBody || '')
    setRunnerHeadersText(JSON.stringify(log.requestHeaders || {}, null, 2))
    setActiveTab('runner')
  }

  const handleImportOpenApi = () => {
    const res = mockLabService.importOpenApiSpec(openApiDraft)
    if (res.error) {
      setImportFeedback(`Error: ${res.error}`)
    } else {
      setImportFeedback(`Imported ${res.imported} mock route(s) from OpenAPI spec!`)
      setRevision((r) => r + 1)
    }
  }

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1800)
  }

  return (
    <div className="mocklab-root">
      {/* Top Header & Server Power Bar */}
      <div className="mocklab-header-bar">
        <div className="header-left">
          <Server size={14} className="accent-icon" />
          <span className="title-text">MockLab API Server</span>
          <span className={`status-pill ${isServerOn ? 'online' : 'offline'}`}>
            {isServerOn ? `PORT ${portInput} ONLINE` : 'OFFLINE'}
          </span>
        </div>
        <div className="header-right" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="number"
            value={portInput}
            onChange={(e) => setPortInput(e.target.value)}
            onBlur={() => {
              const p = parseInt(portInput, 10)
              const valid = Number.isFinite(p) && p > 0 && p <= 65535 ? p : 4040
              setPortInput(String(valid))
              void mockLabService.setPortAsync(valid).catch((err: any) => {
                setServerError(err?.message || 'Failed to switch server port')
              })
            }}
            title="Server Port"
            style={{ width: 58, padding: '2px 5px', fontSize: 11, borderRadius: 4, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', color: '#E2E8F0' }}
          />
          <button
            className={`server-toggle-btn glass-interactive ${isServerOn ? 'stop' : 'start'}`}
            onClick={() => void handleToggleServer()}
          >
            {isServerOn ? <Square size={11} fill="#FF453A" /> : <Play size={11} fill="#30D158" />}
            <span>{isServerOn ? 'Stop' : 'Start'}</span>
          </button>
        </div>
      </div>
      {serverError && (
        <div style={{ padding: '4px 12px', fontSize: 11, color: '#FF453A', background: 'rgba(255,69,58,0.12)' }}>
          {serverError}
        </div>
      )}

      {/* Sub-Nav Tabs */}
      <div
        className="mocklab-nav-bar"
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'endpoints' ? 'active' : ''}`}
          onClick={() => setActiveTab('endpoints')}
        >
          <Server size={12} />
          <span>Routes ({endpoints.length})</span>
        </button>

        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'runner' ? 'active' : ''}`}
          onClick={() => setActiveTab('runner')}
        >
          <Send size={12} />
          <span>Test Client</span>
        </button>

        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'traffic' ? 'active' : ''}`}
          onClick={() => setActiveTab('traffic')}
        >
          <Zap size={12} />
          <span>Traffic Logs ({trafficLogs.length})</span>
        </button>
      </div>

      {/* Endpoints Route Builder View */}
      {activeTab === 'endpoints' && (
        <div className="endpoints-layout">
          <div className="endpoints-list-col">
            <div className="list-toolbar">
              <span className="toolbar-label">Mock Routes</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  className="add-route-btn glass-interactive"
                  onClick={() => {
                    setImportFeedback(null)
                    setShowImportModal(true)
                  }}
                  title="Import OpenAPI / Export Spec & Express Code"
                >
                  <Upload size={11} />
                </button>
                <button
                  className="add-route-btn glass-interactive"
                  onClick={() => setShowAddModal(true)}
                  title="Create New Endpoint"
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
            <div style={{ padding: '4px 6px' }}>
              <input
                type="text"
                value={routeSearch}
                onChange={(e) => setRouteSearch(e.target.value)}
                placeholder="Filter routes..."
                className="ml-search-input"
              />
            </div>

            <div className="routes-list">
              {endpoints.map((ep) => {
                const isSelected = selectedEndpoint?.id === ep.id
                return (
                  <div
                    key={ep.id}
                    className={`route-card glass-interactive ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedEndpoint(ep)}
                  >
                    <div className="route-top">
                      <span className={`method-badge ${ep.method.toLowerCase()}`}>{ep.method}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {Boolean(ep.errorRatePercent && ep.errorRatePercent > 0) && (
                          <span className="status-tag code-5xx" title={`Chaos ${ep.errorRatePercent}% fault rate`}>
                            {ep.errorRatePercent}%
                          </span>
                        )}
                        <span className={`status-tag code-${Math.floor(ep.statusCode / 100)}xx`}>
                          {ep.statusCode}
                        </span>
                      </div>
                    </div>
                    <div className="route-path" title={ep.path}>
                      {ep.path}
                    </div>
                    <div className="route-footer">
                      <span>
                        {ep.delayMs}ms{ep.latencyJitterMs ? `±${ep.latencyJitterMs}` : ''}
                      </span>
                      <span>{ep.callCount} calls</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="endpoint-detail-col">
            {selectedEndpoint ? (
              <div className="detail-pane">
                <div className="detail-head">
                  <div className="detail-title-group">
                    <span className={`method-badge ${selectedEndpoint.method.toLowerCase()}`}>
                      {selectedEndpoint.method}
                    </span>
                    <span className="path-text" title={selectedEndpoint.path}>
                      {selectedEndpoint.path}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#CBD5E1', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={selectedEndpoint.isEnabled}
                        onChange={(e) => {
                          const enabled = e.target.checked
                          mockLabService.updateEndpoint(selectedEndpoint.id, { isEnabled: enabled })
                          setSelectedEndpoint({ ...selectedEndpoint, isEnabled: enabled })
                        }}
                      />
                      <span>{selectedEndpoint.isEnabled ? 'On' : 'Off'}</span>
                    </label>
                    <button
                      className="ml-mini-btn glass-interactive"
                      onClick={() => handleDuplicateEndpoint(selectedEndpoint.id)}
                      title="Duplicate Route"
                    >
                      <CopyPlus size={11} />
                    </button>
                    <button
                      className="del-btn glass-interactive"
                      onClick={() => handleDeleteEndpoint(selectedEndpoint.id)}
                      title="Delete Route"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <div className="detail-form">
                  <div className="ml-two-col">
                    <div className="form-row">
                      <label>Route Name</label>
                      <input
                        type="text"
                        value={selectedEndpoint.name}
                        onChange={(e) => {
                          const name = e.target.value
                          mockLabService.updateEndpoint(selectedEndpoint.id, { name })
                          setSelectedEndpoint({ ...selectedEndpoint, name })
                        }}
                        className="form-input"
                      />
                    </div>
                    <div className="form-row">
                      <label>HTTP Method</label>
                      <select
                        value={selectedEndpoint.method}
                        onChange={(e) => {
                          const method = e.target.value as HttpMethod
                          mockLabService.updateEndpoint(selectedEndpoint.id, { method })
                          setSelectedEndpoint({ ...selectedEndpoint, method })
                        }}
                        className="form-input"
                      >
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="PATCH">PATCH</option>
                        <option value="DELETE">DELETE</option>
                      </select>
                    </div>
                  </div>

                  <div className="form-row">
                    <label>Route Path Pattern (supports `:param`)</label>
                    <input
                      type="text"
                      value={selectedEndpoint.path}
                      onChange={(e) => {
                        const path = e.target.value
                        mockLabService.updateEndpoint(selectedEndpoint.id, { path })
                        setSelectedEndpoint({ ...selectedEndpoint, path })
                      }}
                      className="form-input"
                    />
                  </div>

                  <div className="ml-two-col">
                    <div className="form-row">
                      <label>HTTP Status</label>
                      <input
                        type="number"
                        value={selectedEndpoint.statusCode}
                        onChange={(e) => {
                          const raw = e.target.value
                          const val = raw === '' ? 200 : Number(raw)
                          mockLabService.updateEndpoint(selectedEndpoint.id, { statusCode: val })
                          setSelectedEndpoint({ ...selectedEndpoint, statusCode: val })
                        }}
                        className="form-input"
                      />
                    </div>
                    <div className="form-row">
                      <label>Content-Type</label>
                      <select
                        value={selectedEndpoint.contentType}
                        onChange={(e) => {
                          const ct = e.target.value as MockEndpoint['contentType']
                          const nextHeaders = { ...(selectedEndpoint.headers || {}), 'Content-Type': ct }
                          mockLabService.updateEndpoint(selectedEndpoint.id, { contentType: ct, headers: nextHeaders })
                          setSelectedEndpoint({ ...selectedEndpoint, contentType: ct, headers: nextHeaders })
                          setHeadersDraft(JSON.stringify(nextHeaders, null, 2))
                        }}
                        className="form-input"
                      >
                        <option value="application/json">application/json</option>
                        <option value="text/plain">text/plain</option>
                        <option value="text/html">text/html</option>
                        <option value="application/xml">application/xml</option>
                      </select>
                    </div>
                  </div>

                  {/* Delay + Chaos Fault Injection Controls */}
                  <div className="ml-two-col">
                    <div className="form-row">
                      <label>Delay (ms)</label>
                      <input
                        type="number"
                        min={0}
                        value={selectedEndpoint.delayMs}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value) || 0)
                          mockLabService.updateEndpoint(selectedEndpoint.id, { delayMs: val })
                          setSelectedEndpoint({ ...selectedEndpoint, delayMs: val })
                        }}
                        className="form-input"
                      />
                    </div>
                    <div className="form-row">
                      <label>Latency Jitter (ms)</label>
                      <input
                        type="number"
                        min={0}
                        value={selectedEndpoint.latencyJitterMs ?? 0}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value) || 0)
                          mockLabService.updateEndpoint(selectedEndpoint.id, { latencyJitterMs: val })
                          setSelectedEndpoint({ ...selectedEndpoint, latencyJitterMs: val })
                        }}
                        className="form-input"
                      />
                    </div>
                  </div>

                  <div className="ml-two-col">
                    <div className="form-row">
                      <label>Chaos Fault Injection (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={selectedEndpoint.errorRatePercent ?? 0}
                        onChange={(e) => {
                          const val = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                          mockLabService.updateEndpoint(selectedEndpoint.id, { errorRatePercent: val })
                          setSelectedEndpoint({ ...selectedEndpoint, errorRatePercent: val })
                        }}
                        className="form-input"
                      />
                    </div>
                    <div className="form-row">
                      <label>Chaos Fault Status Code</label>
                      <input
                        type="number"
                        min={400}
                        max={599}
                        value={selectedEndpoint.errorStatusCode ?? 503}
                        onChange={(e) => {
                          const val = Math.max(400, Math.min(599, Number(e.target.value) || 503))
                          mockLabService.updateEndpoint(selectedEndpoint.id, { errorStatusCode: val })
                          setSelectedEndpoint({ ...selectedEndpoint, errorStatusCode: val })
                        }}
                        className="form-input"
                      />
                    </div>
                  </div>

                  <div className="form-row full">
                    <label>Custom Response Headers (JSON)</label>
                    <textarea
                      value={headersDraft}
                      onChange={(e) => {
                        const raw = e.target.value
                        setHeadersDraft(raw)
                        try {
                          const parsed = JSON.parse(raw)
                          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            const cleaned = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]))
                            mockLabService.updateEndpoint(selectedEndpoint.id, { headers: cleaned })
                            setSelectedEndpoint({ ...selectedEndpoint, headers: cleaned })
                            setHeadersJsonError(null)
                          } else {
                            setHeadersJsonError('Headers must be a JSON object')
                          }
                        } catch (err: any) {
                          setHeadersJsonError(err?.message || 'Invalid JSON')
                        }
                      }}
                      rows={3}
                      className="body-textarea"
                      spellCheck={false}
                    />
                    {headersJsonError && (
                      <div style={{ fontSize: 10, color: '#FB7185', marginTop: 2 }}>{headersJsonError}</div>
                    )}
                  </div>

                  <div className="form-row full">
                    <div className="body-header">
                      <label>Dynamic Response Template</label>
                      <button
                        className="copy-btn glass-interactive"
                        onClick={() => copyToClipboard(selectedEndpoint.responseBody, 'ep_body')}
                      >
                        {copiedKey === 'ep_body' ? <Check size={11} /> : <Copy size={11} />}
                        <span>Copy</span>
                      </button>
                    </div>
                    <div className="ml-token-strip">
                      {QUICK_TOKENS.map((tok) => (
                        <button
                          key={tok}
                          type="button"
                          className="ml-token-pill glass-interactive"
                          title={`Append ${tok} to template`}
                          onClick={() => {
                            const nextBody = `${selectedEndpoint.responseBody}${selectedEndpoint.responseBody.endsWith('\n') ? '' : '\n'}${tok}`
                            mockLabService.updateEndpoint(selectedEndpoint.id, { responseBody: nextBody })
                            setSelectedEndpoint({ ...selectedEndpoint, responseBody: nextBody })
                          }}
                        >
                          {tok}
                        </button>
                      ))}
                    </div>
                    <textarea
                      value={selectedEndpoint.responseBody}
                      onChange={(e) => {
                        mockLabService.updateEndpoint(selectedEndpoint.id, { responseBody: e.target.value })
                        setSelectedEndpoint({ ...selectedEndpoint, responseBody: e.target.value })
                      }}
                      rows={7}
                      className="body-textarea"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="empty-state">Select a mock endpoint on the left to configure response template, latency jitter, or fault injection</div>
            )}
          </div>
        </div>
      )}

      {/* Test Client Runner View */}
      {activeTab === 'runner' && (
        <div className="runner-layout">
          <div className="runner-bar glass-panel">
            <select
              value={runnerMethod}
              onChange={(e) => setRunnerMethod(e.target.value as HttpMethod)}
              className="runner-select"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
              <option value="DELETE">DELETE</option>
            </select>
            <input
              type="text"
              value={runnerPath}
              onChange={(e) => setRunnerPath(e.target.value)}
              placeholder="/api/v1/users..."
              className="runner-input"
            />
            <button
              type="button"
              className="ml-mini-btn glass-interactive"
              onClick={() => setShowRunnerHeaders((v) => !v)}
              title="Toggle Request Headers JSON"
            >
              Hdrs
            </button>
            <button
              className="runner-send-btn glass-interactive"
              onClick={handleTestRequest}
              disabled={isTesting}
            >
              <Send size={11} />
              <span>{isTesting ? 'Sending...' : 'Send'}</span>
            </button>
          </div>

          {showRunnerHeaders && (
            <div>
              <textarea
                value={runnerHeadersText}
                onChange={(e) => setRunnerHeadersText(e.target.value)}
                placeholder='Request headers JSON (e.g. {"Authorization": "Bearer ..."})'
                rows={2}
                className="body-textarea"
                style={{ width: '100%' }}
              />
            </div>
          )}

          {(['POST', 'PUT', 'PATCH'] as HttpMethod[]).includes(runnerMethod) && (
            <div style={{ padding: '0 0 8px 0' }}>
              <textarea
                value={runnerBody}
                onChange={(e) => setRunnerBody(e.target.value)}
                placeholder='Optional JSON request body (e.g. {"name": "Alice"})'
                rows={3}
                className="body-textarea"
                style={{ width: '100%' }}
              />
            </div>
          )}

          <div className="runner-response-area">
            {runnerResult ? (
              <div className="response-box glass-panel">
                <div className="response-meta" style={{ justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className={`status-badge code-${Math.floor(runnerResult.statusCode / 100)}xx`}>
                      {runnerResult.statusCode}
                    </span>
                    <span className="timing-text">{runnerResult.durationMs}ms latency</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="ml-mini-btn glass-interactive"
                      onClick={() => {
                        copyToClipboard(
                          mockLabService.toCurlCommand(runnerMethod, runnerPath, parseRunnerHeaders(), runnerBody),
                          'runner_curl'
                        )
                      }}
                    >
                      {copiedKey === 'runner_curl' ? <Check size={10} /> : <Terminal size={10} />}
                      <span>{copiedKey === 'runner_curl' ? 'Copied cURL' : 'cURL'}</span>
                    </button>
                    <button
                      type="button"
                      className="ml-mini-btn glass-interactive"
                      onClick={() => copyToClipboard(runnerResult.body, 'runner_body')}
                    >
                      {copiedKey === 'runner_body' ? <Check size={10} /> : <Copy size={10} />}
                      <span>Copy</span>
                    </button>
                  </div>
                </div>
                {runnerResult.headers && Object.keys(runnerResult.headers).length > 0 && (
                  <pre className="response-body" style={{ maxHeight: 75, opacity: 0.85, marginBottom: 6 }}>
                    <code>{JSON.stringify(runnerResult.headers, null, 2)}</code>
                  </pre>
                )}
                <pre className="response-body">
                  <code>{runnerResult.body}</code>
                </pre>
              </div>
            ) : (
              <div className="empty-state">Hit Send above to trigger live or simulated request against MockLab router</div>
            )}
          </div>
        </div>
      )}

      {/* Traffic Logs View */}
      {activeTab === 'traffic' && (
        <div className="traffic-layout">
          <div className="traffic-toolbar">
            <span>Incoming Traffic ({trafficLogs.length})</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                className="ml-mini-btn glass-interactive"
                onClick={() => copyToClipboard(mockLabService.exportTrafficAsHar(), 'export_har')}
                title="Copy traffic logs as HAR 1.2 JSON"
              >
                {copiedKey === 'export_har' ? <Check size={10} /> : <Download size={10} />}
                <span>{copiedKey === 'export_har' ? 'Copied HAR' : 'Export HAR'}</span>
              </button>
              <button
                className="clear-btn glass-interactive"
                onClick={() => mockLabService.clearTrafficLogs()}
              >
                Clear Logs
              </button>
            </div>
          </div>

          <div style={{ padding: '4px 10px' }}>
            <input
              type="text"
              value={trafficSearch}
              onChange={(e) => setTrafficSearch(e.target.value)}
              placeholder="Filter traffic by URL, method, or status..."
              className="ml-search-input"
            />
          </div>

          <div className="traffic-feed">
            {trafficLogs.map((log) => {
              const isExpanded = expandedLogId === log.id
              return (
                <div
                  key={log.id}
                  className="traffic-card glass-panel"
                  onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                  style={{ cursor: 'pointer' }}
                  title="Click to inspect request/response headers & body"
                >
                  <div className="traffic-top">
                    <span className={`method-badge ${log.method.toLowerCase()}`}>{log.method}</span>
                    <span className="url-text">{log.url}</span>
                    <span className={`status-badge code-${Math.floor(log.statusCode / 100)}xx`}>
                      {log.statusCode}
                    </span>
                  </div>
                  <div className="traffic-bottom">
                    <span>{log.durationMs}ms duration</span>
                    <span>{log.timestamp}</span>
                  </div>
                  {isExpanded && (
                    <div
                      style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: 11 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        <button
                          type="button"
                          className="ml-mini-btn glass-interactive"
                          onClick={() => handleReplayTraffic(log)}
                        >
                          <RotateCcw size={10} />
                          <span>Replay in Client</span>
                        </button>
                        <button
                          type="button"
                          className="ml-mini-btn glass-interactive"
                          onClick={() => handlePromoteTraffic(log)}
                        >
                          <Plus size={10} />
                          <span>Save as Mock Route</span>
                        </button>
                        <button
                          type="button"
                          className="ml-mini-btn glass-interactive"
                          onClick={() =>
                            copyToClipboard(
                              mockLabService.toCurlCommand(log.method, log.url, log.requestHeaders, log.requestBody),
                              `curl_${log.id}`
                            )
                          }
                        >
                          {copiedKey === `curl_${log.id}` ? <Check size={10} /> : <Terminal size={10} />}
                          <span>{copiedKey === `curl_${log.id}` ? 'Copied cURL' : 'Copy cURL'}</span>
                        </button>
                      </div>
                      {log.requestHeaders && Object.keys(log.requestHeaders).length > 0 && (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ color: '#94A3B8', fontWeight: 600, marginBottom: 2 }}>Request Headers</div>
                          <pre className="response-body" style={{ margin: 0, maxHeight: 90 }}>
                            <code>{JSON.stringify(log.requestHeaders, null, 2)}</code>
                          </pre>
                        </div>
                      )}
                      {log.requestBody && (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ color: '#94A3B8', fontWeight: 600, marginBottom: 2 }}>Request Body</div>
                          <pre className="response-body" style={{ margin: 0, maxHeight: 110 }}>
                            <code>{log.requestBody}</code>
                          </pre>
                        </div>
                      )}
                      <div>
                        <div style={{ color: '#94A3B8', fontWeight: 600, marginBottom: 2 }}>Response Body</div>
                        <pre className="response-body" style={{ margin: 0, maxHeight: 140 }}>
                          <code>{log.responseBody || '(empty)'}</code>
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Add New Route Modal */}
      {showAddModal && (
        <div className="modal-backdrop">
          <div className="modal-card glass-panel">
            <div className="modal-head">Create Mock Route</div>
            <div className="form-group">
              <label>Route Name</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="input-text"
              />
            </div>
            <div className="ml-two-col">
              <div className="form-group">
                <label>Method</label>
                <select
                  value={newMethod}
                  onChange={(e) => setNewMethod(e.target.value as HttpMethod)}
                  className="input-select"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </div>
              <div className="form-group">
                <label>Content-Type</label>
                <select
                  value={newContentType}
                  onChange={(e) => setNewContentType(e.target.value as MockEndpoint['contentType'])}
                  className="input-select"
                >
                  <option value="application/json">application/json</option>
                  <option value="text/plain">text/plain</option>
                  <option value="text/html">text/html</option>
                  <option value="application/xml">application/xml</option>
                </select>
              </div>
            </div>
            <div className="form-group">
              <label>Path Pattern</label>
              <input
                type="text"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                className="input-text"
              />
            </div>
            <div className="ml-two-col">
              <div className="form-group">
                <label>Status Code</label>
                <input
                  type="number"
                  value={newStatus}
                  onChange={(e) => setNewStatus(e.target.value)}
                  className="input-text"
                />
              </div>
              <div className="form-group">
                <label>Delay (ms)</label>
                <input
                  type="number"
                  value={newDelay}
                  onChange={(e) => setNewDelay(e.target.value)}
                  className="input-text"
                />
              </div>
            </div>
            <div className="form-group">
              <label>Response Body</label>
              <textarea
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                rows={4}
                className="input-text textarea"
              />
            </div>
            <div className="modal-actions">
              <button className="btn-cancel glass-interactive" onClick={() => setShowAddModal(false)}>
                Cancel
              </button>
              <button className="btn-save glass-interactive" onClick={handleAddEndpoint}>
                Create Route
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OpenAPI Import / Spec & Express Export Modal */}
      {showImportModal && (
        <div className="modal-backdrop">
          <div className="modal-card glass-panel" style={{ width: '92%', maxWidth: 420 }}>
            <div className="modal-head">OpenAPI Import &amp; Code Export</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              <button
                type="button"
                className="ml-mini-btn glass-interactive"
                onClick={() => copyToClipboard(mockLabService.exportAsOpenApiSpec(), 'exp_oapi')}
              >
                {copiedKey === 'exp_oapi' ? <Check size={10} /> : <Copy size={10} />}
                <span>{copiedKey === 'exp_oapi' ? 'Copied OpenAPI!' : 'Copy OpenAPI 3.0 JSON'}</span>
              </button>
              <button
                type="button"
                className="ml-mini-btn glass-interactive"
                onClick={() => copyToClipboard(mockLabService.exportAsExpressCode(), 'exp_express')}
              >
                {copiedKey === 'exp_express' ? <Check size={10} /> : <Download size={10} />}
                <span>{copiedKey === 'exp_express' ? 'Copied Express!' : 'Copy Express.js Server'}</span>
              </button>
            </div>
            <div className="form-group">
              <label>Paste OpenAPI 3.x / Swagger JSON to Generate Mock Routes</label>
              <textarea
                value={openApiDraft}
                onChange={(e) => setOpenApiDraft(e.target.value)}
                rows={8}
                className="input-text textarea"
                spellCheck={false}
              />
            </div>
            {importFeedback && (
              <div style={{ fontSize: 11, color: importFeedback.startsWith('Error') ? '#FF6961' : '#30D158', marginBottom: 6 }}>
                {importFeedback}
              </div>
            )}
            <div className="modal-actions">
              <button className="btn-cancel glass-interactive" onClick={() => setShowImportModal(false)}>
                Close
              </button>
              <button className="btn-save glass-interactive" onClick={handleImportOpenApi}>
                Import OpenAPI Routes
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}

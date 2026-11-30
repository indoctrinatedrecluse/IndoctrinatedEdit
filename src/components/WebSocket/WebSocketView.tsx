import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  Wifi,
  WifiOff,
  Send,
  Trash2,
  ArrowDownLeft,
  ArrowUpRight,
  Radio,
  Activity,
  KeyRound,
  ChevronDown,
  ChevronRight,
  Layers,
  Copy,
  Check,
  RotateCcw,
  Download,
  Pause,
  Play,
  Server,
  Bookmark,
  Terminal,
} from 'lucide-react'
import { socketService, SocketMessage, PresetPayload, SavedSocketProfile } from '../../services/socketService'
import './WebSocketView.css'

export const WebSocketView: React.FC = () => {
  const [url, setUrl] = useState<string>('wss://echo.websocket.events')
  const [protocolType, setProtocolType] = useState<'websocket' | 'sse' | 'tcp'>('websocket')
  const [tcpUseTls, setTcpUseTls] = useState<boolean>(false)
  const [authToken, setAuthToken] = useState<string>('')
  const [subprotocol, setSubprotocol] = useState<string>('')
  const [customHeadersJson, setCustomHeadersJson] = useState<string>('')
  const [headersError, setHeadersError] = useState<string | null>(null)
  const [showConfig, setShowConfig] = useState<boolean>(false)
  const [showLocalServer, setShowLocalServer] = useState<boolean>(false)
  const [localWsPort, setLocalWsPort] = useState<number>(4041)
  const [localWsRunning, setLocalWsRunning] = useState<boolean>(false)
  const [localWsClients, setLocalWsClients] = useState<number>(0)
  const [localWsAutoReply, setLocalWsAutoReply] = useState<string>('')
  const [heartbeatActive, setHeartbeatActive] = useState<boolean>(false)
  const [heartbeatMs, setHeartbeatMs] = useState<number>(5000)
  const [autoReconnect, setAutoReconnect] = useState<boolean>(false)
  const [isConnected, setIsConnected] = useState<boolean>(false)
  const [messages, setMessages] = useState<SocketMessage[]>([])
  const [filterQuery, setFilterQuery] = useState<string>('')
  const [filterDir, setFilterDir] = useState<'all' | 'in' | 'out'>('all')
  const [pauseScroll, setPauseScroll] = useState<boolean>(false)
  const [sendBinaryHex, setSendBinaryHex] = useState<boolean>(false)
  const [prettyFormatted, setPrettyFormatted] = useState<boolean>(true)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [savedProfiles, setSavedProfiles] = useState<SavedSocketProfile[]>(() => socketService.getSavedProfiles())
  const [showSaveProfileBar, setShowSaveProfileBar] = useState<boolean>(false)
  const [profileNameDraft, setProfileNameDraft] = useState<string>('')
  const [selectedProfileId, setSelectedProfileId] = useState<string>('')
  const [inputPayload, setInputPayload] = useState<string>(
    JSON.stringify(
      {
        action: 'subscribe',
        channel: 'telemetry',
        timestamp: Date.now(),
      },
      null,
      2
    )
  )

  const messageEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const unsubMsg = socketService.subscribe((msgs) => setMessages(msgs))
    const unsubStatus = socketService.subscribeStatus((connected) => setIsConnected(connected))
    const unsubWsSrv =
      typeof window !== 'undefined' && window.electronAPI?.infra?.onWsServerEvent
        ? window.electronAPI.infra.onWsServerEvent((ev) => {
            if (typeof ev.clientCount === 'number') setLocalWsClients(ev.clientCount)
          })
        : undefined
    return () => {
      unsubMsg()
      unsubStatus()
      unsubWsSrv?.()
    }
  }, [])

  useEffect(() => {
    if (!pauseScroll) {
      messageEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, pauseScroll])

  const filteredMessages = useMemo(() => {
    return socketService.filterMessages(messages, {
      query: filterQuery,
      direction: filterDir,
      type: 'all',
    })
  }, [messages, filterQuery, filterDir])

  const handleToggleConnect = async () => {
    if (isConnected) {
      socketService.disconnect()
    } else {
      let parsedHeaders: Record<string, string> | undefined
      if (customHeadersJson.trim()) {
        try {
          const obj = JSON.parse(customHeadersJson)
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsedHeaders = Object.fromEntries(
              Object.entries(obj).map(([k, v]) => [String(k), String(v)])
            )
            setHeadersError(null)
          } else {
            setHeadersError('Headers must be a JSON object (e.g. {"X-Client": "ide"})')
            return
          }
        } catch (err: any) {
          setHeadersError(`Invalid Headers JSON: ${err?.message || 'parse error'}`)
          return
        }
      } else {
        setHeadersError(null)
      }

      await socketService.connect({
        url,
        protocolType,
        tcpUseTls,
        protocol: subprotocol.trim() || undefined,
        headers: parsedHeaders,
        authToken: authToken.trim() || undefined,
        autoReconnect,
        heartbeatIntervalMs: heartbeatActive ? Math.max(500, heartbeatMs || 5000) : 0,
      })
    }
  }

  const handleToggleHeartbeat = (checked: boolean) => {
    setHeartbeatActive(checked)
    if (isConnected && protocolType === 'websocket') {
      socketService.setHeartbeatInterval(checked ? Math.max(500, heartbeatMs || 5000) : 0)
    }
  }

  const handleToggleLocalServer = async () => {
    if (localWsRunning) {
      await socketService.stopLocalWsServer()
      setLocalWsRunning(false)
      setLocalWsClients(0)
    } else {
      const res = await socketService.startLocalWsServer(localWsPort, localWsAutoReply)
      setLocalWsRunning(res.running)
      if (res.running) {
        setProtocolType('websocket')
        setUrl(`ws://127.0.0.1:${res.port}`)
      }
    }
  }

  const handleSaveProfile = () => {
    setProfileNameDraft(url)
    setShowSaveProfileBar((v) => !v)
  }

  const handleConfirmSaveProfile = (e?: React.FormEvent) => {
    e?.preventDefault()
    const label = profileNameDraft.trim() || url
    if (!label) return
    let parsedHeaders: Record<string, string> | undefined
    try {
      const obj = JSON.parse(customHeadersJson || '{}')
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedHeaders = Object.fromEntries(Object.entries(obj).map(([k, v]) => [String(k), String(v)]))
      }
    } catch {
      // ignore invalid header JSON
    }
    socketService.saveProfile(label, {
      url,
      protocolType,
      tcpUseTls,
      protocol: subprotocol.trim() || undefined,
      headers: parsedHeaders,
      authToken: authToken.trim() || undefined,
      autoReconnect,
      heartbeatIntervalMs: heartbeatActive ? heartbeatMs : 0,
    })
    setSavedProfiles(socketService.getSavedProfiles())
    setShowSaveProfileBar(false)
  }

  const handleSend = () => {
    if (!inputPayload.trim()) return
    socketService.send(inputPayload, sendBinaryHex)
  }

  const handleClear = () => {
    socketService.clearMessages()
  }

  const handleSendPing = () => {
    socketService.sendPing()
  }

  const handleApplyPreset = (p: PresetPayload) => {
    setSendBinaryHex(false)
    setInputPayload(p.payload)
  }

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1600)
  }

  return (
    <div className="websocket-workbench-root">
      {/* Protocol & Connection Bar */}
      <div className="ws-connect-bar glass-panel">
        <div className="protocol-toggle-strip">
          <button
            className={`proto-btn ${protocolType === 'websocket' ? 'active' : ''}`}
            disabled={isConnected}
            onClick={() => {
              setProtocolType('websocket')
              if (!/^wss?:\/\/|^mock:\/\//i.test(url)) setUrl('wss://echo.websocket.events')
            }}
          >
            <Wifi size={11} />
            <span>WebSocket</span>
          </button>
          <button
            className={`proto-btn ${protocolType === 'sse' ? 'active' : ''}`}
            disabled={isConnected}
            onClick={() => {
              setProtocolType('sse')
              if (/^wss?:\/\//i.test(url) || !url.includes('http')) setUrl('http://127.0.0.1:4040/events')
            }}
          >
            <Radio size={11} />
            <span>SSE Stream</span>
          </button>
          <button
            className={`proto-btn ${protocolType === 'tcp' ? 'active' : ''}`}
            disabled={isConnected}
            onClick={() => {
              setProtocolType('tcp')
              if (/^wss?:\/\/|^https?:\/\//i.test(url)) setUrl('127.0.0.1:6379')
            }}
          >
            <Terminal size={11} />
            <span>TCP / TLS</span>
          </button>
        </div>

        <div className="ws-input-row">
          <div className="ws-input-wrapper">
            <span className={`ws-status-indicator ${isConnected ? 'online' : 'offline'}`} />
            <input
              type="text"
              className="ws-url-input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={
                protocolType === 'websocket'
                  ? 'wss://echo.websocket.events or mock://echo'
                  : protocolType === 'sse'
                    ? 'http://127.0.0.1:4040/events'
                    : 'host:port (e.g. 127.0.0.1:6379)'
              }
              disabled={isConnected}
            />
          </div>

          <button
            className="ws-mini-btn glass-interactive"
            onClick={handleSaveProfile}
            title="Save connection profile"
          >
            <Bookmark size={11} />
          </button>

          <button
            className={`ws-connect-btn glass-interactive ${isConnected ? 'connected' : ''}`}
            onClick={handleToggleConnect}
          >
            {isConnected ? <WifiOff size={12} /> : <Wifi size={12} />}
            <span>{isConnected ? 'Disconnect' : 'Connect'}</span>
          </button>
        </div>
      </div>

      {/* Config, Profiles & Local WS Echo Server Bar */}
      {showSaveProfileBar && (
        <form className="ws-config-drawer glass-panel" style={{ display: 'flex', alignItems: 'center', gap: 6 }} onSubmit={handleConfirmSaveProfile}>
          <span className="cfg-label" style={{ width: 'auto' }}>Profile Name:</span>
          <input
            type="text"
            className="cfg-input"
            value={profileNameDraft}
            onChange={(e) => setProfileNameDraft(e.target.value)}
            placeholder="e.g. Staging Telemetry WS"
            autoFocus
          />
          <button type="submit" className="ws-mini-btn glass-interactive">Save</button>
          <button type="button" className="ws-mini-btn glass-interactive" onClick={() => setShowSaveProfileBar(false)}>Cancel</button>
        </form>
      )}

      <div className="ws-config-bar" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className="config-toggle-btn" onClick={() => setShowConfig(!showConfig)}>
          {showConfig ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>Config &amp; Profiles</span>
        </button>

        <button
          className={`ws-mini-btn glass-interactive ${localWsRunning ? 'active' : ''}`}
          onClick={() => setShowLocalServer(!showLocalServer)}
          title="Built-in Local WebSocket Echo Server"
        >
          <Server size={10} />
          <span>{localWsRunning ? `Echo :${localWsPort} (${localWsClients})` : 'Local WS Server'}</span>
        </button>

        {isConnected && protocolType === 'websocket' && (
          <button className="ping-btn glass-interactive" onClick={handleSendPing} title="Send Ping Frame">
            <Activity size={11} />
            <span>Ping</span>
          </button>
        )}
      </div>

      {showLocalServer && (
        <div className="ws-config-drawer glass-panel">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label className="cfg-label" style={{ width: 'auto' }}>Port:</label>
            <input
              type="number"
              className="cfg-input"
              style={{ width: 70 }}
              value={localWsPort}
              onChange={(e) => setLocalWsPort(parseInt(e.target.value, 10) || 4041)}
              disabled={localWsRunning}
            />
            <input
              type="text"
              className="cfg-input"
              placeholder='Optional reply template (supports {{message}})'
              value={localWsAutoReply}
              onChange={(e) => setLocalWsAutoReply(e.target.value)}
            />
            <button
              className={`ws-mini-btn glass-interactive ${localWsRunning ? 'active' : ''}`}
              onClick={() => void handleToggleLocalServer()}
            >
              {localWsRunning ? 'Stop' : 'Start Echo WS'}
            </button>
          </div>
          {localWsRunning && (
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button
                className="ws-mini-btn glass-interactive"
                onClick={() => void socketService.broadcastLocalWsServer(inputPayload || 'Server broadcast ping')}
              >
                Broadcast Current Composer Payload to {localWsClients} Client(s)
              </button>
            </div>
          )}
        </div>
      )}

      {showConfig && (
        <div className="ws-config-drawer glass-panel">
          {savedProfiles.length > 0 && (
            <div className="config-field">
              <label className="cfg-label">Saved Profiles:</label>
              <select
                className="ws-filter-select"
                value={selectedProfileId}
                onChange={(e) => {
                  const nextId = e.target.value
                  const found = savedProfiles.find((p) => p.id === nextId)
                  if (found && !isConnected) {
                    setUrl(found.config.url)
                    setProtocolType(found.config.protocolType || 'websocket')
                    setTcpUseTls(Boolean(found.config.tcpUseTls))
                    setSubprotocol(found.config.protocol || '')
                    setAuthToken(found.config.authToken || '')
                    setAutoReconnect(Boolean(found.config.autoReconnect))
                    if (found.config.headers) {
                      setCustomHeadersJson(JSON.stringify(found.config.headers, null, 2))
                    }
                    const hbMs = found.config.heartbeatIntervalMs || 0
                    setHeartbeatActive(hbMs > 0)
                    if (hbMs > 0) setHeartbeatMs(hbMs)
                  }
                  setSelectedProfileId('')
                }}
              >
                <option value="">-- Select saved endpoint --</option>
                {savedProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.config.url})
                  </option>
                ))}
              </select>
            </div>
          )}
          {protocolType === 'tcp' ? (
            <div className="config-field-row">
              <label className="cfg-checkbox-label">
                <input
                  type="checkbox"
                  checked={tcpUseTls}
                  onChange={(e) => setTcpUseTls(e.target.checked)}
                  disabled={isConnected}
                />
                <span>Wrap raw socket with TLS (inspect peer certificate on connect)</span>
              </label>
            </div>
          ) : (
            <>
              <div className="config-field">
                <label className="cfg-label">
                  <KeyRound size={10} /> Auth Bearer Token:
                </label>
                <input
                  type="password"
                  className="cfg-input"
                  placeholder="Bearer eyJhbGci..."
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  disabled={isConnected}
                />
              </div>
              {protocolType === 'websocket' && (
                <div className="config-field">
                  <label className="cfg-label">Subprotocol (optional):</label>
                  <input
                    type="text"
                    className="cfg-input"
                    placeholder="graphql-transport-ws, json-rpc..."
                    value={subprotocol}
                    onChange={(e) => setSubprotocol(e.target.value)}
                    disabled={isConnected}
                  />
                </div>
              )}
              <div className="config-field">
                <label className="cfg-label">Custom Headers (JSON):</label>
                <textarea
                  className="cfg-input"
                  rows={2}
                  placeholder='{"X-Client-Version": "6.3.2"}'
                  value={customHeadersJson}
                  onChange={(e) => {
                    setCustomHeadersJson(e.target.value)
                    setHeadersError(null)
                  }}
                  disabled={isConnected}
                />
                {headersError && <span style={{ color: '#FF453A', fontSize: 10 }}>{headersError}</span>}
              </div>
            </>
          )}
          {protocolType === 'websocket' && (
            <div className="config-field-row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="cfg-checkbox-label">
                <input
                  type="checkbox"
                  checked={heartbeatActive}
                  onChange={(e) => handleToggleHeartbeat(e.target.checked)}
                />
                <span>Heartbeat</span>
              </label>
              <input
                type="number"
                className="cfg-input"
                style={{ width: 64 }}
                min={500}
                step={500}
                value={heartbeatMs}
                onChange={(e) => setHeartbeatMs(parseInt(e.target.value, 10) || 5000)}
                title="Heartbeat interval in ms"
              />
              <span style={{ fontSize: 10, color: '#94A3B8' }}>ms</span>
              <label className="cfg-checkbox-label">
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                />
                <span>Auto-Reconnect</span>
              </label>
            </div>
          )}
        </div>
      )}

      {/* Filter & Stream Export Bar */}
      <div className="ws-filter-bar">
        <input
          type="text"
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder="Filter packets..."
          className="ws-filter-input"
        />
        <select
          value={filterDir}
          onChange={(e) => setFilterDir(e.target.value as 'all' | 'in' | 'out')}
          className="ws-filter-select"
        >
          <option value="all">ALL</option>
          <option value="in">IN</option>
          <option value="out">OUT</option>
        </select>
        <button
          className={`ws-mini-btn glass-interactive ${pauseScroll ? 'active' : ''}`}
          onClick={() => setPauseScroll((v) => !v)}
          title={pauseScroll ? 'Resume auto-scroll' : 'Pause auto-scroll'}
        >
          {pauseScroll ? <Play size={10} /> : <Pause size={10} />}
        </button>
        <button
          className="ws-mini-btn glass-interactive"
          onClick={() => handleCopy(socketService.exportMessagesNdjson(), 'export_ndjson')}
          title="Copy recorded stream as NDJSON"
        >
          {copiedId === 'export_ndjson' ? <Check size={10} /> : <Download size={10} />}
          <span>NDJSON</span>
        </button>
      </div>

      {/* Live Message Stream Feed */}
      <div className="ws-messages-viewport">
        <div className="ws-feed-header">
          <span>
            LIVE STREAM ({filteredMessages.length}/{messages.length})
          </span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button
              className={`ws-mini-btn glass-interactive ${prettyFormatted ? 'active' : ''}`}
              onClick={() => setPrettyFormatted((v) => !v)}
              title="Toggle JSON / Socket.IO / STOMP decoding"
            >
              Decode
            </button>
            <button className="ws-clear-btn" onClick={handleClear} title="Clear Messages">
              <Trash2 size={11} /> Clear
            </button>
          </div>
        </div>

        <div className="ws-messages-list">
          {filteredMessages.length === 0 ? (
            <div className="ws-empty-feed">
              <Radio size={24} color="rgba(255,255,255,0.2)" />
              <span>Connect to a WebSocket, SSE, or raw TCP/TLS endpoint to inspect live traffic</span>
            </div>
          ) : (
            filteredMessages.map((m) => {
              const decoded = prettyFormatted ? socketService.decodeFrame(m.data) : {}
              const displayBody = decoded.formatted || m.data
              return (
                <div key={m.id} className={`ws-msg-card glass-panel ${m.direction} ${m.type}`}>
                  <div className="msg-meta">
                    <span className={`dir-badge ${m.direction}`}>
                      {m.direction === 'in' ? <ArrowDownLeft size={10} /> : <ArrowUpRight size={10} />}
                      <span>{m.direction === 'in' ? 'IN' : 'OUT'}</span>
                    </span>
                    <span className={`msg-type-pill ${m.type}`}>{decoded.badge || m.type.toUpperCase()}</span>
                    {m.eventName && <span className="event-name-pill">{m.eventName}</span>}
                    <span className="msg-size">{m.sizeBytes} B</span>
                    <span className="msg-time">{m.timestamp}</span>
                    <button
                      className="ws-mini-btn glass-interactive"
                      onClick={() => handleCopy(m.data, m.id)}
                      title="Copy payload"
                    >
                      {copiedId === m.id ? <Check size={9} /> : <Copy size={9} />}
                    </button>
                    {m.direction === 'out' && isConnected && (
                      <button
                        className="ws-mini-btn glass-interactive"
                        onClick={() => socketService.replayMessage(m.id)}
                        title="Replay packet"
                      >
                        <RotateCcw size={9} />
                      </button>
                    )}
                  </div>
                  <pre className="msg-payload">{displayBody}</pre>
                </div>
              )
            })
          )}
          <div ref={messageEndRef} />
        </div>
      </div>

      {/* Message Composer & Forge Presets */}
      {protocolType !== 'sse' && (
        <div className="ws-composer-bar glass-panel">
          <div className="preset-forge-row">
            <span className="forge-label">
              <Layers size={10} /> FORGE:
            </span>
            {socketService.presets.map((p) => (
              <button
                key={p.name}
                className="forge-chip glass-interactive"
                onClick={() => handleApplyPreset(p)}
              >
                {p.name}
              </button>
            ))}
          </div>

          <textarea
            className="composer-textarea"
            value={inputPayload}
            onChange={(e) => setInputPayload(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                handleSend()
              }
            }}
            placeholder={
              sendBinaryHex
                ? 'Hex bytes (e.g. 48 65 6C 6C 6F)...'
                : protocolType === 'tcp'
                  ? 'TCP payload (supports \\r\\n escapes)...'
                  : 'Enter JSON, STOMP, Socket.IO, or text payload (Ctrl+Enter to send)...'
            }
            rows={3}
          />
          <div className="composer-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            {protocolType === 'websocket' ? (
              <label className="cfg-checkbox-label">
                <input
                  type="checkbox"
                  checked={sendBinaryHex}
                  onChange={(e) => setSendBinaryHex(e.target.checked)}
                />
                <span>Hex Binary Frame</span>
              </label>
            ) : (
              <span style={{ fontSize: 10, color: '#94A3B8' }}>Ctrl+Enter to send</span>
            )}
            <button
              className="ws-send-btn glass-interactive"
              onClick={handleSend}
              disabled={!isConnected}
            >
              <Send size={12} />
              <span>Send Packet</span>
            </button>
          </div>
        </div>
      )}

    </div>
  )
}

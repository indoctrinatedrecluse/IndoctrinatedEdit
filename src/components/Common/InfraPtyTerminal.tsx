import React, { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

export interface InfraPtyTerminalProps {
  sessionId: string
  tool: 'ssh' | 'docker' | 'kubectl'
  args: string[]
  cwd?: string
  active: boolean
  onExit?: (exitCode?: number) => void
}

export const InfraPtyTerminal: React.FC<InfraPtyTerminalProps> = ({
  sessionId,
  tool,
  args,
  cwd,
  active,
  onExit,
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit
  const [ptyMode, setPtyMode] = useState<boolean | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el || !active) return

    const infra = typeof window !== 'undefined' ? window.electronAPI?.infra : undefined
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "'JetBrains Mono', Consolas, 'Courier New', monospace",
      fontSize: 12,
      lineHeight: 1.35,
      theme: {
        background: '#080c16',
        foreground: '#e2e8f0',
        cursor: '#5ac8fa',
        selectionBackground: 'rgba(10, 132, 255, 0.32)',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    fit.fit()
    termRef.current = term
    fitRef.current = fit

    if (!infra?.ptySpawn || !infra?.onPtyEvent) {
      term.writeln(`\x1b[33mInteractive PTY ${tool} session requires the Electron desktop app.\x1b[0m`)
      return () => {
        term.dispose()
      }
    }

    const unsubEvent = infra.onPtyEvent((ev: any) => {
      if (ev.id !== sessionId) return
      if (ev.type === 'data' && ev.data) {
        term.write(ev.data)
      } else if (ev.type === 'exit') {
        term.writeln(`\r\n\x1b[90m[${tool} session exited with code ${ev.exitCode ?? 0}]\x1b[0m`)
        onExitRef.current?.(ev.exitCode)
      }
    })

    const onDataDisp = term.onData((data) => {
      void infra.ptyWrite(sessionId, data)
    })

    const ro = new ResizeObserver(() => {
      try {
        fit.fit()
        void infra.ptyResize(sessionId, term.cols, term.rows)
      } catch {
        // ignore resize before layout
      }
    })
    ro.observe(el)

    void infra
      .ptySpawn({
        id: sessionId,
        tool,
        args,
        cols: term.cols,
        rows: term.rows,
        cwd,
      })
      .then((res) => {
        setPtyMode(Boolean(res.ptyMode))
        if (!res.ok) {
          term.writeln(`\x1b[31mFailed to spawn ${tool}: ${res.error || 'unknown error'}\x1b[0m`)
        }
      })

    return () => {
      ro.disconnect()
      onDataDisp.dispose()
      unsubEvent()
      void infra.ptyKill(sessionId)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [active, sessionId, tool, JSON.stringify(args), cwd])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', minHeight: 220, background: '#080c16', borderRadius: 6, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.08)' }}>
      {ptyMode !== null && (
        <span
          style={{
            position: 'absolute',
            top: 4,
            right: 8,
            zIndex: 5,
            fontSize: 9,
            fontFamily: 'JetBrains Mono, monospace',
            padding: '1px 5px',
            borderRadius: 3,
            background: ptyMode ? 'rgba(48, 209, 88, 0.16)' : 'rgba(255, 159, 10, 0.16)',
            color: ptyMode ? '#30D158' : '#FF9F0A',
            pointerEvents: 'none',
          }}
        >
          {ptyMode ? 'PTY LIVE' : 'PIPE'}
        </span>
      )}
      <div ref={containerRef} style={{ width: '100%', height: '100%', padding: 4, boxSizing: 'border-box' }} />
    </div>
  )
}

import React, { useState, useMemo, useEffect } from 'react'
import {
  Copy,
  Check,
  Zap,
  Code2,
  Download,
  Eye,
} from 'lucide-react'
import {
  svgStudioService,
  SvgOptimizationResult,
} from '../../services/svgStudioService'
import { sanitizeSvg } from '../../utils/security'
import './SvgStudioView.css'

interface SvgStudioViewProps {
  activeFileName?: string
  activeFileContent?: string
}

export const SvgStudioView: React.FC<SvgStudioViewProps> = ({
  activeFileName,
  activeFileContent,
}) => {
  const [activeTab, setActiveTab] = useState<'canvas' | 'optimize' | 'export' | 'pathEditor'>('canvas')
  const [svgInput, setSvgInput] = useState<string>(() =>
    activeFileName?.toLowerCase().endsWith('.svg') && activeFileContent?.includes('<svg')
      ? activeFileContent
      : svgStudioService.getDefaultSvg()
  )
  const [recolorEnabled, setRecolorEnabled] = useState<boolean>(false)
  const [primaryColor, setPrimaryColor] = useState<string>('#0A84FF')
  const [secondaryColor, setSecondaryColor] = useState<string>('#BF5AF2')
  const [colorOverrides, setColorOverrides] = useState<Record<string, string>>({})
  const [optPrecision, setOptPrecision] = useState<number>(2)
  const [optStripMetadata, setOptStripMetadata] = useState<boolean>(true)
  const [optRemoveEmptyGroups, setOptRemoveEmptyGroups] = useState<boolean>(true)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [exportFormat, setExportFormat] = useState<'react' | 'vue' | 'svelte' | 'datauri' | 'css' | 'cssmask' | 'minified' | 'spritesheet'>('react')
  const [exportScale, setExportScale] = useState<1 | 2 | 4>(1)
  const [componentName, setComponentName] = useState<string>('CustomVectorIcon')
  const [selectedPathIndex, setSelectedPathIndex] = useState<number>(0)
  const [parsedPathCmds, setParsedPathCmds] = useState<ReturnType<typeof svgStudioService.parsePathCommands>>([])

  useEffect(() => {
    if (activeFileName?.toLowerCase().endsWith('.svg') && activeFileContent?.includes('<svg')) {
      setSvgInput(activeFileContent)
      setRecolorEnabled(false)
      setColorOverrides({})
      const base = activeFileName.replace(/\.svg$/i, '').replace(/[^a-zA-Z0-9]+/g, ' ').trim()
      const pascal = base
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join('')
      if (pascal) setComponentName(pascal.endsWith('Icon') ? pascal : `${pascal}Icon`)
    }
  }, [activeFileName, activeFileContent])

  // Extract all `d` attributes for the path editor
  const allPathDAttributes = useMemo(() => {
    const matches: string[] = []
    const dRe = /\bd\s*=\s*["']([^"']+)["']/gi
    let m: RegExpExecArray | null
    while ((m = dRe.exec(svgInput)) !== null) {
      matches.push(m[1])
    }
    return matches
  }, [svgInput])

  useEffect(() => {
    if (allPathDAttributes.length > 0 && selectedPathIndex < allPathDAttributes.length) {
      setParsedPathCmds(svgStudioService.parsePathCommands(allPathDAttributes[selectedPathIndex]))
    } else {
      setParsedPathCmds([])
    }
  }, [allPathDAttributes, selectedPathIndex])

  const discoveredColors = useMemo(() => svgStudioService.extractColors(svgInput), [svgInput])

  // Live Recolor SVG when custom palette overrides or Primary/Secondary are active
  const displaySvg = useMemo(() => {
    let out = svgInput
    if (Object.keys(colorOverrides).length > 0) {
      out = svgStudioService.swapColorMap(out, colorOverrides)
    }
    if (recolorEnabled) {
      out = svgStudioService.recolorSvg(out, primaryColor, secondaryColor)
    }
    return out
  }, [svgInput, recolorEnabled, primaryColor, secondaryColor, colorOverrides])

  const svgInfo = useMemo(() => svgStudioService.extractSvgInfo(displaySvg), [displaySvg])

  // Optimizer Result
  const optResult: SvgOptimizationResult = useMemo(() => {
    return svgStudioService.optimizeSvg(displaySvg, {
      precision: optPrecision,
      stripMetadata: optStripMetadata,
      removeEmptyGroups: optRemoveEmptyGroups,
    })
  }, [displaySvg, optPrecision, optStripMetadata, optRemoveEmptyGroups])

  // Exported Formats
  const exportedSnippet = useMemo(() => {
    switch (exportFormat) {
      case 'react':
        return svgStudioService.generateReactComponent(optResult.optimizedSvg, componentName || 'CustomIcon')
      case 'vue':
        return svgStudioService.generateVueComponent(optResult.optimizedSvg)
      case 'svelte':
        return svgStudioService.generateSvelteComponent(optResult.optimizedSvg)
      case 'datauri':
        return svgStudioService.toDataUri(optResult.optimizedSvg)
      case 'css':
        return svgStudioService.toCssBackground(optResult.optimizedSvg)
      case 'cssmask':
        return svgStudioService.toCssMask(optResult.optimizedSvg)
      case 'minified':
        return optResult.optimizedSvg
      case 'spritesheet':
        return svgStudioService.generateSpriteSheet([
          { id: componentName ? componentName.toLowerCase() : 'icon', viewBox: svgInfo.viewBox, content: optResult.optimizedSvg },
        ])
    }
  }, [exportFormat, optResult, componentName, svgInfo.viewBox])

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1800)
  }

  const handleDownloadSvg = () => {
    const blob = new Blob([displaySvg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `optimized_asset_${Date.now()}.svg`
    a.click()
    URL.revokeObjectURL(url)
  }

  const rasterizeSvgToPngBytes = (svgStr: string, targetW: number, targetH: number): Promise<Uint8Array> => {
    return new Promise((resolve, reject) => {
      const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' })
      const url = URL.createObjectURL(svgBlob)
      const img = new Image()
      img.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = targetW
        canvas.height = targetH
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          URL.revokeObjectURL(url)
          reject(new Error('Canvas 2D unavailable'))
          return
        }
        ctx.drawImage(img, 0, 0, targetW, targetH)
        canvas.toBlob(async (pngBlob) => {
          URL.revokeObjectURL(url)
          if (!pngBlob) {
            reject(new Error('PNG encode failed'))
            return
          }
          resolve(new Uint8Array(await pngBlob.arrayBuffer()))
        }, 'image/png')
      }
      img.onerror = () => {
        URL.revokeObjectURL(url)
        reject(new Error('SVG raster load failed'))
      }
      img.src = url
    })
  }

  const handleExportRaster = (format: 'png' | 'webp' | 'jpeg') => {
    const svgBlob = new Blob([displaySvg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(svgBlob)
    const img = new Image()
    img.onload = () => {
      const baseW = Math.max(1, Math.round(svgInfo.width || img.naturalWidth || 100))
      const baseH = Math.max(1, Math.round(svgInfo.height || img.naturalHeight || 100))
      const canvas = document.createElement('canvas')
      canvas.width = baseW * exportScale
      canvas.height = baseH * exportScale
      const ctx = canvas.getContext('2d')
      if (ctx) {
        if (format === 'jpeg') {
          ctx.fillStyle = '#FFFFFF'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg'
        const dataUrl = canvas.toDataURL(mime, 0.95)
        const a = document.createElement('a')
        a.href = dataUrl
        a.download = `${componentName || 'asset'}_${exportScale}x_${Date.now()}.${format}`
        a.click()
      }
      URL.revokeObjectURL(url)
    }
    img.onerror = () => URL.revokeObjectURL(url)
    img.src = url
  }

  const handleExportFaviconIco = async () => {
    const sizes = [16, 32, 48, 64]
    const entries = await Promise.all(
      sizes.map(async (sz) => ({
        width: sz,
        height: sz,
        pngBytes: await rasterizeSvgToPngBytes(displaySvg, sz, sz),
      }))
    )
    const icoBytes = svgStudioService.encodePngBuffersToIco(entries)
    const icoBlob = new Blob([icoBytes.buffer as ArrayBuffer], { type: 'image/x-icon' })
    const url = URL.createObjectURL(icoBlob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${componentName ? componentName.toLowerCase() : 'favicon'}.ico`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleUpdatePathCoord = (cmdIndex: number, coordIndex: number, newVal: number) => {
    const updated = parsedPathCmds.map((cmd, ci) => {
      if (ci !== cmdIndex) return cmd
      const nextVals = [...cmd.values]
      nextVals[coordIndex] = newVal
      return { ...cmd, values: nextVals }
    })
    setParsedPathCmds(updated)
    const serialized = svgStudioService.serializePathCommands(updated)
    let occurrence = 0
    setSvgInput((prev) =>
      prev.replace(/\bd\s*=\s*(["'])([^"']*)\1/gi, (full, quote: string) => {
        const currentIdx = occurrence++
        if (currentIdx === selectedPathIndex) {
          return `d=${quote}${serialized}${quote}`
        }
        return full
      })
    )
  }

  return (
    <div className="svg-studio-root">
      {/* Sub-Nav Bar */}
      <div
        className="svg-nav-strip"
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'canvas' ? 'active' : ''}`}
          onClick={() => setActiveTab('canvas')}
        >
          <Eye size={12} />
          <span>Canvas & Recolor</span>
        </button>

        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'optimize' ? 'active' : ''}`}
          onClick={() => setActiveTab('optimize')}
        >
          <Zap size={12} />
          <span>SVGO Minifier ({optResult.savingsPercentage}% saved)</span>
        </button>

        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'export' ? 'active' : ''}`}
          onClick={() => setActiveTab('export')}
        >
          <Code2 size={12} />
          <span>Component & Raster Exporter</span>
        </button>

        <button
          className={`nav-tab-btn glass-interactive ${activeTab === 'pathEditor' ? 'active' : ''}`}
          onClick={() => setActiveTab('pathEditor')}
        >
          <Zap size={12} />
          <span>Interactive Path & Bezier Editor ({parsedPathCmds.length} nodes)</span>
        </button>
      </div>

      {/* Canvas & Recolor Tab */}
      {activeTab === 'canvas' && (
        <div className="canvas-tab-layout">
          {/* Top Checkerboard Preview Area */}
          <div className="svg-preview-stage">
            <div
              className="svg-mount-node"
              dangerouslySetInnerHTML={{ __html: sanitizeSvg(displaySvg) }}
            />
          </div>

          {/* Color, Import & Transform Controls */}
          <div className="controls-box glass-panel">
            <div className="controls-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <label className="dl-svg-btn glass-interactive" style={{ cursor: 'pointer' }} title="Load .svg file from disk">
                <span>Load .SVG</span>
                <input
                  type="file"
                  accept=".svg,image/svg+xml"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    const text = await f.text()
                    if (text.includes('<svg')) {
                      setSvgInput(text)
                      setColorOverrides({})
                    }
                  }}
                />
              </label>

              <button
                className={`dl-svg-btn glass-interactive ${recolorEnabled ? 'active' : ''}`}
                onClick={() => setRecolorEnabled(!recolorEnabled)}
                title="Toggle dynamic fill/stroke recoloring"
              >
                <span>{recolorEnabled ? '✔ Recolor Active' : 'Enable Recolor'}</span>
              </button>

              {recolorEnabled && (
                <>
                  <div className="color-pick-item">
                    <span className="ctrl-label">Primary Color</span>
                    <div className="color-input-wrap">
                      <input
                        type="color"
                        value={primaryColor}
                        onChange={(e) => setPrimaryColor(e.target.value)}
                        className="color-wheel-picker"
                      />
                      <input
                        type="text"
                        value={primaryColor}
                        onChange={(e) => setPrimaryColor(e.target.value)}
                        className="hex-text-input"
                      />
                    </div>
                  </div>

                  <div className="color-pick-item">
                    <span className="ctrl-label">Secondary Color</span>
                    <div className="color-input-wrap">
                      <input
                        type="color"
                        value={secondaryColor}
                        onChange={(e) => setSecondaryColor(e.target.value)}
                        className="color-wheel-picker"
                      />
                      <input
                        type="text"
                        value={secondaryColor}
                        onChange={(e) => setSecondaryColor(e.target.value)}
                        className="hex-text-input"
                      />
                    </div>
                  </div>
                </>
              )}

              <button
                className="dl-svg-btn glass-interactive"
                onClick={handleDownloadSvg}
                title="Download SVG"
              >
                <Download size={12} />
                <span>Save SVG</span>
              </button>
              <button
                className="dl-svg-btn glass-interactive"
                onClick={() => handleExportRaster('png')}
                title="Rasterize and download as PNG"
              >
                <Download size={12} />
                <span>PNG ({exportScale}x)</span>
              </button>
              <button
                className="dl-svg-btn glass-interactive"
                onClick={() => void handleExportFaviconIco()}
                title="Generate multi-size 16/32/48/64px binary favicon.ico"
              >
                <Download size={12} />
                <span>Favicon .ICO</span>
              </button>
            </div>

            {discoveredColors.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                <span className="ctrl-label">PALETTE SWAPPER ({discoveredColors.length}):</span>
                {discoveredColors.map((col) => {
                  const currentVal = colorOverrides[col] || col
                  return (
                    <label key={col} style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 10, fontFamily: 'monospace', cursor: 'pointer' }} title={`Swap ${col}`}>
                      <input
                        type="color"
                        value={currentVal.startsWith('#') && currentVal.length === 7 ? currentVal : '#ffffff'}
                        onChange={(e) => setColorOverrides((prev) => ({ ...prev, [col]: e.target.value }))}
                        style={{ width: 16, height: 16, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                      />
                      <span>{currentVal}</span>
                    </label>
                  )
                })}
                {Object.keys(colorOverrides).length > 0 && (
                  <button
                    className="copy-opt-btn glass-interactive"
                    onClick={() => setColorOverrides({})}
                    style={{ fontSize: 10 }}
                  >
                    Reset Palette
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Raw SVG Editor */}
          <div className="raw-editor-wrap">
            <div className="raw-header">
              <span>SVG Markup Editor</span>
            </div>
            <textarea
              value={svgInput}
              onChange={(e) => setSvgInput(e.target.value)}
              className="svg-markup-textarea"
              rows={6}
            />
          </div>
        </div>
      )}

      {/* SVGO Minifier Tab */}
      {activeTab === 'optimize' && (
        <div className="optimize-tab-layout">
          <div className="savings-banner glass-panel" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="savings-stats">
              <span className="savings-pct">{optResult.savingsPercentage}% Smaller</span>
              <span className="savings-bytes">
                {optResult.originalSize} B → {optResult.optimizedSize} B
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                Precision:
                <select
                  value={optPrecision}
                  onChange={(e) => setOptPrecision(Number(e.target.value))}
                  className="hex-text-input"
                  style={{ width: 52 }}
                >
                  <option value={0}>0dp</option>
                  <option value={1}>1dp</option>
                  <option value={2}>2dp</option>
                  <option value={3}>3dp</option>
                </select>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={optStripMetadata} onChange={(e) => setOptStripMetadata(e.target.checked)} />
                Strip Metadata
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={optRemoveEmptyGroups} onChange={(e) => setOptRemoveEmptyGroups(e.target.checked)} />
                Prune Empty &lt;g&gt;
              </label>
            </div>
            <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
              <button
                className="copy-opt-btn glass-interactive"
                onClick={() => setSvgInput(optResult.optimizedSvg)}
                title="Replace editor markup with optimized output"
              >
                <Zap size={11} />
                <span>Apply to Editor</span>
              </button>
              <button
                className="copy-opt-btn glass-interactive"
                onClick={() => copyToClipboard(optResult.optimizedSvg, 'opt_svg')}
              >
                {copiedKey === 'opt_svg' ? <Check size={11} /> : <Copy size={11} />}
                <span>Copy Optimized SVG</span>
              </button>
            </div>
          </div>

          <div className="code-diff-wrap glass-panel">
            <div className="diff-header">
              <span>Cleaned &amp; Minified SVG Output</span>
            </div>
            <pre className="opt-code-block">
              <code>{optResult.optimizedSvg}</code>
            </pre>
          </div>
        </div>
      )}

      {/* Path & Bezier Editor Tab */}
      {activeTab === 'pathEditor' && (
        <div className="canvas-tab-layout">
          <div className="glass-panel" style={{ padding: 10, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 600 }}>Active Path:</span>
            {allPathDAttributes.map((_, pIdx) => (
              <button
                key={pIdx}
                className={`format-pill glass-interactive ${selectedPathIndex === pIdx ? 'active' : ''}`}
                onClick={() => setSelectedPathIndex(pIdx)}
              >
                Path #{pIdx + 1}
              </button>
            ))}
          </div>

          <div className="svg-preview-stage" style={{ minHeight: 220 }}>
            <div
              className="svg-mount-node"
              dangerouslySetInnerHTML={{ __html: sanitizeSvg(displaySvg) }}
            />
          </div>

          <div className="glass-panel" style={{ padding: 10, maxHeight: 240, overflowY: 'auto' }}>
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 8, opacity: 0.8 }}>
              COORDINATE &amp; CONTROL HANDLE INSPECTOR ({parsedPathCmds.length} COMMANDS)
            </div>
            {parsedPathCmds.map((cmd, ci) => {
              const arcLabels = ['rx', 'ry', 'rot', 'lg', 'swp', 'X', 'Y']
              return (
                <div key={ci} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 11, flexWrap: 'wrap' }}>
                  <span style={{ width: 24, fontWeight: 700, color: '#64D2FF' }}>{cmd.type}</span>
                  {cmd.values.map((v, vi) => (
                    <div key={vi} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                      <span style={{ opacity: 0.6, fontSize: 10 }}>
                        {cmd.type === 'A' ? (arcLabels[vi] || `P${vi}`) : (vi % 2 === 0 ? 'X' : 'Y')}:
                      </span>
                      <input
                        type="number"
                        step="1"
                        className="hex-text-input"
                        style={{ width: 56, padding: '2px 4px', fontSize: 11 }}
                        value={v}
                        onChange={(e) => handleUpdatePathCoord(ci, vi, parseFloat(e.target.value) || 0)}
                      />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {activeTab === 'export' && (
        <div className="export-tab-layout">
          <div className="format-pills-bar" style={{ flexWrap: 'wrap', gap: 4 }}>
            {(['react', 'vue', 'svelte', 'datauri', 'css', 'cssmask', 'minified', 'spritesheet'] as const).map((fmt) => (
              <button
                key={fmt}
                className={`format-pill glass-interactive ${exportFormat === fmt ? 'active' : ''}`}
                onClick={() => setExportFormat(fmt)}
              >
                {fmt === 'react' && 'React TSX'}
                {fmt === 'vue' && 'Vue 3 SFC'}
                {fmt === 'svelte' && 'Svelte 5'}
                {fmt === 'datauri' && 'Base64 Data URI'}
                {fmt === 'css' && 'CSS Background'}
                {fmt === 'cssmask' && 'CSS Mask (currentColor)'}
                {fmt === 'minified' && 'Minified XML'}
                {fmt === 'spritesheet' && 'SVG Sprite Sheet'}
              </button>
            ))}
          </div>

          <div className="glass-panel" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, opacity: 0.8 }}>Raster Scale (Base {Math.round(svgInfo.width)}×{Math.round(svgInfo.height)}):</span>
            {[1, 2, 4].map((s) => (
              <button
                key={s}
                className={`format-pill glass-interactive ${exportScale === s ? 'active' : ''}`}
                onClick={() => setExportScale(s as 1 | 2 | 4)}
              >
                {s}x ({Math.round(svgInfo.width * s)}×{Math.round(svgInfo.height * s)}px)
              </button>
            ))}
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="dl-svg-btn glass-interactive" onClick={() => handleExportRaster('png')}>
                PNG
              </button>
              <button className="dl-svg-btn glass-interactive" onClick={() => handleExportRaster('webp')}>
                WebP
              </button>
              <button className="dl-svg-btn glass-interactive" onClick={() => handleExportRaster('jpeg')}>
                JPEG
              </button>
              <button className="dl-svg-btn glass-interactive" onClick={() => void handleExportFaviconIco()} title="Multi-size 16/32/48/64 binary .ico">
                Favicon .ICO
              </button>
            </div>
          </div>

          <div className="exported-output-card glass-panel">
            <div className="card-top-head">
              <span>{exportFormat.toUpperCase()} Code Snippet</span>
              {exportFormat === 'react' && (
                <input
                  type="text"
                  value={componentName}
                  onChange={(e) => setComponentName(e.target.value)}
                  className="hex-text-input"
                  style={{ width: '140px', marginLeft: 'auto', marginRight: '8px' }}
                  placeholder="ComponentName"
                  title="React TSX Component Name"
                />
              )}
              <button
                className="copy-btn glass-interactive"
                onClick={() => copyToClipboard(exportedSnippet, 'export_snippet')}
              >
                {copiedKey === 'export_snippet' ? <Check size={11} /> : <Copy size={11} />}
                <span>Copy Code</span>
              </button>
            </div>
            <pre className="export-code-pre">
              <code>{exportedSnippet}</code>
            </pre>
          </div>
        </div>
      )}

    </div>
  )
}

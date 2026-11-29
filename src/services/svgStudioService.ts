/**
 * IndoctrinatedEdit - SVG & Asset Studio Service
 * Real-time SVG preview canvas, path optimizer / minifier, palette recolorer, JSX component generator, and sprite sheet builder.
 */

import { utf8ToBase64 } from '../utils/security'

export interface SvgOptimizationResult {
  originalSvg: string
  optimizedSvg: string
  originalSize: number
  optimizedSize: number
  savingsPercentage: number
}

export interface SvgSpriteSymbol {
  id: string
  viewBox: string
  content: string
}

export interface SvgPathCommand {
  type: 'M' | 'L' | 'C' | 'Q' | 'A' | 'Z'
  values: number[]
}

export interface SvgOptimizeOptions {
  precision?: number
  stripMetadata?: boolean
  removeEmptyGroups?: boolean
}

export interface IcoPngEntry {
  width: number
  height: number
  pngBytes: Uint8Array
}

class SvgStudioService {
  private defaultSampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <!-- Indoctrinated Shield Neo-Glow Icon -->
  <defs>
    <linearGradient id="shieldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0A84FF" />
      <stop offset="100%" stop-color="#BF5AF2" />
    </linearGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="3" result="blur" />
      <feComposite in="SourceGraphic" in2="blur" operator="over" />
    </filter>
  </defs>
  <path d="M 50 10 L 85 25 L 85 55 C 85 75 50 90 50 90 C 50 90 15 75 15 55 L 15 25 Z" fill="url(#shieldGrad)" filter="url(#glow)" opacity="0.9" />
  <path d="M 38 50 L 47 59 L 65 38" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
</svg>`

  public getDefaultSvg(): string {
    return this.defaultSampleSvg
  }

  /**
   * Extract canonical width, height, viewBox, and inner markup from an SVG string.
   */
  public extractSvgInfo(svgMarkup: string): {
    width: number
    height: number
    viewBox: string
    innerContent: string
  } {
    const vbMatch = svgMarkup.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)
    const wMatch = svgMarkup.match(/<svg[^>]*\bwidth\s*=\s*["']([0-9.]+)(?:px)?["']/i)
    const hMatch = svgMarkup.match(/<svg[^>]*\bheight\s*=\s*["']([0-9.]+)(?:px)?["']/i)
    let vbW = 100
    let vbH = 100
    if (vbMatch) {
      const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number)
      if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
        vbW = nums[2]
        vbH = nums[3]
      }
    }
    const width = wMatch ? Number(wMatch[1]) || vbW : vbW
    const height = hMatch ? Number(hMatch[1]) || vbH : vbH
    const viewBox = vbMatch ? vbMatch[1].trim() : `0 0 ${width} ${height}`
    const innerContent = svgMarkup
      .replace(/^[\s\S]*?<svg[^>]*>/i, '')
      .replace(/<\/svg>\s*$/i, '')
      .trim()
    return { width, height, viewBox, innerContent }
  }

  /**
   * Optimizes and minifies raw SVG markup (metadata removal, decimal precision rounding, empty-group pruning).
   */
  public optimizeSvg(rawSvg: string, options: SvgOptimizeOptions = {}): SvgOptimizationResult {
    const originalSize = new Blob([rawSvg]).size
    const precision = options.precision ?? 2
    const stripMetadata = options.stripMetadata ?? true
    const removeEmptyGroups = options.removeEmptyGroups ?? true

    let optimized = rawSvg
      .replace(/<\?xml[\s\S]*?\?>/gi, '')
      .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\s+(?:xmlns:)?(?:inkscape|sodipodi|sketch):[a-zA-Z0-9_-]+\s*=\s*["'][^"']*["']/gi, '')

    if (stripMetadata) {
      optimized = optimized
        .replace(/<metadata[\s\S]*?<\/metadata>/gi, '')
        .replace(/<title[\s\S]*?<\/title>/gi, '')
        .replace(/<desc[\s\S]*?<\/desc>/gi, '')
    }

    if (precision >= 0 && precision <= 4) {
      const factor = Math.pow(10, precision)
      optimized = optimized.replace(/\b(d|points)\s*=\s*"([^"]+)"/gi, (_, attr: string, val: string) => {
        const rounded = val.replace(/-?\d+\.\d{3,}/g, (n) => {
          const r = Math.round(parseFloat(n) * factor) / factor
          return String(r)
        })
        return `${attr}="${rounded}"`
      })
    }

    if (removeEmptyGroups) {
      let prev = ''
      while (prev !== optimized) {
        prev = optimized
        optimized = optimized.replace(/<g(?:\s+[^>]*)?>\s*<\/g>|<g(?:\s+[^>]*)?\/>/gi, '')
      }
    }

    optimized = optimized
      .replace(/>\s+</g, '><')
      .replace(/\s{2,}/g, ' ')
      .replace(/;(?="\s*)/g, '')
      .trim()

    const optimizedSize = new Blob([optimized]).size
    const savingsPercentage = originalSize > 0 ? Math.round(((originalSize - optimizedSize) / originalSize) * 1000) / 10 : 0

    return {
      originalSvg: rawSvg,
      optimizedSvg: optimized,
      originalSize,
      optimizedSize,
      savingsPercentage: Math.max(0, savingsPercentage),
    }
  }

  /**
   * Generates a React TypeScript component from SVG markup.
   */
  public generateReactComponent(svgMarkup: string, componentName = 'IconAsset'): string {
    // Strip HTML comments (invalid in JSX), convert multi-hyphen SVG attributes to camelCase, and convert inline style="" to JSX style={{}}
    let jsx = svgMarkup
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\bclass=/g, 'className=')
      .replace(/\bxmlns:xlink=/g, 'xmlnsXlink=')
      .replace(/\bxlink:href=/g, 'xlinkHref=')
      .replace(/\bstyle="([^"]*)"/g, (_, styleStr: string) => {
        const entries = styleStr
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((decl) => {
            const idx = decl.indexOf(':')
            if (idx === -1) return null
            const k = decl
              .slice(0, idx)
              .trim()
              .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
            const v = decl.slice(idx + 1).trim().replace(/'/g, "\\'")
            return `${k}: '${v}'`
          })
          .filter(Boolean)
        return `style={{ ${entries.join(', ')} }}`
      })
      .replace(/\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)=/g, (match, attr: string) => {
        if (attr.startsWith('data-') || attr.startsWith('aria-')) return match
        const camel = attr.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())
        return `${camel}=`
      })

    // Deduplicate width/height on root <svg> before injecting responsive size props
    jsx = jsx.replace(/<svg([^>]*)>/, (_, attrs: string) => {
      const cleanedAttrs = attrs
        .replace(/\s+width\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\s+height\s*=\s*["'][^"']*["']/gi, '')
      return `<svg${cleanedAttrs} width={size ?? props.width} height={size ?? props.height} {...props}>`
    })

    return `import React from 'react'

export interface ${componentName}Props extends React.SVGProps<SVGSVGElement> {
  size?: number | string
}

export const ${componentName}: React.FC<${componentName}Props> = ({ size, ...props }) => {
  return (
    ${jsx.trim()}
  )
}
`
  }

  /**
   * Generates a Vue 3 Single-File Component (.vue) from SVG markup.
   */
  public generateVueComponent(svgMarkup: string): string {
    const cleaned = svgMarkup.replace(/<!--[\s\S]*?-->/g, '').replace(/<svg([^>]*)>/i, (_, attrs: string) => {
      const stripped = attrs
        .replace(/\s+width\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\s+height\s*=\s*["'][^"']*["']/gi, '')
      return `<svg${stripped} :width="size" :height="size" v-bind="$attrs">`
    })
    return `<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>

<template>
  ${cleaned.trim()}
</template>
`
  }

  /**
   * Generates a Svelte 5 component (.svelte) from SVG markup.
   */
  public generateSvelteComponent(svgMarkup: string): string {
    const cleaned = svgMarkup.replace(/<!--[\s\S]*?-->/g, '').replace(/<svg([^>]*)>/i, (_, attrs: string) => {
      const stripped = attrs
        .replace(/\s+width\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\s+height\s*=\s*["'][^"']*["']/gi, '')
      return `<svg${stripped} width={size} height={size} {...rest}>`
    })
    return `<script lang="ts">
  let { size = 24, ...rest } = $props()
</script>

${cleaned.trim()}
`
  }

  /**
   * Converts SVG markup to a UTF-8 safe Base64 Data URI (no deprecated unescape()).
   */
  public toDataUri(svgMarkup: string): string {
    return `data:image/svg+xml;base64,${utf8ToBase64(svgMarkup)}`
  }

  /**
   * Converts SVG markup to CSS background-image snippet.
   */
  public toCssBackground(svgMarkup: string): string {
    const dataUri = this.toDataUri(svgMarkup)
    return `background-image: url("${dataUri}");\nbackground-size: contain;\nbackground-repeat: no-repeat;`
  }

  /**
   * Converts SVG markup to themeable CSS mask-image snippet (tint via background-color: currentColor).
   */
  public toCssMask(svgMarkup: string): string {
    const dataUri = this.toDataUri(svgMarkup)
    return `background-color: currentColor;\n-webkit-mask: url("${dataUri}") no-repeat center / contain;\nmask: url("${dataUri}") no-repeat center / contain;`
  }

  /**
   * Discover all unique fill, stroke, and stop-color values used inside an SVG.
   */
  public extractColors(svgMarkup: string): string[] {
    return Array.from(
      new Set(
        (svgMarkup.match(/(?:fill|stroke|stop-color)\s*=\s*["']([^"']+)["']/gi) || [])
          .map((m) => m.replace(/^(?:fill|stroke|stop-color)\s*=\s*["']|["']$/gi, '').trim())
          .filter((c) => c && c !== 'none' && c !== 'transparent' && !c.startsWith('url('))
      )
    )
  }

  /**
   * Replace an arbitrary map of colors across fill, stroke, and stop-color attributes.
   */
  public swapColorMap(svgMarkup: string, colorMap: Record<string, string>): string {
    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let out = svgMarkup
    for (const [orig, next] of Object.entries(colorMap)) {
      if (!orig || !next || orig === next) continue
      out = out.replace(
        new RegExp(`(stop-color|fill|stroke)\\s*=\\s*["']${escapeRe(orig)}["']`, 'gi'),
        `$1="${next}"`
      )
    }
    return out
  }

  /**
   * Encode rasterized PNG frames into a real binary Windows/Web multi-size `.ico` file (ICONDIR + ICONDIRENTRY + PNG payloads).
   */
  public encodePngBuffersToIco(entries: IcoPngEntry[]): Uint8Array {
    const count = entries.length
    const headerSize = 6 + count * 16
    const totalPayload = entries.reduce((sum, e) => sum + e.pngBytes.length, 0)
    const out = new Uint8Array(headerSize + totalPayload)
    const view = new DataView(out.buffer)

    // ICONDIR
    view.setUint16(0, 0, true) // Reserved
    view.setUint16(2, 1, true) // Type: 1 = ICO
    view.setUint16(4, count, true) // Image count

    let offset = headerSize
    for (let i = 0; i < count; i++) {
      const entry = entries[i]
      const dirPos = 6 + i * 16
      out[dirPos] = entry.width >= 256 ? 0 : entry.width
      out[dirPos + 1] = entry.height >= 256 ? 0 : entry.height
      out[dirPos + 2] = 0 // Color count (0 for >=8bpp)
      out[dirPos + 3] = 0 // Reserved
      view.setUint16(dirPos + 4, 1, true) // Color planes
      view.setUint16(dirPos + 6, 32, true) // Bits per pixel
      view.setUint32(dirPos + 8, entry.pngBytes.length, true) // Bytes in res
      view.setUint32(dirPos + 12, offset, true) // Image offset

      out.set(entry.pngBytes, offset)
      offset += entry.pngBytes.length
    }
    return out
  }

  /**
   * Dynamically recolor fills, strokes, and gradient stops in ANY SVG (not limited to sample colors).
   */
  public recolorSvg(svgMarkup: string, primaryColor: string, secondaryColor?: string): string {
    // Discover unique hex/rgb colors present in the SVG in order of appearance
    const colorMatches = Array.from(
      new Set(
        (svgMarkup.match(/(?:fill|stroke|stop-color)\s*=\s*["']([^"']+)["']/gi) || [])
          .map((m) => m.replace(/^(?:fill|stroke|stop-color)\s*=\s*["']|["']$/gi, '').trim())
          .filter((c) => c && c !== 'none' && c !== 'transparent' && !c.startsWith('url('))
      )
    )

    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let recolored = svgMarkup

    const firstTarget = colorMatches.find((c) => c.toLowerCase() === '#0a84ff') || colorMatches[0]
    const secondTarget =
      colorMatches.find((c) => c.toLowerCase() === '#bf5af2') ||
      colorMatches.find((c) => c !== firstTarget)

    if (primaryColor && firstTarget) {
      recolored = recolored.replace(
        new RegExp(`(stop-color|fill|stroke)\\s*=\\s*["']${escapeRe(firstTarget)}["']`, 'gi'),
        `$1="${primaryColor}"`
      )
    }
    if (secondaryColor && secondTarget) {
      recolored = recolored.replace(
        new RegExp(`(stop-color|fill|stroke)\\s*=\\s*["']${escapeRe(secondTarget)}["']`, 'gi'),
        `$1="${secondaryColor}"`
      )
    }
    return recolored
  }

  /**
   * Generates a sprite sheet from multiple SVG symbols (automatically strips outer `<svg>` wrapper if passed).
   */
  public generateSpriteSheet(symbols: SvgSpriteSymbol[]): string {
    const symbolTags = symbols
      .map((s) => {
        const cleaned = s.content.trim().startsWith('<svg')
          ? this.extractSvgInfo(s.content).innerContent
          : s.content.trim()
        return `  <symbol id="${s.id}" viewBox="${s.viewBox}">\n    ${cleaned}\n  </symbol>`
      })
      .join('\n')

    return `<svg xmlns="http://www.w3.org/2000/svg" style="display: none;">\n${symbolTags}\n</svg>`
  }

  /**
   * Parse SVG path commands (M, L, H, V, C, S, Q, T, A, Z and lowercase relative variants) into normalized editable commands.
   */
  public parsePathCommands(d: string): SvgPathCommand[] {
    const cmds: SvgPathCommand[] = []
    const tokenRe = /([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g
    let m: RegExpExecArray | null
    let curX = 0
    let curY = 0
    let startX = 0
    let startY = 0
    let prevCtrlX = 0
    let prevCtrlY = 0
    let prevType = ''

    while ((m = tokenRe.exec(d)) !== null) {
      const rawType = m[1]
      const upper = rawType.toUpperCase()
      const isRel = rawType !== upper
      const nums = (m[2].match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || []).map(Number)
      const round = (n: number) => Math.round(n * 10) / 10

      if (upper === 'Z') {
        cmds.push({ type: 'Z', values: [] })
        curX = startX
        curY = startY
        prevType = 'Z'
        continue
      }
      if (upper === 'H') {
        for (const v of nums) {
          curX = isRel ? curX + v : v
          cmds.push({ type: 'L', values: [round(curX), round(curY)] })
          prevType = 'L'
        }
        continue
      }
      if (upper === 'V') {
        for (const v of nums) {
          curY = isRel ? curY + v : v
          cmds.push({ type: 'L', values: [round(curX), round(curY)] })
          prevType = 'L'
        }
        continue
      }
      if (upper === 'S') {
        for (let i = 0; i + 4 <= nums.length; i += 4) {
          const c1x = prevType === 'C' ? 2 * curX - prevCtrlX : curX
          const c1y = prevType === 'C' ? 2 * curY - prevCtrlY : curY
          const c2x = (isRel ? curX : 0) + nums[i]
          const c2y = (isRel ? curY : 0) + nums[i + 1]
          const x = (isRel ? curX : 0) + nums[i + 2]
          const y = (isRel ? curY : 0) + nums[i + 3]
          prevCtrlX = c2x
          prevCtrlY = c2y
          curX = x
          curY = y
          cmds.push({ type: 'C', values: [c1x, c1y, c2x, c2y, x, y].map(round) })
          prevType = 'C'
        }
        continue
      }
      if (upper === 'T') {
        for (let i = 0; i + 2 <= nums.length; i += 2) {
          const cx = prevType === 'Q' ? 2 * curX - prevCtrlX : curX
          const cy = prevType === 'Q' ? 2 * curY - prevCtrlY : curY
          const x = (isRel ? curX : 0) + nums[i]
          const y = (isRel ? curY : 0) + nums[i + 1]
          prevCtrlX = cx
          prevCtrlY = cy
          curX = x
          curY = y
          cmds.push({ type: 'Q', values: [cx, cy, x, y].map(round) })
          prevType = 'Q'
        }
        continue
      }
      if (upper === 'A') {
        for (let i = 0; i + 7 <= nums.length; i += 7) {
          const chunk = nums.slice(i, i + 7)
          chunk[5] = (isRel ? curX : 0) + chunk[5]
          chunk[6] = (isRel ? curY : 0) + chunk[6]
          curX = chunk[5]
          curY = chunk[6]
          cmds.push({ type: 'A', values: chunk.map(round) })
          prevType = 'A'
        }
        continue
      }

      const arity = upper === 'C' ? 6 : upper === 'Q' ? 4 : 2
      for (let i = 0; i + arity <= nums.length; i += arity) {
        const chunk = nums.slice(i, i + arity)
        if (isRel) {
          for (let k = 0; k < chunk.length; k += 2) {
            chunk[k] += curX
            chunk[k + 1] += curY
          }
        }
        if (upper === 'C') {
          prevCtrlX = chunk[2]
          prevCtrlY = chunk[3]
        } else if (upper === 'Q') {
          prevCtrlX = chunk[0]
          prevCtrlY = chunk[1]
        }
        curX = chunk[chunk.length - 2]
        curY = chunk[chunk.length - 1]
        const cmdType = (upper === 'M' && i > 0 ? 'L' : upper) as SvgPathCommand['type']
        if (cmdType === 'M') {
          startX = curX
          startY = curY
        }
        prevType = cmdType
        cmds.push({ type: cmdType, values: chunk.map(round) })
      }
    }
    return cmds
  }

  /**
   * Serialize parsed SvgPathCommand[] back to an SVG `d` attribute string.
   */
  public serializePathCommands(cmds: SvgPathCommand[]): string {
    return cmds
      .map((c) => (c.type === 'Z' ? 'Z' : `${c.type} ${c.values.map((v) => Math.round(v * 10) / 10).join(' ')}`))
      .join(' ')
  }
}

export const svgStudioService = new SvgStudioService()

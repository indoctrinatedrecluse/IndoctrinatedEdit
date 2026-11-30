import { escapeHtml, sanitizeHtml } from './security'

export interface MarkdownSegment {
  type: 'code' | 'markdown'
  content: string
  lang?: string
  isStreamingUnclosed?: boolean
}

/**
 * Splits a Markdown document (including actively streaming responses) into
 * fenced code blocks and prose/structural Markdown segments.
 * Handles unclosed trailing ``` fences gracefully while streaming.
 */
export function splitMarkdownSegments(markdown: string): MarkdownSegment[] {
  if (!markdown) return []

  const segments: MarkdownSegment[] = []
  const lines = markdown.split(/\r?\n/)
  let textBuffer: string[] = []
  let inCode = false
  let codeLang = ''
  let codeBuffer: string[] = []

  const flushText = () => {
    if (textBuffer.length > 0) {
      segments.push({ type: 'markdown', content: textBuffer.join('\n') })
      textBuffer = []
    }
  }

  for (const line of lines) {
    const trimmedStart = line.trimStart()
    if (!inCode) {
      const openMatch = trimmedStart.match(/^```([\w.+-]*)\s*$/)
      if (openMatch) {
        flushText()
        inCode = true
        codeLang = openMatch[1] || ''
        codeBuffer = []
        continue
      }
      textBuffer.push(line)
    } else {
      if (/^```\s*$/.test(trimmedStart)) {
        segments.push({
          type: 'code',
          lang: codeLang || 'code',
          content: codeBuffer.join('\n'),
        })
        inCode = false
        codeLang = ''
        codeBuffer = []
        continue
      }
      codeBuffer.push(line)
    }
  }

  if (inCode) {
    segments.push({
      type: 'code',
      lang: codeLang || 'code',
      content: codeBuffer.join('\n'),
      isStreamingUnclosed: true,
    })
  } else {
    flushText()
  }

  return segments
}

/**
 * Formats inline Markdown (links, file paths, bold, italic, strikethrough, inline code)
 * while protecting inline code spans from emphasis transformations.
 */
export function formatInlineMarkdown(text: string): string {
  if (!text) return ''

  const codePlaceholders: string[] = []

  // Extract inline code spans first so underscores/asterisks inside `foo_bar` are never mangled
  const withCodeTokens = escapeHtml(text).replace(/`([^`]+)`/g, (_, rawCode: string) => {
    const pathMatch = rawCode.match(/^([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+)(?::(\d+))?$/)
    const rendered = pathMatch
      ? `<code class="md-inline-code inline-code md-file-chip" data-file-path="${pathMatch[1]}" data-line="${pathMatch[2] || ''}" title="Open ${pathMatch[1]}">${rawCode}</code>`
      : `<code class="md-inline-code inline-code">${rawCode}</code>`
    const idx = codePlaceholders.length
    codePlaceholders.push(rendered)
    return `\u0000CODE_${idx}\u0000`
  })

  const formatted = withCodeTokens
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        return `<a class="md-link" href="${href}" target="_blank" rel="noreferrer noopener">${label}</a>`
      }
      const m = href.match(/^(.+?)(?::(\d+))?$/)
      const fp = m?.[1] || href
      const ln = m?.[2] || ''
      return `<a class="md-file-link" href="#" data-file-path="${fp}" data-line="${ln}">${label}</a>`
    })
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\w])\*([^*]+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_]+?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/\u0000CODE_(\d+)\u0000/g, (_, idxStr: string) => codePlaceholders[Number(idxStr)] || '')

  return sanitizeHtml(formatted)
}

/**
 * Renders structural + inline Markdown prose to sanitized HTML:
 * supports headings (#..######), GFM tables, blockquotes, horizontal rules,
 * task lists (- [ ] / - [x]), unordered & ordered lists, and paragraphs.
 */
export function renderMarkdownBlock(markdown: string): string {
  if (!markdown) return ''
  const lines = markdown.split(/\r?\n/)
  const html: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Headings (# .. ######)
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (hMatch) {
      const level = Math.min(6, hMatch[1].length)
      html.push(`<h${level} class="md-heading md-h${level}">${formatInlineMarkdown(hMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Horizontal rule
    if (/^(?:[-*_]){3,}$/.test(trimmed)) {
      html.push('<hr class="md-hr" />')
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(formatInlineMarkdown(lines[i].trim().replace(/^>\s?/, '')))
        i++
      }
      html.push(`<blockquote class="md-blockquote">${quoteLines.join('<br/>')}</blockquote>`)
      continue
    }

    // GFM Markdown Table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => formatInlineMarkdown(c.trim()))
      const headers = parseCells(lines[i])
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseCells(lines[i]))
        i++
      }
      const thHtml = headers.map((h) => `<th>${h}</th>`).join('')
      const bodyHtml = rows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')
      html.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`
      )
      continue
    }

    // Task or Unordered list (- [ ], - [x], -, *, +)
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      let hasTaskItems = false
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].trim().replace(/^[-*+]\s+/, '')
        const taskMatch = rawItem.match(/^\[( |x|X)\]\s+(.*)$/)
        if (taskMatch) {
          hasTaskItems = true
          const checked = taskMatch[1].toLowerCase() === 'x'
          items.push(
            `<li class="md-task-item"><input type="checkbox" disabled ${checked ? 'checked' : ''} /><span>${formatInlineMarkdown(taskMatch[2])}</span></li>`
          )
        } else {
          items.push(`<li>${formatInlineMarkdown(rawItem)}</li>`)
        }
        i++
      }
      html.push(`<ul class="md-list ${hasTaskItems ? 'md-task-list' : ''}">${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`)
        i++
      }
      html.push(`<ol class="md-list md-ol">${items.join('')}</ol>`)
      continue
    }

    // Paragraph (coalesce consecutive plain text lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const nextTrimmed = lines[i].trim()
      if (
        !nextTrimmed ||
        /^(#{1,6})\s+/.test(nextTrimmed) ||
        /^(?:[-*_]){3,}$/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        (nextTrimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])) ||
        /^[-*+]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed)
      ) {
        break
      }
      paraLines.push(formatInlineMarkdown(lines[i]))
      i++
    }
    if (paraLines.length > 0) {
      html.push(`<p class="md-paragraph">${paraLines.join('<br/>')}</p>`)
    }
  }

  return sanitizeHtml(html.join(''))
}

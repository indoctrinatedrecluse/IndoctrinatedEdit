import * as monaco from 'monaco-editor'
import { ExtensionManifest } from '../extensionTypes'
import { goSnippets } from './goSnippets'
import { toolchainService } from '../../services/toolchainService'

export const goExtensionManifest: ExtensionManifest = {
  id: 'indoctrinated.ext.go-pack',
  name: 'Go Universal Suite & Toolchain',
  version: '1.0.0',
  description: 'Complete Go language support with rich snippets for Gin, Fiber, Echo, GORM, Cobra, and auto-detecting compiler toolchains.',
  author: 'indoctrinatedrecluse',
  category: 'Languages',
  iconName: 'Zap',
  status: 'Active',
  type: 'Built-in',
  snippetsCount: goSnippets.length,
  languages: [
    {
      id: 'go',
      extensions: ['.go'],
      aliases: ['Go', 'golang'],
      mimetypes: ['text/x-go'],
      snippets: goSnippets,
    },
  ],
}


export function registerGoExtension(monacoInstance: typeof monaco) {
  if (!monacoInstance) return

  // Register completion items for Go
  monacoInstance.languages.registerCompletionItemProvider('go', {
    provideCompletionItems: (model, position) => {
      const word = model.getWordUntilPosition(position)
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      }

      const suggestions: monaco.languages.CompletionItem[] = goSnippets.map((snippet) => ({
        label: snippet.label,
        kind: monacoInstance.languages.CompletionItemKind.Snippet,
        detail: snippet.detail || 'Go Snippet',
        documentation: snippet.documentation,
        insertText: snippet.insertText,
        insertTextRules: monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range,
      }))

      return { suggestions }
    },
  })

  // Trigger background compiler detection and notify if missing
  triggerGoToolchainCheck()
}

export function triggerGoToolchainCheck() {
  toolchainService.watchMissingToolchain({
    toolchainId: 'toolchain.go',
    extensionName: 'Go Universal Suite',
    compilerLabel: 'go',
    downloadUrl: 'https://go.dev/dl/',
  })
}

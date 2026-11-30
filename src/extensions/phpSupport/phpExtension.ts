import * as monaco from 'monaco-editor'
import { ExtensionManifest } from '../extensionTypes'
import { phpSnippets } from './phpSnippets'
import { toolchainService } from '../../services/toolchainService'

export const phpExtensionManifest: ExtensionManifest = {
  id: 'indoctrinated.ext.php-laravel-pack',
  name: 'PHP & Laravel Ecosystem Suite',
  version: '1.0.0',
  description: 'Comprehensive PHP & Laravel 11/12 extension with Eloquent, API controllers, migrations, Pest/PHPUnit tests, and PHP/Composer runtime detection.',
  author: 'indoctrinatedrecluse',
  category: 'Languages',
  iconName: 'Code2',
  status: 'Active',
  type: 'Built-in',
  snippetsCount: phpSnippets.length,
  languages: [
    {
      id: 'php',
      extensions: ['.php', '.phtml', '.blade.php'],
      aliases: ['PHP', 'php', 'laravel'],
      mimetypes: ['text/x-php', 'application/x-php'],
      snippets: phpSnippets,
    },
  ],
}


export function registerPhpExtension(monacoInstance: typeof monaco): monaco.IDisposable[] {
  if (!monacoInstance) return []

  const disposables: monaco.IDisposable[] = []
  const phpCodeSnippets = phpSnippets.filter((s) => s.label !== 'composer-json')
  const composerSnippets = phpSnippets.filter((s) => s.label === 'composer-json')

  const makeProvider = (list: typeof phpSnippets) => ({
    provideCompletionItems: (model: monaco.editor.ITextModel, position: monaco.Position) => {
      const word = model.getWordUntilPosition(position)
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      }

      const suggestions: monaco.languages.CompletionItem[] = list.map((snippet) => ({
        label: snippet.label,
        kind: monacoInstance.languages.CompletionItemKind.Snippet,
        detail: snippet.detail || 'PHP / Laravel Snippet',
        documentation: snippet.documentation,
        insertText: snippet.insertText,
        insertTextRules: monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range,
      }))

      return { suggestions }
    },
  })

  const d1 = monacoInstance.languages.registerCompletionItemProvider('php', makeProvider(phpCodeSnippets))
  if (d1) disposables.push(d1)
  if (composerSnippets.length > 0) {
    const d2 = monacoInstance.languages.registerCompletionItemProvider('json', makeProvider(composerSnippets))
    if (d2) disposables.push(d2)
  }

  triggerPhpToolchainCheck()
  return disposables
}

export function triggerPhpToolchainCheck() {
  toolchainService.watchMissingToolchain({
    toolchainId: 'toolchain.php',
    extensionName: 'PHP & Laravel Ecosystem Suite',
    compilerLabel: 'php / composer',
    downloadUrl: 'https://www.php.net/downloads',
  })
}

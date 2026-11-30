import * as monaco from 'monaco-editor'
import { ExtensionManifest } from '../extensionTypes'
import { rustSnippets } from './rustSnippets'
import { toolchainService } from '../../services/toolchainService'

export const rustExtensionManifest: ExtensionManifest = {
  id: 'indoctrinated.ext.rust-pack',
  name: 'Rust & Cargo Ecosystem Extension',
  version: '1.0.0',
  description: 'Rich Rust development pack with snippets for Tokio, Axum, Actix-Web, Clap, Serde, and auto-detecting Cargo/rustc toolchains.',
  author: 'indoctrinatedrecluse',
  category: 'Languages',
  iconName: 'Cpu',
  status: 'Active',
  type: 'Built-in',
  snippetsCount: rustSnippets.length,
  languages: [
    {
      id: 'rust',
      extensions: ['.rs'],
      aliases: ['Rust', 'rust', 'rs'],
      mimetypes: ['text/x-rust'],
      snippets: rustSnippets,
    },
  ],
}


export function registerRustExtension(monacoInstance: typeof monaco) {
  if (!monacoInstance) return

  // Register completion items for Rust
  monacoInstance.languages.registerCompletionItemProvider('rust', {
    provideCompletionItems: (model, position) => {
      const word = model.getWordUntilPosition(position)
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      }

      const suggestions: monaco.languages.CompletionItem[] = rustSnippets.map((snippet) => ({
        label: snippet.label,
        kind: monacoInstance.languages.CompletionItemKind.Snippet,
        detail: snippet.detail || 'Rust Snippet',
        documentation: snippet.documentation,
        insertText: snippet.insertText,
        insertTextRules: monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range,
      }))

      return { suggestions }
    },
  })

  // Trigger background compiler detection and notify if missing
  triggerRustToolchainCheck()
}

export function triggerRustToolchainCheck() {
  toolchainService.watchMissingToolchain({
    toolchainId: 'toolchain.rust',
    extensionName: 'Rust Ecosystem Extension',
    compilerLabel: 'rustc / cargo',
    downloadUrl: 'https://rustup.rs',
  })
}

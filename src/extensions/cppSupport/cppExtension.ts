import * as monaco from 'monaco-editor'
import { ExtensionManifest } from '../extensionTypes'
import { cppSnippets } from './cppSnippets'
import { toolchainService } from '../../services/toolchainService'

export const cppExtensionManifest: ExtensionManifest = {
  id: 'indoctrinated.ext.cpp-pack',
  name: 'C/C++ Universal Engine & Toolchain',
  version: '1.0.0',
  description: 'Comprehensive C/C++ language services with modern C++20/C++23 features, POSIX, AVX2 SIMD, Raylib, Crow, ImGui, and CMake snippets.',
  author: 'indoctrinatedrecluse',
  category: 'Languages',
  iconName: 'Terminal',
  status: 'Active',
  type: 'Built-in',
  snippetsCount: cppSnippets.length,
  languages: [
    {
      id: 'cpp',
      extensions: ['.cpp', '.cxx', '.cc', '.c++', '.hpp', '.hxx', '.hh', '.h++', '.ixx', '.cppm'],
      aliases: ['C++', 'cpp', 'cplusplus'],
      mimetypes: ['text/x-c++src', 'text/x-c++hdr'],
      snippets: cppSnippets.filter((s) => s.label !== 'cmake-project'),
    },
    {
      id: 'c',
      extensions: ['.c', '.h'],
      aliases: ['C', 'c'],
      mimetypes: ['text/x-csrc', 'text/x-chdr'],
      snippets: cppSnippets.filter((s) => s.label !== 'cmake-project'),
    },
    {
      id: 'cmake',
      extensions: ['.cmake'],
      aliases: ['CMake', 'cmake'],
      snippets: cppSnippets.filter((s) => s.label === 'cmake-project'),
    },
  ],
}


export function registerCppExtension(monacoInstance: typeof monaco): monaco.IDisposable[] {
  if (!monacoInstance) return []

  const disposables: monaco.IDisposable[] = []
  const cppCodeSnippets = cppSnippets.filter((s) => s.label !== 'cmake-project')
  const cmakeSnippets = cppSnippets.filter((s) => s.label === 'cmake-project')

  const makeProvider = (list: typeof cppSnippets) => ({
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
        detail: snippet.detail || 'C/C++ Snippet',
        documentation: snippet.documentation,
        insertText: snippet.insertText,
        insertTextRules: monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range,
      }))

      return { suggestions }
    },
  })

  const d1 = monacoInstance.languages.registerCompletionItemProvider('cpp', makeProvider(cppCodeSnippets))
  const d2 = monacoInstance.languages.registerCompletionItemProvider('c', makeProvider(cppCodeSnippets))
  if (d1) disposables.push(d1)
  if (d2) disposables.push(d2)
  if (cmakeSnippets.length > 0) {
    const d3 = monacoInstance.languages.registerCompletionItemProvider('cmake', makeProvider(cmakeSnippets))
    if (d3) disposables.push(d3)
  }

  // Trigger background compiler detection and notify if missing
  triggerCppToolchainCheck()
  return disposables
}

export function triggerCppToolchainCheck() {
  toolchainService.watchMissingToolchain({
    toolchainId: 'toolchain.cpp',
    extensionName: 'C/C++ Universal Engine',
    compilerLabel: 'g++ / clang++ / cl',
    downloadUrl: 'https://www.msys2.org/',
  })
}

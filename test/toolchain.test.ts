import { describe, it, expect } from 'vitest'
import {
  DEFAULT_TOOLCHAINS,
  detectToolchain,
  detectAllToolchains,
  detectCompilerFlavor,
  findExecutable,
  expandEnvTemplate,
  expandWildcardDirPattern,
  getSystemPathDiagnostics,
} from '../electron/toolchain-service'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ToolchainService } from '../src/services/toolchainService'
import { notificationService } from '../src/services/notificationService'
import { ToolchainDefinition } from '../packages/sdk/types'

describe('Compiler & SDK Auto-Detection Framework', () => {
  it('should define comprehensive default toolchains', () => {
    expect(DEFAULT_TOOLCHAINS.length).toBeGreaterThanOrEqual(8)
    const languages = DEFAULT_TOOLCHAINS.map((t) => t.language)
    expect(languages).toContain('javascript')
    expect(languages).toContain('typescript')
    expect(languages).toContain('python')
    expect(languages).toContain('rust')
    expect(languages).toContain('go')
    expect(languages).toContain('cpp')
    expect(languages).toContain('git')

    for (const toolchain of DEFAULT_TOOLCHAINS) {
      expect(toolchain.id).toMatch(/^toolchain\.[a-z0-9_]+$/)
      expect(toolchain.name).toBeDefined()
      expect(toolchain.binaryNames.length).toBeGreaterThan(0)
      expect(toolchain.downloadUrl).toMatch(/^https?:\/\//)
      expect(toolchain.wellKnownPaths?.win32?.length).toBeGreaterThan(0)
      expect(toolchain.wellKnownPaths?.darwin?.length).toBeGreaterThan(0)
      expect(toolchain.wellKnownPaths?.linux?.length).toBeGreaterThan(0)
    }
  })

  it('should locate installed system executables (e.g. node, git)', async () => {
    const nodePath = await findExecutable('node')
    expect(nodePath).toBeDefined()
    expect(nodePath).not.toBeNull()
    expect(typeof nodePath).toBe('string')

    const gitPath = await findExecutable('git')
    expect(gitPath).toBeDefined()
    expect(gitPath).not.toBeNull()
  })

  it('should detect Node.js runtime and parse semantic version', async () => {
    const nodeDef = DEFAULT_TOOLCHAINS.find((t) => t.id === 'toolchain.node')!
    const result = await detectToolchain(nodeDef)

    expect(result.found).toBe(true)
    expect(result.binaryName).toBe('node')
    expect(result.path).toBeDefined()
    expect(result.version).toMatch(/^[0-9]+\.[0-9]+/)
    expect(result.lastChecked).toBeGreaterThan(0)
  })

  it('should return found=false for non-existent dummy toolchain', async () => {
    const dummyDef: ToolchainDefinition = {
      id: 'toolchain.non_existent_compiler',
      name: 'Non Existent Compiler',
      language: 'unknown',
      binaryNames: ['non_existent_compiler_xyz_999'],
    }

    const result = await detectToolchain(dummyDef)
    expect(result.found).toBe(false)
    expect(result.path).toBeUndefined()
  })

  it('should allow dynamic registration and unregistration in ToolchainService', () => {
    const service = new ToolchainService()
    const customDef: ToolchainDefinition = {
      id: 'toolchain.kotlin',
      name: 'Kotlin Compiler (kotlinc)',
      language: 'kotlin',
      binaryNames: ['kotlinc'],
      versionFlag: '-version',
    }

    service.registerToolchain(customDef)
    const defs = service.getDefinitions()
    expect(defs.some((d) => d.id === 'toolchain.kotlin')).toBe(true)

    service.unregisterToolchain('toolchain.kotlin')
    const updatedDefs = service.getDefinitions()
    expect(updatedDefs.some((d) => d.id === 'toolchain.kotlin')).toBe(false)
  })

  it('should safely execute all extension toolchain triggers without TDZ errors', async () => {
    const { triggerGoToolchainCheck } = await import('../src/extensions/goSupport/goExtension')
    const { triggerRustToolchainCheck } = await import('../src/extensions/rustSupport/rustExtension')
    const { triggerCppToolchainCheck } = await import('../src/extensions/cppSupport/cppExtension')
    const { triggerPythonToolchainCheck } = await import('../src/extensions/pythonSupport/pythonExtension')
    const { triggerJavaToolchainCheck } = await import('../src/extensions/javaSupport/javaExtension')
    const { triggerDotnetToolchainCheck } = await import('../src/extensions/dotnetSupport/dotnetExtension')
    const { triggerPhpToolchainCheck } = await import('../src/extensions/phpSupport/phpExtension')
    const { triggerAngularToolchainCheck } = await import('../src/extensions/angularSupport/angularExtension')
    const { triggerReactToolchainCheck } = await import('../src/extensions/reactSupport/reactExtension')
    const { triggerFlutterToolchainCheck } = await import('../src/extensions/flutterSupport/flutterExtension')
    const { triggerRubyToolchainCheck } = await import('../src/extensions/rubySupport/rubyExtension')
    const { triggerNodeToolchainCheck } = await import('../src/extensions/nodeSupport/nodeExtension')

    expect(() => {
      triggerGoToolchainCheck()
      triggerRustToolchainCheck()
      triggerCppToolchainCheck()
      triggerPythonToolchainCheck()
      triggerJavaToolchainCheck()
      triggerDotnetToolchainCheck()
      triggerPhpToolchainCheck()
      triggerAngularToolchainCheck()
      triggerReactToolchainCheck()
      triggerFlutterToolchainCheck()
      triggerRubyToolchainCheck()
      triggerNodeToolchainCheck()
    }).not.toThrow()
  })

  it('expands environment placeholders case-insensitively across platforms', () => {
    const expanded = expandEnvTemplate('%CUSTOM_TOOL_DIR%\\bin', {
      custom_tool_dir: 'C:\\MinGW',
    } as NodeJS.ProcessEnv)
    expect(expanded).toBe('C:\\MinGW\\bin')
  })

  it('identifies diverse C/C++ compiler distributions (TDM-GCC, MinGW, WinLibs, MSYS2, Clang, MSVC)', () => {
    expect(detectCompilerFlavor('g++.exe (tdm64-1) 10.3.0', 'g++', 'C:\\TDM-GCC-64\\bin\\g++.exe')).toBe('TDM-GCC')
    expect(detectCompilerFlavor('g++.exe (MinGW.org GCC-6.3.0-1) 6.3.0', 'g++', 'C:\\MinGW\\bin\\g++.exe')).toBe('MinGW.org GCC')
    expect(detectCompilerFlavor('g++.exe (MinGW-W64 x86_64-ucrt-posix-seh, built by Brecht Sanders) 13.2.0', 'g++', 'C:\\winlibs\\bin\\g++.exe')).toBe('WinLibs MinGW-w64')
    expect(detectCompilerFlavor('g++.exe (Rev3, Built by MSYS2 project) 13.2.0', 'g++', 'C:\\msys64\\ucrt64\\bin\\g++.exe')).toBe('MSYS2 UCRT64')
    expect(detectCompilerFlavor('clang version 18.1.8', 'clang++', 'C:\\Program Files\\LLVM\\bin\\clang++.exe')).toBe('LLVM Clang')
    expect(detectCompilerFlavor('Microsoft (R) C/C++ Optimizing Compiler Version 19.38.33133', 'cl', 'cl.exe')).toBe('MSVC')
  })

  it('identifies multi-language runtime sources and package-manager origins', () => {
    expect(detectCompilerFlavor('Python 3.12.2 | packaged by Anaconda, Inc.', 'python', 'C:\\Users\\u\\anaconda3\\python.exe')).toBe('Anaconda Python')
    expect(detectCompilerFlavor('v22.11.0', 'node', 'C:\\Users\\u\\AppData\\Roaming\\nvm\\v22.11.0\\node.exe')).toBe('nvm')
    expect(detectCompilerFlavor('OpenJDK 64-Bit Server VM Temurin-21.0.2', 'java', 'C:\\Program Files\\Eclipse Adoptium\\jdk-21\\bin\\java.exe')).toBe('Eclipse Temurin')
    expect(detectCompilerFlavor('GNU bash, version 5.2.21', 'bash', 'C:\\Program Files\\Git\\bin\\bash.exe')).toBe('Git Bash')
    expect(detectCompilerFlavor('PowerShell 7.4.5', 'pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('PowerShell Core')
    expect(detectCompilerFlavor('OpenTofu v1.8.0', 'tofu', 'C:\\Program Files\\OpenTofu\\tofu.exe')).toBe('OpenTofu')
    expect(detectCompilerFlavor('podman version 5.1.0', 'podman', '/opt/homebrew/bin/podman')).toBe('Podman')
    expect(detectCompilerFlavor('zig 0.13.0', 'zig', 'C:\\Users\\u\\scoop\\apps\\zig\\current\\zig.exe')).toBe('Scoop')
    expect(detectCompilerFlavor('go1.23.0', 'go', 'C:\\ProgramData\\chocolatey\\bin\\go.exe')).toBe('Chocolatey')
  })

  it('preserves canonical wellKnownPaths when extensions re-register a toolchain ID', () => {
    const svc = new ToolchainService()
    const before = svc.getDefinitions().find((d) => d.id === 'toolchain.zig')!
    expect(before.wellKnownPaths?.win32?.length).toBeGreaterThan(0)

    svc.registerToolchain({
      id: 'toolchain.zig',
      name: 'Zig Compiler & Toolchain',
      language: 'zig',
      binaryNames: ['zig'],
      versionFlag: 'version',
      versionPattern: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    })

    const after = svc.getDefinitions().find((d) => d.id === 'toolchain.zig')!
    expect(after.wellKnownPaths?.win32?.length).toBe(before.wellKnownPaths?.win32?.length)
    expect(after.downloadUrl).toBe(before.downloadUrl)
  })

  it('expands wildcard versioned toolchain directory patterns dynamically', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ie-tc-wildcard-'))
    try {
      await fs.mkdir(path.join(tmpRoot, 'TDM-GCC-64', 'bin'), { recursive: true })
      await fs.mkdir(path.join(tmpRoot, 'TDM-GCC-32', 'bin'), { recursive: true })

      const matches = await expandWildcardDirPattern(path.join(tmpRoot, 'TDM-GCC-*', 'bin'))
      expect(matches.length).toBe(2)
      expect(matches[0]).toBe(path.join(tmpRoot, 'TDM-GCC-64', 'bin'))
      expect(matches[1]).toBe(path.join(tmpRoot, 'TDM-GCC-32', 'bin'))
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('captures OS PATH diagnostics and detects installed C/C++ compiler when present', async () => {
    const diag = await getSystemPathDiagnostics(true)
    expect(diag.mergedPathDirs.length).toBeGreaterThan(0)

    const gppPath = await findExecutable('g++')
    const cppDef = DEFAULT_TOOLCHAINS.find((t) => t.id === 'toolchain.cpp')!
    const result = await detectToolchain(cppDef)

    if (gppPath) {
      expect(result.found).toBe(true)
      expect(result.path).toBeDefined()
      expect(result.version).toMatch(/^[0-9]+\.[0-9]+/)
      expect(result.resolvedVia).toBeDefined()
    } else {
      expect(typeof result.found).toBe('boolean')
    }
  })

  it('supports explicit custom binary overrides with resolvedVia=custom', async () => {
    const customDef: ToolchainDefinition = {
      id: 'toolchain.custom_node',
      name: 'Custom Node Runtime',
      language: 'javascript',
      binaryNames: ['definitely_missing_binary_alias_xyz'],
      versionFlag: '--version',
    }

    const result = await detectToolchain(customDef, {
      customPath: process.execPath,
      source: 'live',
    })

    expect(result.found).toBe(true)
    expect(result.resolvedVia).toBe('custom')
    expect(result.path).toBe(process.execPath)
    expect(result.version).toMatch(/^[0-9]+\.[0-9]+/)
  })

  it('runs detectAllToolchains over DEFAULT_TOOLCHAINS with bounded concurrency and progress events', async () => {
    const progressUpdates: number[] = []
    const results = await detectAllToolchains(DEFAULT_TOOLCHAINS, {
      source: 'startup',
      concurrency: 6,
      onProgress: ({ completed }) => progressUpdates.push(completed),
    })

    expect(results.length).toBe(DEFAULT_TOOLCHAINS.length)
    expect(progressUpdates.length).toBe(DEFAULT_TOOLCHAINS.length)
    expect(progressUpdates[progressUpdates.length - 1]).toBe(DEFAULT_TOOLCHAINS.length)
    const nodeRes = results.find((r) => r.id === 'toolchain.node')
    expect(nodeRes?.found).toBe(true)
    expect(nodeRes?.downloadUrl).toBe('https://nodejs.org')
  })

  it('reconciles startup scan results and auto-clears stale missing-compiler notifications', async () => {
    notificationService.dismissAll()
    notificationService.notifyMissingToolchain(
      'C/C++ Universal Engine',
      'g++ / clang++ / cl',
      'https://www.msys2.org/',
      { toolchainId: 'toolchain.cpp' }
    )
    expect(notificationService.getNotifications().some((n) => n.id === 'missing-toolchain-g++ / clang++ / cl')).toBe(true)

    const origWindow = (globalThis as any).window
    ;(globalThis as any).window = {
      electronAPI: {
        toolchain: {
          getStartupResults: async () => ({
            results: [
              {
                id: 'toolchain.cpp',
                name: 'C/C++ Compiler (GCC / Clang / MSVC)',
                language: 'cpp',
                found: true,
                binaryName: 'g++',
                path: 'C:\\MinGW\\bin\\g++.exe',
                version: '6.3.0',
                flavor: 'MinGW GCC',
                resolvedVia: 'path',
                downloadUrl: 'https://www.msys2.org/',
                source: 'startup',
                lastChecked: Date.now(),
              },
              {
                id: 'toolchain.rust',
                name: 'Rust Compiler (rustc)',
                language: 'rust',
                found: false,
                downloadUrl: 'https://rustup.rs',
                source: 'startup',
                lastChecked: Date.now(),
              },
            ],
            diagnostics: {
              platform: process.platform,
              processPathDirs: ['C:\\MinGW\\bin'],
              registryPathDirs: [],
              mergedPathDirs: ['C:\\MinGW\\bin'],
              staleEntries: [],
              refreshedAt: Date.now(),
            },
            scanTimeMs: 42,
            completedAt: Date.now(),
          }),
          detectAll: async (defs: ToolchainDefinition[]) =>
            defs.map((d) => ({
              id: d.id,
              name: d.name,
              language: d.language,
              found: d.id === 'toolchain.cpp',
              downloadUrl: d.downloadUrl,
              source: 'live' as const,
              lastChecked: Date.now(),
            })),
        },
      },
    }

    try {
      const svc = new ToolchainService()
      svc.watchMissingToolchain({
        toolchainId: 'toolchain.cpp',
        extensionName: 'C/C++ Universal Engine',
        compilerLabel: 'g++ / clang++ / cl',
        downloadUrl: 'https://www.msys2.org/',
      })
      svc.watchMissingToolchain({
        toolchainId: 'toolchain.rust',
        extensionName: 'Rust Ecosystem Extension',
        compilerLabel: 'rustc / cargo',
        downloadUrl: 'https://rustup.rs',
      })

      await svc.initializeOnStartup()
      const notifs = notificationService.getNotifications()

      // Resolved compiler notification was automatically cleared
      expect(notifs.some((n) => n.toolchainId === 'toolchain.cpp' || n.id === 'missing-toolchain-g++ / clang++ / cl')).toBe(false)

      // Genuinely missing compiler notification has a working Download URL action
      const rustAlert = notifs.find((n) => n.id === 'missing-toolchain-rustc / cargo')
      expect(rustAlert).toBeDefined()
      expect(rustAlert?.actions?.[0]?.label).toBe('Download rustc / cargo')
      expect(rustAlert?.actions?.[0]?.url).toBe('https://rustup.rs')

      // Muting clears its active missing notification
      svc.setToolchainMuted('toolchain.rust', true)
      expect(notificationService.getNotifications().some((n) => n.id === 'missing-toolchain-rustc / cargo')).toBe(false)
    } finally {
      ;(globalThis as any).window = origWindow
      notificationService.dismissAll()
    }
  })
})

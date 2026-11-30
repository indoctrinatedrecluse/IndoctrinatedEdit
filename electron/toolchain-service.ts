import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import {
  ToolchainDefinition,
  DetectedToolchain,
  ToolchainInstallation,
  ToolchainPathDiagnostics,
  ToolchainResolutionSource,
} from '../packages/sdk/types'
import { DEFAULT_TOOLCHAINS } from '../packages/sdk/toolchains'

export { DEFAULT_TOOLCHAINS }

const execFileAsync = promisify(execFile)

const PATH_CACHE_TTL_MS = 5000
const WINDOWS_EXEC_EXTS = ['.exe', '.cmd', '.bat', '.com']
const MAX_PROBED_INSTALLATIONS_PER_TOOLCHAIN = 6
const MAX_WILDCARD_BRANCHES = 6

const RESOLUTION_PRIORITY: Record<ToolchainResolutionSource, number> = {
  custom: 0,
  path: 1,
  'registry-path': 2,
  'well-known': 3,
  which: 4,
}

interface PathSnapshot {
  diagnostics: ToolchainPathDiagnostics
  registryOnlyDirs: string[]
  envPath: string
}

let cachedPathSnapshot: PathSnapshot | null = null
let pendingPathRefresh: Promise<PathSnapshot> | null = null

function getProcessPathValue(env: NodeJS.ProcessEnv = process.env): string {
  return env.PATH || env.Path || env.path || ''
}

function getEnvCaseInsensitive(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[name] !== undefined) return env[name]
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper) {
      return env[key]
    }
  }
  return undefined
}

/**
 * Expands `~` and `%VAR%` environment placeholders safely across platforms.
 */
export function expandEnvTemplate(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  let result = raw.trim().replace(/^"+|"+$/g, '')
  if (!result) return ''

  if (result === '~' || result.startsWith('~/') || result.startsWith('~\\')) {
    result = path.join(os.homedir(), result.slice(1))
  }

  result = result.replace(/%([^%]+)%/g, (full, varName: string) => {
    const val = getEnvCaseInsensitive(varName, env)
    return val !== undefined ? val : full
  })

  return result
}

function normalizePathKey(dir: string, isWindows: boolean): string {
  const cleaned = dir.length > 3 ? dir.replace(/[\\/]+$/, '') : dir
  return isWindows ? cleaned.toLowerCase() : cleaned
}

function splitAndDedupePathDirs(
  rawEntries: string[],
  isWindows: boolean,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of rawEntries) {
    const expanded = expandEnvTemplate(entry, env)
    if (!expanded) continue
    const key = normalizePathKey(expanded, isWindows)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(expanded)
    }
  }
  return out
}

async function queryWindowsRegistryHivePath(hivePath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', hivePath, '/v', 'Path'], {
      timeout: 2000,
      windowsHide: true,
    })
    const lines = stdout.split(/\r?\n/)
    for (const line of lines) {
      const match = line.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i)
      if (match && match[1]) {
        return match[1].split(';').map((s) => s.trim()).filter(Boolean)
      }
    }
  } catch {
    // Hive or value may not exist (e.g. empty User Path)
  }
  return []
}

function getPosixSupplementalDirs(): string[] {
  const home = os.homedir()
  return [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/go/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, 'go', 'bin'),
  ]
}

/**
 * Resolves live process + OS registry PATH directories and synchronizes
 * `process.env.PATH` so child compilers, terminals, and LSPs inherit newly
 * configured PATH entries even when launched from Windows Explorer.
 */
export async function refreshSystemPathSnapshot(forceRefresh: boolean = false): Promise<PathSnapshot> {
  const now = Date.now()
  if (
    !forceRefresh &&
    cachedPathSnapshot &&
    now - cachedPathSnapshot.diagnostics.refreshedAt < PATH_CACHE_TTL_MS
  ) {
    return cachedPathSnapshot
  }

  if (!forceRefresh && pendingPathRefresh) {
    return pendingPathRefresh
  }

  const run = async (): Promise<PathSnapshot> => {
    const isWindows = process.platform === 'win32'
    const delimiter = isWindows ? ';' : ':'
    const rawProcessDirs = getProcessPathValue(process.env)
      .split(delimiter)
      .map((s) => s.trim())
      .filter(Boolean)

    const processPathDirs = splitAndDedupePathDirs(rawProcessDirs, isWindows)
    const processKeys = new Set(processPathDirs.map((d) => normalizePathKey(d, isWindows)))

    let registryPathDirs: string[] = []
    if (isWindows) {
      const [machineRaw, userRaw] = await Promise.all([
        queryWindowsRegistryHivePath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'),
        queryWindowsRegistryHivePath('HKCU\\Environment'),
      ])
      registryPathDirs = splitAndDedupePathDirs([...machineRaw, ...userRaw], true)
    } else {
      registryPathDirs = splitAndDedupePathDirs(getPosixSupplementalDirs(), false)
    }

    const staleEntries = registryPathDirs.filter((d) => !processKeys.has(normalizePathKey(d, isWindows)))
    const mergedPathDirs = splitAndDedupePathDirs([...processPathDirs, ...registryPathDirs], isWindows)
    const envPath = mergedPathDirs.join(delimiter)

    // Propagate newly discovered PATH directories into the running process
    if (staleEntries.length > 0 && envPath) {
      process.env.PATH = envPath
      if (isWindows && 'Path' in process.env) {
        process.env.Path = envPath
      }
    }

    const snapshot: PathSnapshot = {
      diagnostics: {
        platform: process.platform,
        processPathDirs,
        registryPathDirs,
        mergedPathDirs,
        staleEntries,
        refreshedAt: Date.now(),
      },
      registryOnlyDirs: staleEntries,
      envPath: envPath || getProcessPathValue(process.env),
    }

    cachedPathSnapshot = snapshot
    return snapshot
  }

  pendingPathRefresh = run().finally(() => {
    pendingPathRefresh = null
  })

  return pendingPathRefresh
}

export async function getSystemPathDiagnostics(
  forceRefresh: boolean = false
): Promise<ToolchainPathDiagnostics> {
  const snapshot = await refreshSystemPathSnapshot(forceRefresh)
  return snapshot.diagnostics
}

async function isExecutableFile(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath)
    if (!stat.isFile()) return false
    if (process.platform !== 'win32') {
      await fs.access(targetPath, fsConstants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function isWindowsAppsAlias(filePath: string): boolean {
  return process.platform === 'win32' && /\\Microsoft\\WindowsApps\\/i.test(filePath)
}

interface BinaryCandidate {
  path: string
  resolvedVia: ToolchainResolutionSource
  isWindowsApps: boolean
}

function getBinaryLookupFilenames(binaryName: string, isWindows: boolean): string[] {
  if (!isWindows) return [binaryName]
  const ext = path.extname(binaryName).toLowerCase()
  if (ext && WINDOWS_EXEC_EXTS.includes(ext)) {
    return [binaryName]
  }
  return WINDOWS_EXEC_EXTS.map((suffix) => `${binaryName}${suffix}`)
}

async function checkDirectoryForBinary(
  dir: string,
  filenames: string[]
): Promise<string | null> {
  for (const name of filenames) {
    const fullPath = path.join(dir, name)
    if (await isExecutableFile(fullPath)) {
      return fullPath
    }
  }
  return null
}

/**
 * Expands directory patterns that may contain env placeholders (`%VAR%`), `~`,
 * or `*` wildcards (for versioned SDK folders such as `jdk-*`, `TDM-GCC-*`, or MSVC toolsets).
 */
export async function expandWildcardDirPattern(
  pattern: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const expanded = expandEnvTemplate(pattern, env)
  if (!expanded || /%[^%]+%/.test(expanded)) {
    return []
  }
  if (!expanded.includes('*')) {
    return [expanded]
  }

  const isWindows = process.platform === 'win32'
  const normalized = expanded.replace(/\//g, path.sep)
  const parts = normalized.split(path.sep)

  let root = ''
  let startIdx = 0
  if (isWindows && /^[a-zA-Z]:$/.test(parts[0])) {
    root = `${parts[0]}${path.sep}`
    startIdx = 1
  } else if (normalized.startsWith(path.sep)) {
    root = path.sep
    startIdx = 1
  }

  let currentDirs = [root || '.']
  for (let i = startIdx; i < parts.length; i++) {
    const seg = parts[i]
    if (!seg) continue

    if (!seg.includes('*')) {
      currentDirs = currentDirs.map((d) => path.join(d, seg))
      continue
    }

    const regexStr = '^' + seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'
    const segRegex = new RegExp(regexStr, isWindows ? 'i' : '')
    const nextDirs: string[] = []

    await Promise.all(
      currentDirs.map(async (baseDir) => {
        try {
          const entries = await fs.readdir(baseDir, { withFileTypes: true })
          const matched = entries
            .filter((entry) => entry.isDirectory() && segRegex.test(entry.name))
            .map((entry) => entry.name)
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }))
            .slice(0, MAX_WILDCARD_BRANCHES)
          for (const name of matched) {
            nextDirs.push(path.join(baseDir, name))
          }
        } catch {
          // Base directory does not exist
        }
      })
    )

    currentDirs = nextDirs
    if (currentDirs.length === 0) break
  }

  return currentDirs
}

async function resolveBinaryCandidates(
  binaryName: string,
  definition?: ToolchainDefinition,
  customPathOverride?: string
): Promise<BinaryCandidate[]> {
  const isWindows = process.platform === 'win32'
  const candidates: BinaryCandidate[] = []
  const seen = new Set<string>()

  const pushCandidate = (filePath: string, resolvedVia: ToolchainResolutionSource) => {
    const key = isWindows ? path.normalize(filePath).toLowerCase() : path.normalize(filePath)
    if (!seen.has(key)) {
      seen.add(key)
      candidates.push({
        path: filePath,
        resolvedVia,
        isWindowsApps: isWindowsAppsAlias(filePath),
      })
    }
  }

  const filenames = getBinaryLookupFilenames(binaryName, isWindows)

  // 1. User-configured explicit binary or folder override
  if (customPathOverride && customPathOverride.trim()) {
    const expandedCustom = expandEnvTemplate(customPathOverride)
    if (await isExecutableFile(expandedCustom)) {
      pushCandidate(expandedCustom, 'custom')
    } else {
      try {
        const stat = await fs.stat(expandedCustom)
        if (stat.isDirectory()) {
          const hit = await checkDirectoryForBinary(expandedCustom, filenames)
          if (hit) pushCandidate(hit, 'custom')
        }
      } catch {
        // Custom override no longer exists
      }
    }
  }

  // 2. Direct path if binaryName includes directory separators
  if (path.isAbsolute(binaryName) || binaryName.includes('/') || binaryName.includes('\\')) {
    const expanded = expandEnvTemplate(binaryName)
    if (await isExecutableFile(expanded)) {
      pushCandidate(expanded, 'custom')
    }
    return candidates
  }

  // 3. In-process scan of live process PATH + OS Registry PATH (avoids process spawn storms)
  const snapshot = await refreshSystemPathSnapshot(false)
  const registryOnlySet = new Set(
    snapshot.registryOnlyDirs.map((d) => normalizePathKey(d, isWindows))
  )

  const dirChecks = await Promise.all(
    snapshot.diagnostics.mergedPathDirs.map(async (dir) => {
      const hit = await checkDirectoryForBinary(dir, filenames)
      if (!hit) return null
      const source: ToolchainResolutionSource = registryOnlySet.has(
        normalizePathKey(dir, isWindows)
      )
        ? 'registry-path'
        : 'path'
      return { hit, source }
    })
  )

  for (const item of dirChecks) {
    if (item && !isWindowsAppsAlias(item.hit)) {
      pushCandidate(item.hit, item.source)
    }
  }
  for (const item of dirChecks) {
    if (item && isWindowsAppsAlias(item.hit)) {
      pushCandidate(item.hit, item.source)
    }
  }

  // 4. Fallback to well-known & wildcard install locations defined on the toolchain
  const platformKey = process.platform as 'win32' | 'darwin' | 'linux'
  const wellKnownPatterns = definition?.wellKnownPaths?.[platformKey] || []
  if (wellKnownPatterns.length > 0) {
    const expandedGroups = await Promise.all(
      wellKnownPatterns.map((p) => expandWildcardDirPattern(p))
    )
    const resolvedDirs = Array.from(new Set(expandedGroups.flat())).filter(Boolean)
    const wkChecks = await Promise.all(
      resolvedDirs.map((dir) => checkDirectoryForBinary(dir, filenames))
    )
    for (const hit of wkChecks) {
      if (hit) pushCandidate(hit, 'well-known')
    }
  }

  // 5. Final fallback to OS `where.exe` / `which` if nothing found yet
  if (candidates.length === 0) {
    const lookupCmd = isWindows ? 'where.exe' : 'which'
    try {
      const { stdout } = await execFileAsync(lookupCmd, [binaryName], {
        timeout: 2500,
        windowsHide: true,
        env: { ...process.env, PATH: snapshot.envPath },
      })
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      const ordered = isWindows
        ? [
            ...lines.filter((l) => /\.(exe|cmd|bat|com)$/i.test(l)),
            ...lines.filter((l) => !/\.(exe|cmd|bat|com)$/i.test(l)),
          ]
        : lines
      for (const line of ordered) {
        if (await isExecutableFile(line)) {
          pushCandidate(line, 'which')
        }
      }
    } catch {
      // lookupCmd failed or timed out
    }
  }

  return candidates
}

/**
 * Fast lookup to find an executable's absolute path using live PATH,
 * OS Registry PATH, and safe system fallbacks.
 */
export async function findExecutable(binaryName: string): Promise<string | null> {
  const candidates = await resolveBinaryCandidates(binaryName)
  return candidates.length > 0 ? candidates[0].path : null
}

export interface ExtractedVersionInfo {
  valid: boolean
  version?: string
  rawOutput?: string
}

const STORE_STUB_PATTERN =
  /(?:install from the Microsoft Store|AppData\\Local\\Microsoft\\WindowsApps|was not found; run without arguments)/i

function parseVersionFromOutput(rawOutput: string, customPattern?: string): string | undefined {
  if (!rawOutput) return undefined

  if (customPattern) {
    try {
      const regex = new RegExp(customPattern, 'i')
      const match = rawOutput.match(regex)
      if (match) {
        const captured = match.slice(1).find((g) => Boolean(g && g.trim()))
        if (captured) return captured.trim()
      }
    } catch {
      // Fall back cleanly if custom pattern is malformed
    }
  }

  const genericRegex = /(?:version\s*|v)?([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[a-zA-Z0-9.]+)?)/i
  const genericMatch = rawOutput.match(genericRegex)
  if (genericMatch && genericMatch[1]) {
    return genericMatch[1]
  }

  const firstLine = rawOutput.split(/\r?\n/)[0]
  return firstLine ? firstLine.slice(0, 40).trim() : undefined
}

/**
 * Executes a binary with its version query flag and parses output with regex.
 * Ensures the binary's own directory is prepended to PATH so adjacent MinGW/LLVM
 * runtime DLLs resolve reliably.
 */
export async function extractVersionDetailed(
  executablePath: string,
  versionFlag: string = '--version',
  customPattern?: string
): Promise<ExtractedVersionInfo> {
  const snapshot = await refreshSystemPathSnapshot(false)
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const binDir = path.dirname(executablePath)
  const execEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: binDir ? `${binDir}${delimiter}${snapshot.envPath}` : snapshot.envPath,
  }
  if (process.platform === 'win32' && 'Path' in execEnv) {
    execEnv.Path = execEnv.PATH
  }

  const isWindowsBatchShim =
    process.platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath)
  const args = versionFlag.includes(' ')
    ? versionFlag.split(/\s+/).filter(Boolean)
    : versionFlag
      ? [versionFlag]
      : []

  try {
    const { stdout, stderr } = await execFileAsync(executablePath, args, {
      timeout: 6000,
      windowsHide: true,
      shell: isWindowsBatchShim,
      env: execEnv,
    })
    const rawOutput = `${stdout || ''} ${stderr || ''}`.trim()
    if (STORE_STUB_PATTERN.test(rawOutput)) {
      return { valid: false, rawOutput }
    }
    return {
      valid: true,
      version: parseVersionFromOutput(rawOutput, customPattern),
      rawOutput,
    }
  } catch (err: any) {
    const stdout = typeof err?.stdout === 'string' ? err.stdout : ''
    const stderr = typeof err?.stderr === 'string' ? err.stderr : ''
    const rawOutput = `${stdout} ${stderr}`.trim()

    // Reject Windows Store App Execution Alias stubs
    if (isWindowsAppsAlias(executablePath) || STORE_STUB_PATTERN.test(rawOutput)) {
      return { valid: false, rawOutput }
    }

    // Some compilers (e.g. MSVC cl.exe, older Java tools) emit banner to stderr on non-zero exit
    if (rawOutput) {
      const parsed = parseVersionFromOutput(rawOutput, customPattern)
      if (parsed && /^[0-9]+\.[0-9]+/.test(parsed)) {
        return { valid: true, version: parsed, rawOutput }
      }
    }

    // Binary exists on disk and was executable even if --version flag differs
    return { valid: true, version: undefined, rawOutput: rawOutput || undefined }
  }
}

export async function extractVersion(
  executablePath: string,
  versionFlag: string = '--version',
  customPattern?: string
): Promise<string | undefined> {
  const details = await extractVersionDetailed(executablePath, versionFlag, customPattern)
  return details.valid ? details.version : undefined
}

export function detectCompilerFlavor(
  rawOutput: string | undefined,
  binaryName: string,
  execPath: string
): string | undefined {
  const text = `${rawOutput || ''} ${execPath}`
  const binLower = binaryName.toLowerCase()

  // C / C++ compilers & distributions
  if (/tdm64|tdm-?\d+|TDM-GCC/i.test(text)) return 'TDM-GCC'
  if (/winlibs|Brecht Sanders/i.test(text)) return 'WinLibs MinGW-w64'
  if (/w64devkit/i.test(text)) return 'w64devkit'
  if (/cygwin/i.test(text)) return 'Cygwin GCC'
  if (/msys64\\ucrt64/i.test(execPath)) return 'MSYS2 UCRT64'
  if (/msys64\\mingw64/i.test(execPath)) return 'MSYS2 MinGW-w64'
  if (/msys64\\clang64/i.test(execPath)) return 'MSYS2 Clang64'
  if (/msys64|MSYS2/i.test(text)) return 'MSYS2'
  if (/mingw\.org/i.test(text) || /\\MinGW\\/i.test(execPath)) return 'MinGW.org GCC'
  if (/mingw-w64|x86_64-w64-mingw32/i.test(text)) return 'MinGW-w64'
  if (/Apple clang/i.test(text)) return 'Apple Clang'
  if (/clang/i.test(binLower) || /clang version/i.test(text)) return 'LLVM Clang'
  if (/Optimizing Compiler/i.test(text) || binLower === 'cl') return 'MSVC'
  if (/(?:gcc|g\+\+).*Free Software Foundation/i.test(rawOutput || '')) return 'GNU GCC'

  // JVM / Java / Kotlin / Scala vendors
  if (/Temurin|Eclipse Adoptium/i.test(text)) return 'Eclipse Temurin'
  if (/Corretto/i.test(text)) return 'Amazon Corretto'
  if (/Zulu/i.test(text)) return 'Azul Zulu'
  if (/GraalVM/i.test(text)) return 'GraalVM'
  if (/Microsoft/i.test(text) && (binLower === 'java' || binLower === 'javac')) return 'Microsoft OpenJDK'
  if (/openjdk/i.test(text)) return 'OpenJDK'
  if (/Java\(TM\)|Oracle/i.test(text) && (binLower === 'java' || binLower === 'javac')) return 'Oracle JDK'
  if (/sdkman/i.test(execPath)) return 'SDKMAN'
  if (/coursier/i.test(execPath)) return 'Coursier'

  // Python runtimes & managers
  if (/anaconda/i.test(text)) return 'Anaconda Python'
  if (/miniconda/i.test(text)) return 'Miniconda Python'
  if (/pyenv/i.test(execPath)) return 'pyenv'
  if (binLower === 'py') return 'Python Launcher'

  // Node.js managers
  if (/\\nvm\\|\/\.nvm\//i.test(execPath)) return 'nvm'
  if (/volta/i.test(execPath)) return 'Volta'
  if (/fnm/i.test(execPath)) return 'fnm'

  // PHP / Ruby / Flutter / Shell / Containers / IaC
  if (/xampp/i.test(execPath)) return 'XAMPP'
  if (/laragon/i.test(execPath)) return 'Laragon'
  if (/wamp/i.test(execPath)) return 'WampServer'
  if (/herd/i.test(execPath)) return 'Laravel Herd'
  if (/rbenv/i.test(execPath)) return 'rbenv'
  if (/\\Ruby\d+|rubyinstaller/i.test(text)) return 'RubyInstaller'
  if (/fvm/i.test(execPath)) return 'FVM'
  if (binLower === 'pwsh' || /PowerShell 7|PowerShell Core/i.test(rawOutput || '')) return 'PowerShell Core'
  if (binLower === 'powershell' && /WindowsPowerShell/i.test(execPath)) return 'Windows PowerShell'
  if (/\\Git\\(?:bin|usr\\bin|cmd)\\/i.test(execPath) && binLower === 'bash') return 'Git Bash'
  if (binLower === 'zsh') return 'Zsh'
  if (/Podman/i.test(text)) return 'Podman'
  if (/Rancher Desktop|\\\.rd\\bin/i.test(execPath)) return 'Rancher Desktop'
  if (/Docker/i.test(text)) return 'Docker'
  if (/OpenTofu/i.test(text) || binLower === 'tofu') return 'OpenTofu'
  if (/Terraform/i.test(text)) return 'Terraform'

  // Generic package manager / installer provenance
  if (/\\scoop\\|\/scoop\//i.test(execPath)) return 'Scoop'
  if (/chocolatey/i.test(execPath)) return 'Chocolatey'
  if (/\/opt\/homebrew\//i.test(execPath)) return 'Homebrew'
  if (/\.ghcup/i.test(execPath) || /\\ghcup\\/i.test(execPath)) return 'GHCup'
  if (/\.elan/i.test(execPath)) return 'Elan'
  if (/\.foundry/i.test(execPath)) return 'Foundryup'
  if (/\.cargo/i.test(execPath)) return 'Rustup/Cargo'
  if (/\.nimble/i.test(execPath)) return 'Choosenim'
  if (/juliaup/i.test(execPath)) return 'Juliaup'

  return undefined
}

export interface DetectToolchainOptions {
  customPath?: string
  source?: 'startup' | 'live'
}

async function resolveCanonicalKey(filePath: string): Promise<string> {
  const isWindows = process.platform === 'win32'
  try {
    const real = await fs.realpath(filePath)
    return isWindows ? path.normalize(real).toLowerCase() : path.normalize(real)
  } catch {
    return isWindows ? path.normalize(filePath).toLowerCase() : path.normalize(filePath)
  }
}

/**
 * Detect a toolchain definition across all configured binary aliases and sources
 * (PATH, Windows Registry PATH, TDM-GCC / MinGW / MSYS2 / LLVM / MSVC / SDK distros).
 */
export async function detectToolchain(
  definition: ToolchainDefinition,
  options: DetectToolchainOptions = {}
): Promise<DetectedToolchain> {
  const timestamp = Date.now()
  const binaries = definition.binaryNames || []

  const allCandidatesByPath = new Map<
    string,
    { binaryName: string; candidate: BinaryCandidate; order: number }
  >()
  let orderCounter = 0

  for (let i = 0; i < binaries.length; i++) {
    const binary = binaries[i]
    const candidates = await resolveBinaryCandidates(
      binary,
      definition,
      i === 0 ? options.customPath : undefined
    )
    for (const candidate of candidates) {
      const key = await resolveCanonicalKey(candidate.path)
      const existing = allCandidatesByPath.get(key)
      if (
        !existing ||
        RESOLUTION_PRIORITY[candidate.resolvedVia] <
          RESOLUTION_PRIORITY[existing.candidate.resolvedVia]
      ) {
        allCandidatesByPath.set(key, {
          binaryName: binary,
          candidate,
          order: existing ? existing.order : orderCounter++,
        })
      }
    }
  }

  const orderedCandidates = Array.from(allCandidatesByPath.values()).sort((a, b) => {
    const prioDiff =
      RESOLUTION_PRIORITY[a.candidate.resolvedVia] -
      RESOLUTION_PRIORITY[b.candidate.resolvedVia]
    if (prioDiff !== 0) return prioDiff
    if (a.candidate.isWindowsApps !== b.candidate.isWindowsApps) {
      return a.candidate.isWindowsApps ? 1 : -1
    }
    return a.order - b.order
  })

  const installations: ToolchainInstallation[] = []

  for (const entry of orderedCandidates) {
    if (installations.length >= MAX_PROBED_INSTALLATIONS_PER_TOOLCHAIN) {
      break
    }

    const info = await extractVersionDetailed(
      entry.candidate.path,
      definition.versionFlag ?? '--version',
      definition.versionPattern
    )
    if (!info.valid) {
      continue
    }

    installations.push({
      binaryName: entry.binaryName,
      path: entry.candidate.path,
      version: info.version ?? 'Installed',
      flavor: detectCompilerFlavor(info.rawOutput, entry.binaryName, entry.candidate.path),
      resolvedVia: entry.candidate.resolvedVia,
    })
  }

  if (installations.length > 0) {
    const primary = installations[0]
    return {
      id: definition.id,
      name: definition.name,
      language: definition.language,
      found: true,
      binaryName: primary.binaryName,
      path: primary.path,
      version: primary.version,
      flavor: primary.flavor,
      resolvedVia: primary.resolvedVia,
      downloadUrl: definition.downloadUrl,
      installations,
      source: options.source ?? 'live',
      lastChecked: timestamp,
    }
  }

  return {
    id: definition.id,
    name: definition.name,
    language: definition.language,
    found: false,
    downloadUrl: definition.downloadUrl,
    source: options.source ?? 'live',
    lastChecked: timestamp,
  }
}

export interface DetectAllToolchainsOptions {
  forceRefresh?: boolean
  customPaths?: Record<string, string>
  source?: 'startup' | 'live'
  concurrency?: number
  onProgress?: (progress: {
    completed: number
    total: number
    currentName: string
    foundCount: number
  }) => void
}

/**
 * Detect all toolchains with bounded concurrency so process spawning stays fast
 * and never triggers timeouts under Windows cold start.
 */
export async function detectAllToolchains(
  definitions: ToolchainDefinition[] = DEFAULT_TOOLCHAINS,
  options: DetectAllToolchainsOptions = {}
): Promise<DetectedToolchain[]> {
  await refreshSystemPathSnapshot(Boolean(options.forceRefresh))

  const total = definitions.length
  const results = new Array<DetectedToolchain>(total)
  const workerCount = Math.max(1, Math.min(options.concurrency ?? 6, total || 1))
  let nextIndex = 0
  let completed = 0
  let foundCount = 0

  const worker = async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= total) return
      const def = definitions[idx]
      const res = await detectToolchain(def, {
        customPath: options.customPaths?.[def.id],
        source: options.source ?? 'live',
      })
      results[idx] = res
      completed++
      if (res.found) foundCount++
      options.onProgress?.({
        completed,
        total,
        currentName: def.name,
        foundCount,
      })
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

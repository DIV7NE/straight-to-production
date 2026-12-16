import type { Brief, DoneItem, Signals } from '../types'

/** Reads the fields the band and autopilot need; anything else in the file is for the model. */
export function parseBrief(text: string): Brief {
  const field = (name: string) => text.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'))?.[1]?.trim() ?? ''
  const done: DoneItem[] = []
  for (const m of text.matchAll(/^\s*[-*]\s*\[([ xX])\]\s+(.+)$/gm)) {
    done.push({ text: m[2]!.trim(), isDone: m[1] !== ' ' })
  }
  return { goal: field('Goal'), bar: field('Bar').toLowerCase(), done }
}

type Risk = { pattern: RegExp; why: string }

// A recursive delete is only flagged when it reaches outside the project: root, home, parent or a drive.
// A lone slash counts as the root only when it is not a cmd switch such as /s or /q.
const WIDE_TARGET = String.raw`(\s|=|['"])(\/(?![a-zA-Z]{1,2}(\s|$))|~|\.\.|\$HOME|\$env:USERPROFILE|[A-Za-z]:[\\/]|\*)`

// Every shell's recursive delete: rm and its PowerShell aliases, cmd's del/erase/rd/rmdir, Remove-Item.
const DELETE = String.raw`\b(rm|ri|rd|rmdir|del|erase|Remove-Item)\b`
// rm's short-flag clusters use only these letters, so PowerShell's -Force does not read as -r.
const RECURSIVE = String.raw`(?=[^;&|]*\s(-[fivdI]*r[fivdI]*\b|-rec\w*\b|--recursive\b|\/s\b))`

const RISKS: Risk[] = [
  { pattern: new RegExp(DELETE + RECURSIVE + String.raw`[^;&|]*` + WIDE_TARGET, 'i'), why: 'recursive delete outside the project' },
  // --force, a short-flag cluster holding f (-f, -uf), or a +refspec all overwrite the remote branch.
  { pattern: /\bgit\s+push\b[^;&|]*\s(--force(?!-with-lease)\b|-[a-zA-Z]*f[a-zA-Z]*\b|\+[\w./-])/, why: 'force push rewrites shared history' },
  { pattern: /\bgit\s+reset\s+[^;&|]*--hard\b/, why: 'discards uncommitted work' },
  { pattern: /\bgit\s+clean\s+[^;&|]*-\w*f/, why: 'deletes untracked files' },
  { pattern: /\b(mkfs(\.\w+)?|diskpart|Format-Volume|Clear-Disk|Remove-Partition|Initialize-Disk)\b/i, why: 'formats or repartitions a disk' },
  { pattern: /\bdd\b[^;&|]*\bof=\/dev\//, why: 'writes raw bytes to a device' },
  { pattern: /\bformat\s+[A-Za-z]:/i, why: 'formats a drive' },
  { pattern: /\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, why: 'deletes database data' },
]

/** Why a shell command deserves the person's yes before it runs, or undefined. */
export function riskOf(command: string): string | undefined {
  return RISKS.find(r => r.pattern.test(command))?.why
}

const TEST_COMMAND =
  /\b((npm|pnpm|yarn|bun)\s+(run\s+)?test|pytest|vitest|jest|cargo\s+(test|nextest)|go\s+test|dotnet\s+test|mvn\b[^;&|]*\btest|gradlew?\b[^;&|]*\btest|ctest|phpunit|rspec|mix\s+test|deno\s+test|claude\s+plugin\s+test)\b/

/**
 * Whether a shell command's exit status is a test run's verdict. The runner has to be the last command
 * of the line, with no pipe or || after it, since either replaces its exit status with another program's.
 */
export function isTestCommand(command: string): boolean {
  if (/\|/.test(command) || /--passWithNoTests\b/.test(command)) return false
  const last = command.split(/;|&&/).pop()?.trim() ?? ''
  return new RegExp(String.raw`^(\w+=\S*\s+)*(npx\s+)?` + TEST_COMMAND.source).test(last)
}

const SIGNALS: { key: keyof Signals; pattern: RegExp }[] = [
  { key: 'todo', pattern: /\b(TODO|FIXME|XXX|HACK)\b|lorem ipsum|rest of (the )?code/gi },
  { key: 'debug', pattern: /\bconsole\.log\(|\bdebugger;|\bdbg!\(/g },
  { key: 'emptyCatch', pattern: /catch\s*(\([^)]*\))?\s*\{\s*\}|except[^:\n]*:\s*pass\b/g },
]

/** Counts leftovers in text the agent just wrote; heuristics, so the band calls them signals. */
export function signalsIn(text: string): Signals {
  const out: Signals = { todo: 0, debug: 0, emptyCatch: 0 }
  for (const s of SIGNALS) out[s.key] = text.match(s.pattern)?.length ?? 0
  return out
}

const SOURCE = /\.(c|cc|cpp|h|hpp|cs|go|rs|java|kt|swift|m|py|rb|php|js|jsx|mjs|cjs|ts|tsx|vue|svelte|lua|gd|sh|ps1|sql|zig|dart|ex|exs|scala|hs)$/i

/** Whether an edit to this path can make earlier test results stale. */
export function isSource(path: string): boolean {
  return SOURCE.test(path) && !/(^|[\\/])\.stpx[\\/]/.test(path)
}

export type Tier = { label: string; name: string; model: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }

// The labels are what the classifier reads, so each says what work belongs on that tier.
export const TIERS: readonly Tier[] = [
  { label: 'trivial: a lookup, a rename, a one-line fix or a short factual answer', name: 'haiku', model: 'haiku' },
  { label: 'routine: a contained change or task with a clear path', name: 'sonnet · medium', model: 'sonnet', effort: 'medium' },
  { label: 'complex: multi-file work, design choices, careful debugging, or orchestrating a few helper agents', name: 'opus · high', model: 'opus', effort: 'high' },
  {
    label: 'hard: long autonomous work, architecture, subtle bugs, high-stakes code, or orchestrating many parallel agents',
    name: 'fable · high',
    model: 'fable',
    effort: 'high',
  },
  {
    label: 'frontier: security research, reverse engineering, exploit analysis, or a problem stronger tiers already failed',
    name: 'mythos · max',
    model: 'claude-mythos-5-2',
    effort: 'max',
  },
]

export function tierFor(label: string | undefined): Tier | undefined {
  return TIERS.find(t => t.label === label)
}

/** Whether the session's model id (`claude-opus-5-5`, `opus`) is already the tier's model family. */
export function isOnTier(current: string, tier: Tier): boolean {
  const family = tier.model.startsWith('claude-') ? tier.model.split('-')[1]! : tier.model
  return current.toLowerCase().includes(family)
}

export type ModeSet = { label: string; isAutopilot: boolean; isOwnership: boolean }

// Read by the classifier: autopilot fits work the person leaves running; ownership fits work that wants redesign.
export const MODE_SETS: readonly ModeSet[] = [
  { label: 'interactive: the person is present and wants a scoped change', isAutopilot: false, isOwnership: false },
  { label: 'unattended: the person will be away, or the work is long and fully specified', isAutopilot: true, isOwnership: false },
  { label: 'redesign: a fresh project, a rewrite or a refactor where reshaping existing code is wanted', isAutopilot: false, isOwnership: true },
  { label: 'unattended redesign: a fresh project or large refactor left to run while the person is away', isAutopilot: true, isOwnership: true },
]

export function modeSetFor(label: string | undefined): ModeSet | undefined {
  return MODE_SETS.find(m => m.label === label)
}

const base = (p: unknown) => (typeof p === 'string' ? p.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : '')
const short = (s: unknown, n: number) => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

/** One line for a subagent's step, from the tool it called and that call's input. */
export function describeStep(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return `Running: ${short(input.description ?? input.command, 60)}`
    case 'Read':
      return `Reading ${base(input.file_path)}`
    case 'Write':
      return `Writing ${base(input.file_path)}`
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${base(input.file_path)}`
    case 'Grep':
    case 'Glob':
      return `Searching ${short(input.pattern, 50)}`
    case 'WebSearch':
      return `Searching the web: ${short(input.query, 50)}`
    case 'WebFetch': {
      const url = typeof input.url === 'string' ? input.url : ''
      return `Opening ${url.replace(/^https?:\/\//, '').split('/')[0] || 'a page'}`
    }
    default:
      return `Using ${tool.replace(/^mcp__[^_]+__/, '')}`
  }
}

export function formatTokens(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n)
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** `claude-haiku-5-5` reads as `Haiku 5.5`; any other id is shown as given. */
export function prettyModel(id: string): string {
  const m = id.match(/^claude-([a-z]+)-(\d+)-(\d+)/)
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : id
}

/** Tools a subagent calls to hand its result back; plumbing, not a step worth showing. */
export const isPlumbing = (tool: string) => /SubagentHandback|StructuredOutput/.test(tool)

// Names that mark a file as a leftover rather than part of the project.
const SCRATCH =
  /(^|[\\/])(tmp|temp|scratch|debug|test[-_]?output|untitled)([-_.\d][^\\/]*)?\.[a-z0-9]+$|(^|[\\/])[^\\/]*[-_.](old|copy|backup|bak|orig|tmp|v\d+|draft)\.[a-z0-9]+$|\.(bak|orig|tmp|log|swp)$/i

/** Whether a file the agent created looks like a scratch or backup copy that should not stay in the project. */
export function isScratch(path: string): boolean {
  return SCRATCH.test(path)
}

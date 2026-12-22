import type { LiveEntry } from '../types'
import { describeStep } from './rules'

// The calls worth watching: writing code, reading and searching it, and running commands.
const LIVE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'Bash', 'PowerShell', 'WebSearch', 'WebFetch', 'LSP'])
export const isLive = (tool: string) => LIVE_TOOLS.has(tool)

// Code refuses more than 100000 characters in one drawing; these keep the MAX_SHOWN entries of the pane under it.
const MAX_LINE = 120
const WRITING_LINES = 30
const DONE_LINES = 40
const PEEK_LINES = 12

type Body = Pick<LiveEntry, 'code' | 'format' | 'hidden'> & Partial<Pick<LiveEntry, 'path' | 'language' | 'startLine' | 'output'>>
type Hunk = { oldStart: number; newStart: number; lines: string[] }

/** Lines an element accepts: no colour codes, no control characters or broken surrogates, none overlong. */
function linesOf(text: string): string[] {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE - 1)}…` : l).replace(/(?!\t)[\p{Cc}\p{Cs}]/gu, ''))
}

/** The object a cut-off piece of JSON holds so far, or undefined where the cut leaves nothing readable. */
export function partialInput(json: string): Record<string, unknown> | undefined {
  const closers: string[] = []
  let isInString = false
  for (let i = 0; i < json.length; i++) {
    const c = json[i]
    if (isInString) {
      if (c === '\\') i++
      else if (c === '"') isInString = false
    } else if (c === '"') isInString = true
    else if (c === '{') closers.unshift('}')
    else if (c === '[') closers.unshift(']')
    else if (c === '}' || c === ']') closers.shift()
  }
  try {
    const value: unknown = JSON.parse(json + (isInString ? '"' : '') + closers.join(''))
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const str = (x: unknown) => (typeof x === 'string' ? x : '')

function writtenText(tool: string, input: Record<string, unknown>): string {
  if (tool === 'MultiEdit') return Array.isArray(input.edits) ? input.edits.map(x => str((x as Record<string, unknown> | null)?.new_string)).join('\n') : ''
  return str(input.content) || str(input.new_string) || str(input.new_source) || str(input.command)
}

/** What the call writes, from its arguments; while they still stream, the newest lines. */
function inputBody(tool: string, input: Record<string, unknown>, isWriting: boolean): Body {
  const text = writtenText(tool, input)
  const all = text ? linesOf(text) : []
  const limit = isWriting ? WRITING_LINES : DONE_LINES
  const from = isWriting ? Math.max(0, all.length - limit) : 0
  const path = str(input.file_path) || str(input.notebook_path)
  const language = tool === 'Bash' ? 'bash' : tool === 'PowerShell' ? 'powershell' : ''
  return {
    code: all.slice(from, from + limit).join('\n'),
    format: 'source',
    hidden: Math.max(0, all.length - limit),
    ...(path ? { path } : {}),
    ...(language ? { language } : {}),
    // Only a whole file's lines have numbers known from the arguments.
    ...(tool === 'Write' && all.length > 0 ? { startLine: from + 1 } : {}),
  }
}

/** A patch as unified-diff text. A hunk cut to the limit gets its counts from the lines kept, or it would not parse. */
function diffBody(hunks: Hunk[]): Pick<LiveEntry, 'code' | 'hidden'> {
  const out: string[] = []
  let room = DONE_LINES
  let hidden = 0
  for (const h of hunks) {
    const lines = h.lines.filter(l => /^[ +-]/.test(l)).map(l => linesOf(l).join(' '))
    const kept = lines.slice(0, room)
    room -= kept.length
    hidden += lines.length - kept.length
    if (kept.length === 0) continue
    const count = (mark: string) => kept.filter(l => l[0] === ' ' || l[0] === mark).length
    out.push(`@@ -${h.oldStart},${count('-')} +${h.newStart},${count('+')} @@`, ...kept)
  }
  return { code: out.join('\n'), hidden }
}

/** What the finished call adds: the real diff of an edit, the lines read, the matches, the command's output. */
function resultBody(tool: string, result: unknown): Partial<Body> {
  if (typeof result === 'string') return tool === 'Read' ? {} : outputOf(result, false)
  const r = (result ?? {}) as Record<string, unknown>
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length > 0) return { ...diffBody(r.structuredPatch as Hunk[]), format: 'diff' }
  const file = r.file as { content?: unknown; startLine?: unknown } | undefined
  if (tool === 'Read' && str(file?.content)) {
    const all = linesOf(str(file?.content))
    return {
      code: all.slice(0, PEEK_LINES).join('\n'),
      hidden: Math.max(0, all.length - PEEK_LINES),
      startLine: typeof file?.startLine === 'number' && file.startLine > 0 ? file.startLine : 1,
    }
  }
  if (tool === 'Bash' || tool === 'PowerShell') return outputOf([str(r.stdout), str(r.stderr)].filter(Boolean).join('\n'), true)
  if (tool === 'Grep' || tool === 'Glob') return outputOf(str(r.content) || (Array.isArray(r.filenames) ? r.filenames.join('\n') : ''), false)
  return {}
}

/** The first lines of a listing, or the last of a command, whose verdict comes at the end. */
function outputOf(text: string, isTail: boolean): Partial<Body> {
  const lines = linesOf(text.trim())
  const output = (isTail ? lines.slice(-PEEK_LINES) : lines.slice(0, PEEK_LINES)).join('\n')
  return output ? { output } : {}
}

export function entryFor(id: string, tool: string, input: Record<string, unknown>, state: LiveEntry['state'], agentId?: string): LiveEntry {
  return { id, title: describeStep(tool, input), state, ...inputBody(tool, input, state === 'writing'), ...(agentId ? { agentId } : {}) }
}

export function finishEntry(entry: LiveEntry, tool: string, result: unknown, isFailed: boolean): LiveEntry {
  return isFailed ? { ...entry, state: 'failed' } : { ...entry, state: 'done', ...resultBody(tool, result) }
}

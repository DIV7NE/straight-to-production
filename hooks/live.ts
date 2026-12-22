import type { LiveEntry } from '../types'
import { isLookingOnly } from './context'
import { describeStep } from './rules'

// The calls worth watching: writing code, reading and searching it, and running commands.
const LIVE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'Bash', 'PowerShell', 'WebSearch', 'WebFetch', 'LSP'])
export const isLive = (tool: string) => LIVE_TOOLS.has(tool)

// Code refuses more than 100000 characters in one drawing; these keep the MAX_SHOWN entries of the pane under it.
const MAX_LINE = 120
const INPUT_LINES = 30
const DIFF_LINES = 40
const PEEK_LINES = 12

type Body = Pick<LiveEntry, 'code' | 'format' | 'earlier' | 'hidden'> & Partial<Pick<LiveEntry, 'path' | 'language' | 'startLine' | 'output'>>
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

/** What the call writes, from its arguments: the newest lines, the same ones once it is whole, so the view never jumps. */
function inputBody(tool: string, input: Record<string, unknown>): Body {
  const text = writtenText(tool, input)
  const all = text ? linesOf(text) : []
  const from = Math.max(0, all.length - INPUT_LINES)
  const path = str(input.file_path) || str(input.notebook_path)
  const language = tool === 'Bash' ? 'bash' : tool === 'PowerShell' ? 'powershell' : ''
  return {
    code: all.slice(from).join('\n'),
    format: 'source',
    earlier: from,
    hidden: 0,
    ...(path ? { path } : {}),
    ...(language ? { language } : {}),
    // Only a whole file's lines have numbers known from the arguments.
    ...(tool === 'Write' && all.length > 0 ? { startLine: from + 1 } : {}),
  }
}

/** A patch as unified-diff text. A hunk cut to the limit gets its counts from the lines kept, or it would not parse. */
function diffBody(hunks: Hunk[]): Pick<LiveEntry, 'code' | 'earlier' | 'hidden'> {
  const out: string[] = []
  let room = DIFF_LINES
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
  return { code: out.join('\n'), earlier: 0, hidden }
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

const LOOK_TOOLS = new Set(['Read', 'Grep', 'Glob'])
const isLook = (tool: string, input: Record<string, unknown>) =>
  LOOK_TOOLS.has(tool) || ((tool === 'Bash' || tool === 'PowerShell') && isLookingOnly(str(input.command), tool === 'PowerShell'))

export function entryFor(id: string, tool: string, input: Record<string, unknown>, state: LiveEntry['state'], agentId?: string): LiveEntry {
  return { id, title: describeStep(tool, input), state, ...inputBody(tool, input), ...(agentId ? { agentId } : {}), ...(state !== 'writing' && isLook(tool, input) ? { isLook: true } : {}) }
}

export function finishEntry(entry: LiveEntry, tool: string, result: unknown, isFailed: boolean): LiveEntry {
  return isFailed ? { ...entry, state: 'failed' } : { ...entry, state: 'done', ...resultBody(tool, result) }
}

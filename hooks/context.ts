import type { FileSeen, LineRange } from '../types'

/** What a command shows of one file: all of it, lines `from` to `to`, its `last` lines, or only the lines a search matched. */
export type Look = { path: string; from?: number; to?: number; last?: number; isSearch?: boolean }

type Segment = { words: string[]; isHidden: boolean }

const SHOW_ALL = new Set(['cat', 'nl', 'bat', 'less', 'more', 'type', 'gc', 'get-content'])
const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'awk'])
// Commands that only look: a call made of nothing else is a read, not work.
const LOOKS_ONLY = new Set([...SHOW_ALL, ...SEARCHES, 'head', 'tail', 'sed', 'ls', 'find', 'wc', 'sort', 'uniq', 'cut', 'tr', 'echo', 'printf', 'cd', 'pwd', 'tree', 'file', 'stat', 'du', 'diff', 'column', 'true', 'test', '[', 'get-childitem', 'gci', 'dir', 'select-object', 'measure-object', 'test-path'])
const GIT_LOOKS = new Set(['status', 'log', 'show', 'diff', 'blame', 'branch', 'grep', 'ls-files', 'rev-parse'])
// Filters that pass on part of what they are given, so a file piped into one was seen in part.
const PASS_PART = new Set([...SEARCHES, 'sort', 'uniq', 'cut', 'tr', 'sed', 'column'])
const KEYWORDS = new Set(['do', 'then', 'else', 'time', '{', '!'])
// The options that take the next word as their value, for the searches whose files follow their pattern.
const TAKES_VALUE = /^(-[a-zA-Z]*[ABCmefdD]|--(include|exclude|exclude-dir|glob|type|max-count|regexp|context))$/

/**
 * A command line as statements of piped segments, for the everyday shapes an agent writes. A word the
 * shell would still expand (a glob, a substitution, an unknown variable) comes back as '', since nothing
 * certain is known of it.
 */
function parse(command: string, isPowerShell: boolean): Segment[][] {
  const text = command.replace(/<<-?\s*(['"\\]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$|\))/g, ' $3')
  const vars = new Map<string, string>()
  const statements: Segment[][] = [[{ words: [], isHidden: false }]]
  const segment = () => statements.at(-1)!.at(-1)!
  let word = ''
  let isWord = false
  let isUnknown = false
  let redirect: 'hide' | 'skip' | undefined
  const endWord = () => {
    if (!isWord) return
    const value = isUnknown ? '' : word
    const assigned = segment().words.length === 0 ? /^(\w+)=([\s\S]*)$/.exec(word) : null
    if (redirect) {
      if (redirect === 'hide') segment().isHidden = true
      redirect = undefined
    } else if (assigned) {
      if (!isUnknown) vars.set(assigned[1]!, assigned[2]!)
    } else if (segment().words.length > 0 || !KEYWORDS.has(value)) segment().words.push(value)
    word = ''
    isWord = isUnknown = false
  }
  const variable = (at: number) => {
    const m = /^\$(?:\{(\w+)\}|(\w+))/.exec(text.slice(at, at + 80))
    if (!m) return 0
    const value = vars.get((m[1] ?? m[2])!)
    if (value === undefined) isUnknown = true
    else word += value
    return m[0].length
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "'" || c === '"') {
      isWord = true
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === '\\' && !isPowerShell && /["\\$`]/.test(text[i + 1] ?? '')) word += text[++i]
        else if (c === '"' && text[i] === '$' && variable(i)) i += /^\$(\{\w+\}|\w+)/.exec(text.slice(i))![0].length - 1
        else {
          if (c === '"' && (text[i] === '`' || (text[i] === '$' && text[i + 1] === '('))) isUnknown = true
          word += text[i]
        }
      }
    } else if (c === '\\' && !isPowerShell) {
      if (text[i + 1] !== '\n') {
        word += text[i + 1] ?? ''
        isWord = true
      }
      i++
    } else if (c === '$' && text[i + 1] === '(') {
      // Its output goes into the command line, not to the agent.
      let depth = 0
      for (i++; i < text.length; i++) {
        if (text[i] === '(') depth++
        else if (text[i] === ')' && --depth === 0) break
      }
      isWord = isUnknown = true
    } else if (c === '$') {
      isWord = true
      const length = variable(i)
      if (length > 0) i += length - 1
      else isUnknown = true
    } else if (c === '#' && !isWord) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === '>' || c === '<') {
      const fd = /^[0-9&*]$/.test(word) ? word : ''
      if (fd) {
        word = ''
        isWord = false
      }
      endWord()
      while (text[i + 1] === '>' || text[i + 1] === '|') i++
      if (text[i + 1] === '&') i += /^&[\d-]/.test(text.slice(i + 1)) ? 2 : 1
      else redirect = c === '>' && fd !== '2' ? 'hide' : 'skip'
    } else if (c === '|' && text[i + 1] !== '|') {
      endWord()
      if (text[i + 1] === '&') i++
      statements.at(-1)!.push({ words: [], isHidden: false })
    } else if (c === '&' && text[i + 1] === '>') {
      endWord()
      word = '&'
    } else if (/[\n;&|()]/.test(c)) {
      endWord()
      statements.push([{ words: [], isHidden: false }])
    } else if (/\s/.test(c)) endWord()
    else {
      if (c === '*' || c === '?' || c === '`') isUnknown = true
      word += c
      isWord = true
    }
  }
  endWord()
  return statements.map(s => s.filter(x => x.words.length > 0)).filter(s => s.length > 0)
}

const nameOf = (s: Segment) => s.words[0]!.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase()

/** The count of a `head` or `tail`, and the words left over: its files. */
function countOf(words: string[], fallback: number): { count: number; isFrom: boolean; files: string[] } {
  let count = fallback
  let isFrom = false
  const files: string[] = []
  const take = (s: string) => {
    isFrom = s.startsWith('+')
    count = Math.abs(parseInt(s, 10)) || fallback
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (w === '-n' || w === '--lines') take(words[++i] ?? '')
    else if (/^-n?\+?\d+$/.test(w)) take(w.replace(/^-n?/, ''))
    else if (/^--lines=/.test(w)) take(w.slice(8))
    else if (!w.startsWith('-')) files.push(w)
  }
  return { count, isFrom, files }
}

/** The line ranges a `sed -n` prints, or undefined where it prints by pattern. */
function sedRanges(script: string): Pick<Look, 'from' | 'to'>[] | undefined {
  const parts = script.split(/[;\n]/).map(p => p.trim()).filter(Boolean)
  const ranges = parts.map(p => /^(\d+)(?:,(\d+|\$))?p$/.exec(p))
  if (parts.length === 0 || ranges.some(m => !m)) return undefined
  return ranges.map(m => {
    const from = Number(m![1])
    return m![2] === '$' ? { from } : { from, to: m![2] ? Number(m![2]) : from }
  })
}

function sedOf(words: string[]): { isQuiet: boolean; isInPlace: boolean; ranges: ReturnType<typeof sedRanges>; files: string[] } {
  const flags = words.filter(w => /^-/.test(w))
  const rest = words.filter(w => !/^-/.test(w))
  const isQuiet = flags.some(f => /^-[a-zA-Z]*n|^--quiet|^--silent/.test(f))
  return { isQuiet, isInPlace: flags.some(f => /^-[a-zA-Z]*i|^--in-place/.test(f)), ranges: isQuiet ? sedRanges(rest[0] ?? '') : undefined, files: rest.slice(1) }
}

function filesAfterPattern(words: string[]): string[] {
  const rest: string[] = []
  let hasPattern = false
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (TAKES_VALUE.test(w)) {
      if (/^-[a-zA-Z]*[ef]$|^--regexp$/.test(w)) hasPattern = true
      i++
    } else if (!w.startsWith('-')) rest.push(w)
  }
  return hasPattern ? rest : rest.slice(1)
}

function firstLooks(s: Segment): Look[] {
  const name = nameOf(s)
  const words = s.words.slice(1)
  if (name === 'get-content' || name === 'gc') return getContent(words)
  if (SHOW_ALL.has(name)) return words.filter(w => !w.startsWith('-')).map(path => ({ path }))
  if (name === 'head' || name === 'tail') {
    const { count, isFrom, files } = countOf(words, 10)
    return files.map(path => (name === 'head' ? { path, from: 1, to: count } : isFrom ? { path, from: count } : { path, last: count }))
  }
  if (name === 'sed') {
    const { isQuiet, isInPlace, ranges, files } = sedOf(words)
    if (isInPlace) return []
    if (!isQuiet) return files.map(path => ({ path }))
    return files.flatMap(path => (ranges ? ranges.map(r => ({ path, ...r })) : [{ path, isSearch: true }]))
  }
  if (name === 'select-string') return named(words, /^-(literal)?path$/i).map(path => ({ path, isSearch: true }))
  if (SEARCHES.has(name)) return filesAfterPattern(words).map(path => ({ path, isSearch: true }))
  return []
}

/** The value after a PowerShell parameter. */
const named = (words: string[], name: RegExp) => words.filter((_, i) => i > 0 && name.test(words[i - 1]!))

function getContent(words: string[]): Look[] {
  const isValue = (i: number) => i > 0 && /^-(totalcount|head|first|tail|last|encoding|readcount|delimiter)$/i.test(words[i - 1]!)
  const files = words.filter((w, i) => !w.startsWith('-') && !isValue(i))
  const head = Number(named(words, /^-(totalcount|head|first)$/i)[0])
  const last = Number(named(words, /^-(tail|last)$/i)[0])
  return files.map(path => (head ? { path, from: 1, to: head } : last ? { path, last } : { path }))
}

/** What is left of the looks once the next command of the pipe has cut them down. */
function through(looks: Look[], s: Segment): Look[] {
  const name = nameOf(s)
  const words = s.words.slice(1)
  if (SHOW_ALL.has(name)) return looks
  if (name === 'head' || name === 'tail' || name === 'select-object') {
    const isHead = name === 'head' || words.some(w => /^-first$/i.test(w))
    const { count, isFrom } = name === 'select-object' ? { count: Number(named(words, /^-(first|last)$/i)[0]) || 0, isFrom: false } : countOf(words, 10)
    // Of several files only the one at the end that is kept is certain to be seen.
    const look = isHead ? looks[0] : looks.at(-1)
    if (!look || count === 0) return []
    if (look.isSearch) return looks
    if (look.last !== undefined) return [isHead ? { path: look.path, isSearch: true } : { ...look, last: Math.min(look.last, count) }]
    const from = look.from ?? 1
    if (isHead) return [{ path: look.path, from, to: Math.min(look.to ?? Infinity, from + count - 1) }]
    if (isFrom) return [{ ...look, from: from + count - 1 }]
    return [look.to === undefined ? { path: look.path, last: count } : { ...look, from: Math.max(from, look.to - count + 1) }]
  }
  if (name === 'sed') {
    const { isQuiet, ranges } = sedOf(words)
    const base = looks[0]
    if (!isQuiet) return looks
    if (ranges && looks.length === 1 && base && !base.isSearch && base.last === undefined) {
      const from = base.from ?? 1
      return ranges.map(r => ({ path: base.path, from: from + r.from! - 1, to: Math.min(base.to ?? Infinity, r.to === undefined ? Infinity : from + r.to - 1) }))
    }
  }
  return PASS_PART.has(name) ? looks.map(l => ({ path: l.path, isSearch: true })) : []
}

const isAbsolute = (path: string) => /^([A-Za-z]:)?[\\/]/.test(path)

/** A path as the engine's files are named: forward slashes, a drive letter for Git Bash's `/d/`, dots folded. */
export function absolute(path: string, cwd: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:')
  const full = isAbsolute(slashed) || /^[A-Za-z]:$/.test(slashed) ? slashed : `${cwd.replace(/\\/g, '/').replace(/\/$/, '')}/${slashed}`
  const out: string[] = []
  for (const part of full.split('/')) {
    if (part === '..' && out.length > 1) out.pop()
    else if (part !== '.' && part !== '..' && (part || out.length === 0)) out.push(part)
  }
  return out.join('/').replace(/^[a-z]:/, d => d.toUpperCase())
}

/** The files a shell command showed the agent, as absolute paths. Paths are candidates: the caller checks they exist. */
export function looksIn(command: string, cwd: string, isPowerShell = false): Look[] {
  let here = cwd
  const out: Look[] = []
  for (const pipe of parse(command, isPowerShell)) {
    const [first, ...rest] = pipe
    if (/^(cd|set-location|pushd)$/.test(nameOf(first!))) {
      const to = first!.words[1]
      if (to) here = absolute(to, here)
      continue
    }
    if (pipe.some(s => s.isHidden)) continue
    const looks = rest.reduce(through, firstLooks(first!).filter(l => l.path))
    out.push(...looks.filter(l => l.path !== '-').map(l => ({ ...l, path: absolute(l.path, here) })))
  }
  return out
}

/** Whether a command does nothing but look at files and folders. */
export function isLookingOnly(command: string, isPowerShell = false): boolean {
  const pipes = parse(command, isPowerShell)
  return (
    pipes.length > 0 &&
    pipes.flat().every(s => {
      const name = nameOf(s)
      if (s.isHidden) return false
      if (name === 'git') return GIT_LOOKS.has(s.words.slice(1).find(w => !w.startsWith('-')) ?? '')
      if (name === 'sed') return !sedOf(s.words.slice(1)).isInPlace
      return LOOKS_ONLY.has(name) && !(name === 'find' && s.words.some(w => /^-(exec|delete|ok)/.test(w)))
    })
  )
}

const isSearching = (command: string) => /\b(grep|rg|findstr|select-string)\b/i.test(command)

/** The lines a search printed, by file: `path:12:text`, or `12:text` where it searched the one file `only`. */
export function hitsIn(output: string, cwd: string, only?: string): Map<string, LineRange[]> {
  const hits = new Map<string, LineRange[]>()
  for (const line of output.split('\n')) {
    const m = /^((?:[A-Za-z]:)?[^:\s"'<>|]+):(\d+):/.exec(line)
    const alone = m || !only ? null : /^(\d+):/.exec(line)
    const path = m ? absolute(m[1]!, cwd) : alone ? only! : ''
    const n = Number(m?.[2] ?? alone?.[1])
    if (path && n > 0) hits.set(path, addRange(hits.get(path) ?? [], [n, n]))
  }
  return hits
}

/** All a shell command showed: the lines it printed of files, and the lines its searches matched. */
export function shellLooks(command: string, output: string, cwd: string, isPowerShell: boolean): Look[] {
  const looks = looksIn(command, cwd, isPowerShell)
  if (!isSearching(command)) return looks
  const searched = [...new Set(looks.filter(l => l.isSearch).map(l => l.path))]
  const moved = parse(command, isPowerShell).find(p => nameOf(p[0]!) === 'cd')?.[0]?.words[1]
  const hits = hitsIn(output, moved ? absolute(moved, cwd) : cwd, searched.length === 1 ? searched[0] : undefined)
  return [
    ...looks.filter(l => !l.isSearch || !hits.has(l.path)),
    ...[...hits].flatMap(([path, ranges]) => ranges.map(([from, to]) => ({ path, from, to, isSearch: true }))),
  ]
}

/** Adds a range to a sorted list, joining those that touch. */
export function addRange(ranges: readonly LineRange[], [from, to]: LineRange): LineRange[] {
  if (to < from) return [...ranges]
  const out: LineRange[] = []
  for (const [a, b] of [...ranges, [from, to] as LineRange].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1)
    if (last && a <= last[1] + 1) out[out.length - 1] = [last[0], Math.max(last[1], b)]
    else out.push([a, b])
  }
  return out
}

export const linesSeen = (ranges: readonly LineRange[]) => ranges.reduce((n, [a, b]) => n + b - a + 1, 0)

/** The line range a look covers in a file of `total` lines; undefined for a search that named no lines. */
export function rangeOf(look: Look, total: number): LineRange | undefined {
  if (look.isSearch && look.from === undefined) return undefined
  const from = look.last !== undefined ? Math.max(1, total - look.last + 1) : (look.from ?? 1)
  const to = Math.min(total, look.to ?? total)
  return to >= from ? [from, to] : undefined
}

type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number }

/** Where the known lines of a file lie after an edit; the lines the agent wrote are known to it. */
export function shiftRanges(ranges: readonly LineRange[], hunks: readonly Hunk[]): LineRange[] {
  let out: LineRange[] = []
  const moved = (line: number) => line + hunks.reduce((d, h) => (line >= h.oldStart + h.oldLines ? d + h.newLines - h.oldLines : d), 0)
  for (const [a, b] of ranges) {
    // Cut at each hunk: what lies inside one is replaced by its new lines below.
    let from = a
    for (const h of [...hunks].sort((x, y) => x.oldStart - y.oldStart)) {
      if (h.oldStart > b || h.oldStart + h.oldLines <= from) continue
      if (h.oldStart > from) out = addRange(out, [moved(from), moved(h.oldStart - 1)])
      from = h.oldStart + h.oldLines
    }
    if (from <= b) out = addRange(out, [moved(from), moved(b)])
  }
  return hunks.reduce((r, h) => (h.newLines > 0 ? addRange(r, [h.newStart, h.newStart + h.newLines - 1]) : r), out)
}

const tokensIn = (lines: readonly string[], [from, to]: LineRange) => Math.round(lines.slice(from - 1, to).reduce((n, l) => n + l.length + 1, 0) / 4)

export const linesIn = (text: string) => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

type OnDisk = Pick<FileSeen, 'path' | 'mtimeMs' | 'at' | 'isAgents'> & { lines: readonly string[] }

/** A file's entry after the agent looked at it again. Lines known of an older text are dropped, since they may have moved. */
export function mergeLooks(prev: FileSeen | undefined, { lines, ...file }: OnDisk, looks: readonly Look[]): FileSeen {
  const total = lines.length
  const found = looks.map(l => rangeOf(l, total)).filter(r => r !== undefined)
  if (prev && found.length === 0) return { ...prev, reads: prev.reads + 1, at: file.at }
  const isFresh = !prev || prev.isSummarized
  const isSameText = prev?.mtimeMs === file.mtimeMs && !prev.isChanged && !prev.isSummarized
  return {
    ...file,
    total,
    ranges: found.reduce(addRange, isSameText ? prev.ranges : []),
    tokens: found.reduce((n, r) => n + tokensIn(lines, r), isFresh ? 0 : prev.tokens),
    reads: (isFresh ? 0 : prev.reads) + 1,
    isEdited: prev?.isEdited ?? false,
    isChanged: false,
    isSummarized: false,
  }
}

/** A file's entry after the agent wrote it whole, or edited it at `hunks`. */
export function mergeEdit(prev: FileSeen | undefined, { lines, ...file }: OnDisk, hunks: readonly Hunk[]): FileSeen {
  const total = lines.length
  const isWhole = hunks.length === 0
  const known = prev && !prev.isSummarized && !prev.isChanged ? prev.ranges : []
  const whole: LineRange = [1, total]
  return {
    ...file,
    total,
    ranges: isWhole ? addRange([], whole) : shiftRanges(known, hunks).filter(([a]) => a <= total).map(([a, b]) => [a, Math.min(b, total)]),
    tokens: (prev && !prev.isSummarized ? prev.tokens : 0) + (isWhole ? tokensIn(lines, whole) : 0),
    reads: prev && !prev.isSummarized ? prev.reads : 0,
    isEdited: true,
    isChanged: false,
    isSummarized: false,
  }
}

export const entryOf = (list: readonly FileSeen[], path: string, isAgents: boolean) => list.find(f => f.isAgents === isAgents && f.path.toLowerCase() === path.toLowerCase())

/** The list with one file's entry replaced, or added; a file has one entry for this chat and one for its subagents. */
export function putFile(list: readonly FileSeen[], next: FileSeen): FileSeen[] {
  return [...list.filter(f => !(f.path.toLowerCase() === next.path.toLowerCase() && f.isAgents === next.isAgents)), next]
}

export type FolderSeen = { name: string; files: FileSeen[] }

/** The files by folder, both in name order, so a file keeps its place on the map as others arrive. */
export function byFolder(files: readonly FileSeen[], root: string): FolderSeen[] {
  const base = `${root.replace(/\\/g, '/').replace(/\/$/, '')}/`
  const folders = new Map<string, FileSeen[]>()
  for (const f of files) {
    const isInside = f.path.toLowerCase().startsWith(base.toLowerCase())
    const shown = isInside ? f.path.slice(base.length) : f.path
    const cut = shown.lastIndexOf('/')
    const name = isInside ? (cut < 0 ? './' : shown.slice(0, cut + 1)) : shown.slice(0, cut + 1)
    folders.set(name, [...(folders.get(name) ?? []), f])
  }
  const isOutside = (name: string) => isAbsolute(name)
  return [...folders]
    .map(([name, list]) => ({ name, files: list.sort((a, b) => a.path.localeCompare(b.path)) }))
    .sort((a, b) => Number(isOutside(a.name)) - Number(isOutside(b.name)) || a.name.localeCompare(b.name))
}

/** How much of the file was seen, in words. */
export function seenText(f: FileSeen): string {
  const seen = linesSeen(f.ranges)
  if (seen === 0) return 'searched'
  if (seen >= f.total) return `all ${f.total}`
  if (seen === 1) return `line ${f.ranges[0]![0]} of ${f.total}`
  if (f.ranges.length === 1) return `${f.ranges[0]![0]}–${f.ranges[0]![1]} of ${f.total}`
  return `${seen} of ${f.total}`
}

/** The parts not seen yet, as the words of a request; at most `limit` of them. */
export function gapsText(f: FileSeen, limit = 4): string {
  const gaps: string[] = []
  let next = 1
  for (const [a, b] of [...f.ranges, [f.total + 1, f.total + 1] as LineRange]) {
    if (a > next) gaps.push(a - 1 === next ? `${next}` : `${next}–${a - 1}`)
    next = b + 1
  }
  return gaps.length > limit ? `${gaps.slice(0, limit).join(', ')} and ${gaps.length - limit} more parts` : gaps.join(', ')
}

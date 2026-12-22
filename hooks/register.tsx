import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentCard, FileSeen, LiveEntry, PaneView, RouterMode, Signals, Task, TaskStatus, TestState } from '../types'
import { MODE_SETS, TIERS, agentTranscriptPath, choicesText, describeStep, parseTranscript, isScratch, formatDuration, formatTokens, isOnTier, isPlumbing, prettyModel, isSource, isTestCommand, modeSetFor, parseBrief, riskOf, signalsIn, tierFor } from './rules'
import type { ChatLine, ModeSet } from './rules'
import { entryFor, finishEntry, isLive, partialInput } from './live'
import { BAR_COLORS, BAR_H, barCells, barSvg } from './bar'
import { CARD_BAR, CRITTER_H, CRITTER_W, STRIP_H, cardBarSvg, critterSvg, sharesSvg, stripSvg } from './art'
import { absolute, byFolder, entryOf, gapsText, hitsIn, isLookingOnly, linesIn, linesSeen, mergeEdit, mergeLooks, putFile, seenText, shellLooks } from './context'
import type { Look } from './context'

const brief = atom({ plugin: 'stpx', key: 'brief' } as const, null)
const tasks = atom({ plugin: 'stpx', key: 'tasks' } as const, [])
const tests = atom({ plugin: 'stpx', key: 'tests' } as const, 'none')
const signals = atom({ plugin: 'stpx', key: 'signals' } as const, { todo: 0, debug: 0, emptyCatch: 0 })
const isAutopilot = atom({ plugin: 'stpx', key: 'isAutopilot' } as const, false)
const isOwnership = atom({ plugin: 'stpx', key: 'isOwnership' } as const, false)
const isDetailed = atom({ plugin: 'stpx', key: 'isDetailed' } as const, false)
const isBarHidden = atom({ plugin: 'stpx', key: 'isBarHidden' } as const, false)
const agents = atom({ plugin: 'stpx', key: 'agents' } as const, [])
// Files the agent created in the project this session, relative to its root, for the hygiene check.
const created = atom({ plugin: 'stpx', key: 'created' } as const, [])
// The subagent whose conversation the panel shows, and the card whose actions are open.
const openAgent = atom({ plugin: 'stpx', key: 'openAgent' } as const, null)
const menuAgent = atom({ plugin: 'stpx', key: 'menuAgent' } as const, null)
// The model the API reports for the main chat's latest response: proof of where a request really went.
const answeredBy = atom({ plugin: 'stpx', key: 'answeredBy' } as const, '')
// Output tokens per second of the main chat's latest response, timed from its first streamed piece.
const speed = atom({ plugin: 'stpx', key: 'speed' } as const, 0)
// A response that streams for less than this arrives in one burst, so its rate would mean nothing.
const MIN_TIMED_MS = 500
// The live view: calls whose arguments are still streaming, then the calls that ran, oldest first.
const writing = atom({ plugin: 'stpx', key: 'writing' } as const, [])
const activity = atom({ plugin: 'stpx', key: 'activity' } as const, [])
const paneView = atom({ plugin: 'stpx', key: 'paneView' } as const, 'live')
// The files whose text the chat, or its subagents, has been given; and the one whose row is open on the map.
const seen = atom({ plugin: 'stpx', key: 'seen' } as const, [])
const openSeen = atom({ plugin: 'stpx', key: 'openSeen' } as const, '')
const MAX_FILES = 200
const MAX_ROWS = 60
// A file over this is left off the map: counting its lines would cost more than the row tells.
const MAX_COUNTED_BYTES = 2_000_000
// Files one call may add; a wide search touches more, and tells little of each.
const MAX_PER_CALL = 30
// Whether the side panel has opened by itself this session; it does so once, so closing it sticks.
const isPaneOffered = atom({ plugin: 'stpx', key: 'isPaneOffered' } as const, false)
const MAX_ACTIVITY = 40
const MAX_SHOWN = 12
// The rest between two redraws of the live view. A piece of a call's arguments arrives about every 50 ms.
const REDRAW_MS = 40
const PANE = 'stpx-agents'
const MAX_CARDS = 40
// How long a card the engine no longer lists may stay Working before it is drawn ended.
const LOST_AFTER_MS = 60_000
const CHAT_TAIL_BYTES = 256 * 1024
const CARD_COLORS = ['#d97757', '#14b8a6', '#eab308', '#22c55e', '#3b82f6', '#ec4899'] as const

/** A file's path relative to the project root, or undefined for one outside the project. */
async function inProject($: EngineInterface, path: string) {
  const root = (await $.session.cwd()).replace(/\\/g, '/').replace(/\/$/, '')
  const file = path.replace(/\\/g, '/')
  return file.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? file.slice(root.length + 1) : undefined
}

/** Records a file the agent created inside the project. */
async function noteCreated($: EngineInterface, path: string) {
  const rel = await inProject($, path)
  if (!rel || rel.startsWith('.stpx/')) return
  await update($, created, list => (list.includes(rel) ? list : [...list, rel]))
}

/** The scratch-looking files the agent created that are still on disk. */
async function scratchLeft($: EngineInterface) {
  const root = await $.session.cwd()
  const left: string[] = []
  for (const rel of (await read($, created)).filter(isScratch)) {
    if (await $.fs.exists(`${root}/${rel}`).catch(() => false)) left.push(rel)
  }
  return left
}

/** The tail of a subagent's transcript as chat lines, or why there is nothing to show. */
async function readAgentChat($: EngineInterface, agentId: string): Promise<ChatLine[] | string> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) return 'This session keeps no transcript on disk.'
  const path = agentTranscriptPath(transcriptPath, agentId)
  if (!(await $.fs.exists(path).catch(() => false))) return 'No transcript for this agent yet.'
  const { size } = await $.fs.stat(path)
  const offset = Math.max(0, size - CHAT_TAIL_BYTES)
  const lines = parseTranscript(String(await $.fs.read(path, { offset, length: size - offset })))
  return lines.length > 0 ? lines : 'Nothing in the transcript yet.'
}

async function openPane($: EngineInterface, view: PaneView) {
  await update($, isPaneOffered, () => true)
  await update($, paneView, () => view)
  void $.ui.open({ id: PANE, title: 'stpx' }).catch(() => undefined)
}

/** Opens the side panel the first time there is something to show in it. */
async function offerPane($: EngineInterface, view: PaneView) {
  if (!(await read($, isPaneOffered))) await openPane($, view)
}

/** A file's text and age on disk, or undefined for what is no countable text file. */
async function onDisk($: EngineInterface, path: string) {
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat?.kind !== 'file' || stat.size > MAX_COUNTED_BYTES) return undefined
  const text = await $.fs.read(path).catch(() => undefined)
  return text === undefined ? undefined : { path, mtimeMs: stat.mtimeMs, lines: linesIn(String(text)) }
}

/** Puts what a call showed of files on the map. */
async function noteLooks($: EngineInterface, looks: readonly Look[], isAgents: boolean) {
  const paths = [...new Set(looks.map(l => l.path))].slice(0, MAX_PER_CALL)
  if (paths.length === 0) return
  const found = (await Promise.all(paths.map(p => onDisk($, p)))).filter(f => f !== undefined)
  if (found.length === 0) return
  const at = await $.clock.now()
  await update($, seen, list =>
    found.reduce((all, f) => putFile(all, mergeLooks(entryOf(all, f.path, isAgents), { ...f, at, isAgents }, looks.filter(l => l.path === f.path))), list).slice(-MAX_FILES),
  )
}

/** Marks the files this chat read whose text has changed on disk since, and drops those that are gone. */
async function noteChanges($: EngineInterface) {
  const files = (await read($, seen)).filter(f => !f.isAgents && !f.isChanged)
  const now = await Promise.all(files.map(f => $.fs.stat(f.path).catch(() => undefined)))
  const moved = new Map(files.map((f, i) => [f.path, now[i]?.kind === 'file' ? now[i]!.mtimeMs : 0] as const).filter(([, t], i) => t !== files[i]!.mtimeMs))
  if (moved.size === 0) return
  // An edit noted while this looked has set a newer time, so only the time that was compared may be marked.
  const isMoved = (f: FileSeen) => !f.isAgents && moved.has(f.path) && files.some(x => x.path === f.path && x.mtimeMs === f.mtimeMs)
  await update($, seen, list => list.filter(f => !(isMoved(f) && moved.get(f.path) === 0)).map(f => (isMoved(f) ? { ...f, isChanged: true } : f)))
}

/** Follows a finished call onto the map: what it read, searched, wrote or changed. */
async function noteSeen($: EngineInterface, tool: string, args: Record<string, unknown>, result: unknown, isAgents: boolean) {
  const r = (result ?? {}) as Record<string, unknown>
  const cwd = await $.session.cwd()
  if (tool === 'Read') {
    const file = r.type === 'text' ? (r.file as { filePath?: unknown; startLine?: unknown; numLines?: unknown }) : undefined
    const from = Number(file?.startLine) || 1
    if (file) await noteLooks($, [{ path: absolute(String(file.filePath ?? args.file_path), cwd), from, to: from + Number(file.numLines ?? 0) - 1 }], isAgents)
  } else if (tool === 'Grep') {
    const only = typeof args.path === 'string' ? absolute(args.path, cwd) : undefined
    const hits = r.mode === 'content' && typeof r.content === 'string' ? hitsIn(r.content, typeof r.cwd === 'string' ? r.cwd : cwd, only) : new Map()
    await noteLooks($, [...hits].flatMap(([path, ranges]) => ranges.map(([from, to]: [number, number]) => ({ path, from, to, isSearch: true }))), isAgents)
  } else if ((tool === 'Bash' || tool === 'PowerShell') && typeof args.command === 'string') {
    const isPowerShell = tool === 'PowerShell'
    if (typeof r.stdout === 'string' && !r.backgroundTaskId) {
      const looks = shellLooks(args.command, r.stdout, cwd, isPowerShell)
      // Of an output too long to hand over whole, the agent got a piece; which lines, the result does not say.
      await noteLooks($, r.persistedOutputPath ? looks.map(l => ({ path: l.path, isSearch: true })) : looks, isAgents)
    }
    if (!isLookingOnly(args.command, isPowerShell)) await noteChanges($)
  } else if (EDIT_TOOLS.has(tool)) {
    const file = await onDisk($, absolute(String(args.file_path ?? args.notebook_path ?? ''), cwd))
    if (!file) return
    const hunks = tool !== 'Write' && Array.isArray(r.structuredPatch) ? r.structuredPatch : []
    if (tool !== 'Write' && hunks.length === 0) return
    const at = await $.clock.now()
    await update($, seen, list => putFile(list, mergeEdit(entryOf(list, file.path, isAgents), { ...file, at, isAgents }, hunks)).slice(-MAX_FILES))
    if (isAgents) await noteChanges($)
  }
}

/** Logs a subagent's tool call on its card: the last three steps and a count. */
async function noteStep($: EngineInterface, agentId: string, line: string) {
  await update($, agents, cards =>
    cards.map(c => (c.id === agentId ? { ...c, steps: [...c.steps, line].slice(-3), stepCount: c.stepCount + 1 } : c)),
  )
}

/** Replaces the task list; a list that changed brings a dismissed bar back. */
async function setTasks($: EngineInterface, change: (list: Task[]) => Task[]) {
  const before = JSON.stringify(await read($, tasks))
  await update($, tasks, change)
  if (JSON.stringify(await read($, tasks)) !== before) await update($, isBarHidden, () => false)
}
const router = atom({ plugin: 'stpx', key: 'router' } as const, 'off')
const pick = atom({ plugin: 'stpx', key: 'pick' } as const, null)
const NEXT_MODE: Record<RouterMode, RouterMode> = { off: 'suggest', suggest: 'auto', auto: 'off' }

const BRIEF_PATH = /(^|[\\/])\.stpx[\\/]brief\.md$/
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = ['Bash', 'PowerShell'] as const
const MAX_CONTINUES = 3
const SWITCH_LIMIT = 30_000

// Anthropic's guidance for unattended runs (Fable 5.2, Opus 5.5): name the stop patterns, give a check.
const AUTOPILOT =
  'Autopilot is on: the person is away and expects the work finished when they return. ' +
  'Keep working until every "Done when" check in .stpx/brief.md passes. A progress update, a plan or a question ' +
  'you could answer yourself is not a stopping point. Stop when the checks pass, or when the next step needs the ' +
  "person's yes (something irreversible or outward-facing) or information only they have; then say exactly what is left."

// Fable 5.2's ownership framing; it trades more output and broader changes for cleaner design.
const OWNERSHIP =
  'Ownership mode is on: treat this project as yours to maintain long term. Where the design is wrong, fix it at the ' +
  'root, including consolidating or reshaping existing code, and say what you changed beyond the request.'

const STATUSES: readonly TaskStatus[] = ['pending', 'in_progress', 'completed']
const isStatus = (s: unknown): s is TaskStatus => STATUSES.includes(s as TaskStatus)
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

let core = ''
let continues = 0
let currentModel = ''
// The session model auto routing started from, and whether the person has since overridden it with /model.
let routedFrom = ''
let isHeldByPerson = false
let hygieneNudged = false

async function briefPath($: EngineInterface) {
  return `${await $.session.cwd()}/.stpx/brief.md`
}

async function loadBrief($: EngineInterface) {
  const path = await briefPath($)
  const text = (await $.fs.exists(path)) ? String(await $.fs.read(path)) : ''
  await update($, brief, () => (text ? parseBrief(text) : null))
  return text
}

async function mirrorTask($: EngineInterface, tool: string, args: Record<string, unknown>, result: unknown) {
  if (tool === 'TodoWrite') {
    const todos = Array.isArray(args.todos) ? (args.todos as Record<string, unknown>[]) : []
    const next: Task[] = todos
      .filter(t => typeof t?.content === 'string')
      .map(t => ({ text: String(t.content), status: isStatus(t.status) ? t.status : 'pending' }))
    await setTasks($, () => next)
    return
  }
  if (tool === 'TaskCreate' && typeof args.subject === 'string') {
    const id = (result as { task?: { id?: unknown } } | undefined)?.task?.id
    const task: Task = { text: args.subject, status: 'pending', ...(typeof id === 'string' ? { id } : {}) }
    await setTasks($, list => [...list, task])
    return
  }
  if (tool === 'TaskUpdate' && typeof args.taskId === 'string') {
    const id = args.taskId
    await setTasks($, list =>
      args.status === 'deleted'
        ? list.filter(t => t.id !== id)
        : list.map(t =>
            t.id === id
              ? { ...t, ...(typeof args.subject === 'string' ? { text: args.subject } : {}), ...(isStatus(args.status) ? { status: args.status } : {}) }
              : t,
          ),
    )
  }
}

const texts = (...xs: unknown[]) => xs.filter((x): x is string => typeof x === 'string').join('\n')

/** Net leftovers an edit adds: what it writes minus what it replaces, so removing a TODO lowers the count. */
async function addSignals($: EngineInterface, args: Record<string, unknown>) {
  const edits = Array.isArray(args.edits) ? (args.edits as Record<string, unknown>[]) : []
  const added = signalsIn(texts(args.content, args.new_string, args.new_source, ...edits.map(x => x.new_string)))
  const removed = signalsIn(texts(args.old_string, ...edits.map(x => x.old_string)))
  const net = (k: keyof Signals) => added[k] - removed[k]
  await update($, signals, s => ({
    todo: Math.max(0, s.todo + net('todo')),
    debug: Math.max(0, s.debug + net('debug')),
    emptyCatch: Math.max(0, s.emptyCatch + net('emptyCatch')),
  }))
}

/** A step forward in a plan already listed: `advance` ends the current step and starts the next; `done` and `start` name steps from 1. */
function movePlan(list: Task[], args: Record<string, unknown>): Task[] {
  const done = new Set(Array.isArray(args.done) ? args.done.map(n => Number(n) - 1) : [])
  const isAdvance = args.advance === true
  const ended = list.map((t, i): Task => (done.has(i) || (isAdvance && t.status === 'in_progress') ? { ...t, status: 'completed' } : t))
  const start = typeof args.start === 'number' ? args.start - 1 : isAdvance ? ended.findIndex(t => t.status === 'pending') : -1
  if (!ended[start]) return ended
  return ended.map((t, i): Task => (i === start ? { ...t, status: 'in_progress' } : t.status === 'in_progress' ? { ...t, status: 'pending' } : t))
}

/** The plans this app's own planners keep: helper-desk's `plan` steps and the desktop task list's items. */
async function mirrorPlan($: EngineInterface, args: Record<string, unknown>) {
  const rows = (Array.isArray(args.steps) ? args.steps : Array.isArray(args.items) ? args.items : null) as Record<string, unknown>[] | null
  if (!rows) {
    await setTasks($, list => movePlan(list, args))
    return
  }
  const next: Task[] = rows
    .map(x => ({ text: String(x.text ?? x.content ?? ''), status: isStatus(x.status) ? x.status : ('pending' as const) }))
    .filter(t => t.text)
  await setTasks($, () => next)
}

/** Auto switches autopilot and ownership to the decided set; suggest only names a difference. */
async function applyModes($: EngineInterface, mode: RouterMode, set: ModeSet | undefined) {
  if (!set) return
  const now = { autopilot: await read($, isAutopilot), ownership: await read($, isOwnership) }
  const changes = [
    now.autopilot !== set.isAutopilot ? `autopilot ${set.isAutopilot ? 'on' : 'off'}` : '',
    now.ownership !== set.isOwnership ? `ownership ${set.isOwnership ? 'on' : 'off'}` : '',
  ].filter(Boolean)
  if (changes.length === 0) return
  if (mode === 'auto') {
    await update($, isAutopilot, () => set.isAutopilot)
    await update($, isOwnership, () => set.isOwnership)
    $.ui.toast(`stpx: ${changes.join(', ')} for this task`)
  } else {
    $.ui.toast(`stpx suggests ${changes.join(', ')} for this task (buttons above the prompt)`)
  }
}

const SWITCH_NOW = 'Switch now'
const SWITCH_ALWAYS = 'Always switch'

/** Past SWITCH_LIMIT a switch rewrites the whole context to cache, so the person decides, unless they chose always. */
async function shouldSwitch($: EngineInterface, name: string, contextTokens: number) {
  if ((await $.store.get('switch').catch(() => undefined)) === 'always') return true
  const answer = await $.ui
    .ask(`${name} fits this task better. Switching rewrites about ${formatTokens(contextTokens)} of context to the cache once. Switch?`, {
      header: 'stpx router',
      options: [SWITCH_NOW, 'Stay on this model', SWITCH_ALWAYS],
    })
    .catch(() => '')
  if (answer === SWITCH_ALWAYS) await $.store.set('switch', 'always').catch(() => undefined)
  return answer === SWITCH_NOW || answer === SWITCH_ALWAYS
}

const PLANNERS = /^mcp__(helper-desk__plan|ccd_turn__update_plan)$/
// The desktop app's end-of-turn call, which checks off its whole task list.
const PLAN_END = 'mcp__ccd_turn__wrap_up'
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk', 'channel'])

const signalCount = (s: Signals) => s.todo + s.debug + s.emptyCatch

export const register: Register = (on, options) => {
  const hasMythos = (options as { mythos?: unknown } | undefined)?.mythos === true

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    core = String(await $.fs.read(`${$.plugin.root}/core.md`)).trim()
    await loadBrief($)
    const saved = await $.store.get('router').catch(() => undefined)
    if (saved === 'suggest' || saved === 'auto') await update($, router, () => saved)
    return r
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      isHeldByPerson = false
      routedFrom = ''
      await update($, tasks, () => [])
      await update($, created, () => [])
      await update($, tests, () => 'none')
      await update($, speed, () => 0)
      await update($, writing, () => [])
      await update($, activity, () => [])
      await update($, seen, () => [])
      await update($, signals, () => ({ todo: 0, debug: 0, emptyCatch: 0 }))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!core || e.traits.includes('bare')) return r
    const extra = [(await read($, isAutopilot)) ? AUTOPILOT : '', (await read($, isOwnership)) ? OWNERSHIP : ''].filter(Boolean)
    const text = [core, ...extra].join('\n\n')
    return { sections: [...r.sections, { id: 'stpx:core', text, scope: 'session' as const }] }
  }).catch(($, e, next) => next(e))

  // The brief rides with the conversation's first message and comes back after compaction.
  on('prompt.context', async ($, e, next) => {
    const r = await next(e)
    const text = await loadBrief($)
    if (!text) return r
    return { ...r, blocks: [...r.blocks, { name: 'stpxBrief', text: `.stpx/brief.md, the agreed brief for this project:\n\n${clip(text, 4000)}` }] }
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    // Only a message from a person starts a fresh budget; the engine's own re-prompts do not.
    const isFromPerson = HUMAN_ORIGINS.has(e.origin.kind)
    if (isFromPerson) {
      continues = 0
      hygieneNudged = false
      // The person may have edited files since the last turn.
      await noteChanges($)
    }
    // While the person's /model choice holds, auto routing only suggests.
    const stored = await read($, router)
    const mode = stored === 'auto' && isHeldByPerson ? 'suggest' : stored
    const previous = await read($, pick)
    // A short follow-up ("ok, do it") belongs to the task already routed, so it keeps that pick.
    const isFollowUp = previous !== null && e.text.trim().length < 80
    if (mode !== 'off' && isFromPerson && !e.isMeta && e.text.trim() && !isFollowUp) {
      // Two small-model calls per new task, sent together; a failed call keeps what was there.
      const goal = (await read($, brief))?.goal
      const task = `Task: ${clip(e.text, 2000)}${goal ? `\nProject goal: ${goal}` : ''}`
      const [tierLabel, modeLabel] = await Promise.all([
        $.model.classify(choicesText(task, TIERS), TIERS.map(t => t.key), { model: 'haiku' }).catch(() => undefined),
        $.model.classify(choicesText(task, MODE_SETS), MODE_SETS.map(m => m.key), { model: 'haiku' }).catch(() => undefined),
      ])
      await applyModes($, mode, modeSetFor(modeLabel))
      const found = tierFor(tierLabel)
      const tier = found?.name === 'mythos · max' && !hasMythos ? { ...found, name: 'fable · max', model: 'fable' } : found
      if (tier) {
        const chosen = { name: tier.name, model: tier.model, ...(tier.effort ? { effort: tier.effort } : {}) }
        // A switch of model starts the prompt cache over (measured: 0 tokens read, the whole context written
        // again), so once a conversation is large a switch can cost more than the cheaper model saves.
        const contextTokens = (await $.session.usage().catch(() => null))?.context.tokens ?? 0
        const isSwitchCheap = previous === null || previous.name === tier.name || contextTokens < SWITCH_LIMIT
        if (mode === 'auto' && (isSwitchCheap || (await shouldSwitch($, tier.name, contextTokens)))) {
          await update($, pick, () => chosen)
          if (previous?.name !== tier.name) $.ui.toast(`stpx: running this on ${tier.name}`)
        } else if (mode === 'auto') {
          $.ui.toast(`stpx: staying on ${previous?.name ?? 'the current model'}`)
        } else if (currentModel && !isOnTier(currentModel, tier)) {
          await update($, pick, () => chosen)
          $.ui.toast(`stpx: you are on ${currentModel}; ${tier.name} fits this task better (/model to switch)`)
        }
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Auto routing rewrites the main loop's requests only; helper agents keep the model they were given.
  // It also reads the plan from each response's tool calls: a planner such as helper-desk answers its own
  // tool before the call reaches this plugin's tool.call hook, but every call passes through here.
  on('turn.step', async function* ($, e, next) {
    const isAuto = !e.agentId && !isHeldByPerson && (await read($, router)) === 'auto'
    const picked = isAuto ? await read($, pick) : null
    if (picked && !e.agentId) {
      // The session's own model only changes when the person runs /model; their choice outranks the router's.
      if (!routedFrom) routedFrom = e.model
      else if (e.model !== routedFrom) {
        isHeldByPerson = true
        $.ui.toast('stpx: you switched with /model, so auto routing waits until you press the router button')
      }
    }
    if (!e.agentId) currentModel = e.model
    const chosen = isHeldByPerson ? null : picked
    const stream = next(chosen ? { ...e, model: chosen.model, ...(chosen.effort ? { effort: chosen.effort } : {}) } : e)
    let startedAt: number | undefined
    const calls = new Map<number, { id: string; name: string; json: string; drawnAt: number }>()
    const dropWriting = async () => {
      if ((await read($, writing)).some(w => w.agentId === e.agentId)) await update($, writing, list => list.filter(w => w.agentId !== e.agentId))
    }
    // A call refused before it ran leaves its entry here; the loop's next request clears it.
    await dropWriting()
    let isWhole = false
    try {
      for await (const chunk of stream) {
        if (!e.agentId) startedAt ??= await $.clock.now()
        yield chunk
        if (chunk.kind === 'tool' && isLive(chunk.name)) calls.set(chunk.index, { id: chunk.id, name: chunk.name, json: '', drawnAt: 0 })
        const call = chunk.kind === 'input' ? calls.get(chunk.index) : undefined
        if (!call || chunk.kind !== 'input') continue
        call.json += chunk.json
        if ((await $.clock.now()) - call.drawnAt < REDRAW_MS) continue
        const input = partialInput(call.json)
        if (!input) continue
        const entry = entryFor(call.id, call.name, input, 'writing', e.agentId)
        await update($, writing, list => (list.some(w => w.id === entry.id) ? list.map(w => (w.id === entry.id ? entry : w)) : [...list, entry]))
        if (EDIT_TOOLS.has(call.name)) await offerPane($, 'live')
        // Timed from the end of the redraw, so a slow one drops frames instead of falling behind the stream.
        call.drawnAt = await $.clock.now()
      }
      isWhole = true
    } finally {
      if (!isWhole) await dropWriting()
    }
    const r = await stream.result
    const elapsed = startedAt === undefined ? 0 : (await $.clock.now()) - startedAt
    const output = r.usage?.output_tokens ?? 0
    if (output > 0 && elapsed >= MIN_TIMED_MS) await update($, speed, () => Math.round((output * 1000) / elapsed))
    const replied = r.usage?.model
    if (!e.agentId && replied && replied !== (await read($, answeredBy))) await update($, answeredBy, () => replied)
    if (!e.agentId) {
      for (const use of r.toolUses) {
        const input = (use.input ?? {}) as Record<string, unknown>
        if (PLANNERS.test(use.name)) await mirrorPlan($, input)
        else if (use.name === PLAN_END) await setTasks($, list => list.map(t => ({ ...t, status: 'completed' })))
        else if (use.name === 'TodoWrite') await mirrorTask($, 'TodoWrite', input, undefined)
      }
    }
    return r
  })

  for (const tool of SHELL_TOOLS) {
    on('tool.check', { tool }, async ($, e, next) => {
      const command = (e.input as { command?: unknown }).command
      const why = typeof command === 'string' ? riskOf(command) : undefined
      return why ? { decision: 'ask' as const, reason: `stpx: ${why}. Run it?` } : next(e)
    }).catch(($, e, next) => next(e))
  }

  on('tool.call', async ($, e, next) => {
    const target = e.tool === 'Write' ? (e as unknown as { file_path?: unknown }).file_path : undefined
    const isNewFile = typeof target === 'string' && !(await $.fs.exists(target).catch(() => true))
    const args = e as unknown as Record<string, unknown>
    const entry = isLive(e.tool) ? entryFor(e.tool_use_id, e.tool, args, 'running', e.agentId) : undefined
    if (entry) {
      await update($, activity, list => [...list.filter(a => a.id !== entry.id), entry].slice(-MAX_ACTIVITY))
      await update($, writing, list => list.filter(w => w.id !== entry.id))
      if (EDIT_TOOLS.has(e.tool)) await offerPane($, 'live')
    }
    const r = await next(e)
    if (entry) {
      const ended = finishEntry(entry, e.tool, r.result, r.deny !== undefined || r.isError === true)
      await update($, activity, list => list.map(a => (a.id === ended.id ? ended : a)))
    }
    if (isNewFile && r.deny === undefined && !r.isError) await noteCreated($, target)
    if (r.deny === undefined && !r.isError) await noteSeen($, e.tool, args, r.result, e.agentId !== undefined).catch(() => undefined)
    if (e.agentId) {
      if (r.deny === undefined && !isPlumbing(e.tool)) await noteStep($, e.agentId, describeStep(e.tool, args))
      return r
    }
    if (r.deny !== undefined) return r
    const path = typeof args.file_path === 'string' ? args.file_path : typeof args.notebook_path === 'string' ? args.notebook_path : ''

    if (EDIT_TOOLS.has(e.tool) && path) {
      if (BRIEF_PATH.test(path)) {
        await loadBrief($)
        $.ui.invalidate('prompt.context')
      } else {
        // A scratch file outside the project is no leftover in it, and changes nothing its tests cover.
        const isOurs = (await inProject($, path)) !== undefined
        if (isOurs) await addSignals($, args)
        if (isOurs && isSource(path)) await update($, tests, t => (t === 'pass' ? 'stale' : t))
      }
    } else if ((e.tool === 'Bash' || e.tool === 'PowerShell') && typeof args.command === 'string' && isTestCommand(args.command)) {
      const state: TestState = r.isError ? 'fail' : 'pass'
      await update($, tests, () => state)
    } else if (e.tool === 'TaskCreate' || e.tool === 'TaskUpdate') {
      if (!r.isError) await mirrorTask($, e.tool, args, r.result)
    }
    return r
  }).catch(($, e, next) => next(e))

  // Autopilot: a stop with done checks still open sends the agent back, a bounded number of times.
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    if (r.block) return r
    // Hygiene, once per prompt: scratch or backup files the agent created should not outlive the task.
    if (!hygieneNudged) {
      const left = await scratchLeft($)
      if (left.length > 0) {
        hygieneNudged = true
        return {
          ...r,
          block:
            `stpx hygiene: you created these files, and they look like scratch or backup copies:\n${left.map(f => `- ${f}`).join('\n')}\n` +
            'Delete the ones that were only for a one-off check. Keep any that belong in the project and say in one line why.',
        }
      }
    }
    if (!(await read($, isAutopilot))) return r
    // Read the file again: a box ticked through the shell or by the person never passed through tool.call.
    await loadBrief($)
    const open = ((await read($, brief))?.done ?? []).filter(d => !d.isDone)
    if (open.length === 0 || continues >= MAX_CONTINUES) return r
    continues += 1
    const list = open.map(d => `- ${d.text}`).join('\n')
    return {
      ...r,
      block:
        `stpx autopilot (${continues}/${MAX_CONTINUES}): these done checks in .stpx/brief.md are still open:\n${list}\n` +
        'Continue with them and tick each one in the brief once its check passes. If one cannot be done here, say why in the brief and stop.',
    }
  }).catch(($, e, next) => next(e))

  // After a compaction the chat holds a summary of what it had read, not the text.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId && e.trigger !== 'precompute' && !('skip' in r)) {
      await update($, seen, list => list.map(f => (f.isAgents ? f : { ...f, isSummarized: true })))
    }
    return r
  }).catch(($, e, next) => next(e))

  // The subagent panel: a card per subagent, opened the first time one starts.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (!r.agentId) return r
    const id = r.agentId
    const startedAt = await $.clock.now()
    const list = await read($, agents)
    const card: AgentCard = {
      id,
      title: e.description,
      type: e.subagentType,
      model: r.model ?? '',
      status: 'running',
      startedAt,
      tokens: 0,
      steps: [],
      stepCount: 0,
      color: list.length % CARD_COLORS.length,
      prompt: e.prompt,
    }
    await update($, agents, cards => [...cards.filter(c => c.id !== id), card].slice(-MAX_CARDS))
    if (list.length === 0) await offerPane($, 'agents')
    return r
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    const endedAt = await $.clock.now()
    const live = (await $.agent.list()).find(a => a.id === e.agentId)
    await update($, agents, cards =>
      cards.map(c => (c.id === e.agentId ? { ...c, status: e.status, endedAt, tokens: live?.tokenCount ?? c.tokens } : c)),
    )
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Button, Code, Input, Progress, Text } = els
    const view = await read($, paneView)
    const known = await read($, agents)
    const tab = (id: PaneView, label: string) => (
      <Button key={`tab-${id}`} plain onPress={() => update($, paneView, () => id)}>
        <Text bold={view === id} dimColor={view !== id} color={view === id ? BAR_COLORS.MID : undefined}>{label}</Text>
      </Button>
    )
    // Clears the tab in view. Work still running stays, since its card would come back at its next step.
    const canClear =
      view === 'live' ? (await read($, activity)).some(a => a.state !== 'running') : view === 'context' ? (await read($, seen)).length > 0 : known.some(c => c.status !== 'running')
    const clear = async () => {
      if (view === 'live') await update($, activity, list => list.filter(a => a.state === 'running'))
      else if (view === 'context') {
        await update($, seen, () => [])
        await update($, openSeen, () => '')
      } else {
        await update($, agents, cards => cards.filter(c => c.status === 'running'))
        await update($, openAgent, () => null)
        await update($, menuAgent, () => null)
      }
    }
    const tabs = (
      <Box key="tabs" flexDirection="row" justifyContent="space-between" marginBottom={1}>
        <Box flexDirection="row" columnGap={2}>
          {tab('live', 'Live code')}
          {tab('context', 'Context')}
          {tab('agents', known.length > 0 ? `Agents · ${known.length}` : 'Agents')}
        </Box>
        {canClear ? <Button key="clear" plain dimColor label="Clear" onPress={clear} /> : null}
      </Box>
    )

    if (view === 'live') {
      // Newest first: the engine owns the pane's scroll, so the top is the one place always in sight.
      const ran = await read($, activity)
      // A call that starts to run is in both lists for a moment.
      const streaming = (await read($, writing)).filter(w => !ran.some(a => a.id === w.id))
      const shownCalls = [...ran, ...streaming].slice(-MAX_SHOWN).reverse()
      // Looks in a row by one agent share a card.
      const groups: LiveEntry[][] = []
      for (const a of shownCalls) {
        const last = groups.at(-1)?.[0]
        if (a.isLook && last?.isLook && last.agentId === a.agentId) groups.at(-1)!.push(a)
        else groups.push([a])
      }
      const look: Record<LiveEntry['state'], { mark: string; color: string }> = {
        writing: { mark: '✎ writing', color: BAR_COLORS.MID },
        running: { mark: '… running', color: BAR_COLORS.MID },
        done: { mark: '✓', color: 'green' },
        failed: { mark: '✗', color: 'red' },
      }
      return (
        <Box flexDirection="column">
          {tabs}
          {shownCalls.length === 0 ? <Text dimColor>Code appears here as the agent reads, writes and runs it.</Text> : null}
          {groups.map((group, g) => {
            const a = group[0]!
            const who = a.agentId ? (known.find(c => c.id === a.agentId)?.title ?? 'subagent') : ''
            if (a.isLook) {
              // Only the newest look shows its text; the rest are a list of where the agent went.
              const text = a.output || a.code
              return (
                <Box key={`look-${group.at(-1)!.id}`} flexDirection="column" borderStyle="round" paddingX={1} marginBottom={1}>
                  <Text bold>{group.length === 1 ? 'Looked at' : `Looked at · ${group.length} calls`}</Text>
                  {who ? <Text dimColor wrap="truncate-end">{who}</Text> : null}
                  {group.map(l => (
                    <Box key={l.id} flexDirection="row" justifyContent="space-between" gap={1}>
                      <Text wrap="truncate-end" dimColor={l !== a || g > 0}>{l.title.replace(/^(Running: |Reading )/, '')}</Text>
                      <Box flexShrink={0} flexDirection="row" gap={1}>
                        {l.startLine && l.code ? <Text dimColor>{`lines ${l.startLine}–${l.startLine + l.code.split('\n').length + l.hidden - 1}`}</Text> : null}
                        <Text color={look[l.state].color}>{l.state === 'running' ? '…' : look[l.state].mark}</Text>
                      </Box>
                    </Box>
                  ))}
                  {g === 0 && text ? <Code source={text} path={a.path} startLine={a.output ? undefined : a.startLine} wrap="truncate-end" /> : null}
                </Box>
              )
            }
            return (
              <Box key={a.id} flexDirection="column" borderStyle="round" paddingX={1} marginBottom={1}>
                <Box flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text bold wrap="truncate-end">{a.title}</Text>
                  <Box flexShrink={0}>
                    <Text color={look[a.state].color}>{look[a.state].mark}</Text>
                  </Box>
                </Box>
                {who ? <Text dimColor wrap="truncate-end">{who}</Text> : null}
                {a.earlier > 0 ? <Text dimColor>{`${a.earlier} earlier lines`}</Text> : null}
                {a.code ? <Code source={a.code} format={a.format} path={a.path} language={a.language} startLine={a.startLine} wrap="truncate-end" /> : null}
                {a.hidden > 0 ? <Text dimColor>{`${a.hidden} more lines`}</Text> : null}
                {a.output ? <Code source={a.output} wrap="truncate-end" /> : null}
              </Box>
            )
          })}
        </Box>
      )
    }
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : null

    if (view === 'context') {
      const all = await read($, seen)
      const opened = await read($, openSeen)
      const root = await $.session.root()
      const home = root.replace(/\\/g, '/').replace(/\/$/, '')
      const context = (await $.session.usage({ breakdown: 'summary' }).catch(() => null))?.context
      const parts = context?.breakdown
      const mine = all.filter(f => !f.isAgents)
      const held = mine.filter(f => !f.isSummarized)
      const theirs = all.filter(f => f.isAgents && !entryOf(mine, f.path, false))
      const shownMine = [...mine].sort((a, b) => b.at - a.at).slice(0, MAX_ROWS)
      const newest = shownMine[0]
      const cols = Math.max(40, (e.props.bodyColumns as number) || 60)
      const [nameW, wordsW, tokensW] = [Math.floor(cols * 0.32), 18, 6]
      const stripCols = Math.max(6, cols - nameW - wordsW - tokensW - 5)
      const stripPx = Math.min(700, stripCols * 7)
      // Past this many lines every strip is full length, so one huge file does not shrink the rest to dots.
      const longest = Math.min(1500, Math.max(1, ...all.map(f => f.total)))
      const GRAY = '#8a8a8a'
      const YELLOW = '#d9a514'
      const nameIn = (path: string) => (path.toLowerCase().startsWith(`${home.toLowerCase()}/`) ? path.slice(home.length + 1) : path)
      const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1)
      const ask = (text: string) => $.prompt.fill({ text, mode: 'append' })

      const strip = (f: FileSeen, color: string) => {
        // A square root keeps a short file readable next to a long one.
        const share = Math.max(0.15, Math.min(1, Math.sqrt(f.total / longest)))
        if (Svg) return <Svg source={stripSvg(f.ranges, f.total, color, share, stripPx)} alt={seenText(f)} width={stripPx} height={STRIP_H} />
        const cells = Math.max(2, Math.round(stripCols * share))
        const runs: { isSeen: boolean; n: number }[] = []
        for (let i = 0; i < cells; i++) {
          const [from, to] = [(i / cells) * f.total, ((i + 1) / cells) * f.total]
          const isSeen = f.ranges.some(([a, b]) => a - 1 < to && b > from)
          if (runs.at(-1)?.isSeen === isSeen) runs.at(-1)!.n++
          else runs.push({ isSeen, n: 1 })
        }
        return (
          <Box flexDirection="row">
            {runs.map((r, i) => (
              <Text key={`r${i}`} color={r.isSeen ? color : undefined} dimColor={!r.isSeen}>{(r.isSeen ? '█' : '░').repeat(r.n)}</Text>
            ))}
          </Box>
        )
      }

      const row = (f: FileSeen) => {
        const id = `${f.isAgents ? 'a' : 'm'}:${f.path}`
        const isOpen = opened === id
        const color = f.isSummarized || f.isAgents ? GRAY : f.isChanged ? YELLOW : BAR_COLORS.MID
        const words = f.isSummarized ? 'summarized' : f.isChanged ? 'changed since' : seenText(f)
        const gaps = linesSeen(f.ranges) > 0 && !f.isSummarized && !f.isChanged ? gapsText(f) : ''
        const name = nameIn(f.path)
        return (
          <Box key={id} flexDirection="column">
            <Button key={`seen-${id}`} plain label={`${name}: ${words}`} onPress={() => update($, openSeen, v => (v === id ? '' : id))}>
              <Box flexDirection="row" alignItems="center" gap={1}>
                <Box width={nameW} flexShrink={0}>
                  <Text bold={f === newest} dimColor={f.isSummarized} wrap={f.isAgents ? 'truncate-start' : 'truncate-end'}>{`${f.isAgents ? name : lastPart(f.path)}${f.isEdited ? ' ✎' : ''}`}</Text>
                </Box>
                <Box width={stripCols} flexGrow={1} flexShrink={1}>{strip(f, color)}</Box>
                <Box width={wordsW} flexShrink={0} justifyContent="flex-end">
                  <Text color={f.isChanged && !f.isSummarized ? YELLOW : undefined} dimColor={!f.isChanged || f.isSummarized}>{words}</Text>
                </Box>
                <Box width={tokensW} flexShrink={0} justifyContent="flex-end">
                  <Text dimColor>{f.tokens > 0 && !f.isSummarized ? formatTokens(f.tokens) : ''}</Text>
                </Box>
              </Box>
            </Button>
            {isOpen ? (
              <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
                <Text dimColor wrap="wrap">
                  {[
                    f.isSummarized ? 'Read before this chat was compacted, so only a summary of it is left' : `Looked at ${f.reads} time${f.reads === 1 ? '' : 's'}`,
                    f.isEdited ? 'edited in this chat' : '',
                    f.isChanged && !f.isSummarized ? 'the text on disk has changed since' : '',
                    gaps ? `not seen: lines ${gaps}` : '',
                  ].filter(Boolean).join(' · ')}
                </Text>
                <Box flexDirection="row" columnGap={2}>
                  {gaps ? <Button key={`rest-${id}`} plain label="Ask to read the rest" onPress={() => ask(`Read the rest of ${name} (lines ${gaps}).`)} /> : null}
                  {f.isSummarized || f.isChanged || f.isAgents ? <Button key={`again-${id}`} plain label="Ask to read it" onPress={() => ask(`Read ${name} again.`)} /> : null}
                  <Button key={`path-${id}`} plain label="Copy path" onPress={p => $.ui.copy({ text: f.path, surface: p.surface })} />
                </Box>
              </Box>
            ) : null}
          </Box>
        )
      }

      // What the agent left unread in the folders it did read from: the place to look for what it missed.
      const folders = byFolder(shownMine, root)
      const unread = new Map(
        await Promise.all(
          folders.map(async folder => {
            if (/^([A-Za-z]:)?\//.test(folder.name)) return [folder.name, [] as string[]] as const
            const entries = await $.fs.list(`${home}/${folder.name}`).catch(() => [])
            const known = new Set(mine.map(f => f.path.toLowerCase()))
            const here = `${home}/${folder.name === './' ? '' : folder.name}`.toLowerCase()
            return [folder.name, entries.filter(x => x.kind === 'file' && !x.name.startsWith('.') && !known.has(here + x.name.toLowerCase())).map(x => x.name)] as const
          }),
        ),
      )

      const sum = (list: readonly FileSeen[]) => list.reduce((n, f) => n + f.tokens, 0)
      const used = parts?.categories.filter(c => c.kind === 'used') ?? []
      const chat = used.find(c => c.id === 'messages')?.tokens ?? 0
      const setup = used.reduce((n, c) => n + c.tokens, 0) - chat
      const files = Math.min(chat, sum(held))
      const shares = [
        { name: 'Files read', tokens: files, color: BAR_COLORS.MID },
        { name: 'Rest of the chat', tokens: chat - files, color: '#6f9bc4' },
        { name: 'Instructions and tools', tokens: setup, color: GRAY },
      ]
      const window = parts?.rawMaxTokens ?? 0
      const changed = held.filter(f => f.isChanged)
      const summarized = mine.length - held.length
      const barCols = Math.max(20, cols - 2)
      const heading = (text: string, right = '') => (
        <Box flexDirection="row" justifyContent="space-between" marginTop={1}>
          <Text bold wrap="truncate-end">{text}</Text>
          <Text dimColor>{right}</Text>
        </Box>
      )

      return (
        <Box flexDirection="column">
          {tabs}
          {parts ? (
            <Box key="window" flexDirection="column" marginBottom={1}>
              <Box flexDirection="row" justifyContent="space-between">
                <Text bold>{`${formatTokens(parts.totalTokens)} of ${formatTokens(window)} tokens in context`}</Text>
                <Text dimColor>{`${parts.percentage}%`}</Text>
              </Box>
              {Svg ? (
                <Svg source={sharesSvg(shares, window, Math.min(1200, barCols * 7))} alt={`${parts.percentage}% of the context is in use`} width={Math.min(1200, barCols * 7)} height={STRIP_H} />
              ) : (
                <Progress label="context" value={Math.min(1, parts.totalTokens / Math.max(1, window))} max={1} color={BAR_COLORS.MID} />
              )}
              <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
                {shares.map(s => (
                  <Text key={s.name} dimColor><Text color={s.color}>●</Text>{` ${s.name} ${formatTokens(s.tokens)}`}</Text>
                ))}
              </Box>
            </Box>
          ) : null}
          {changed.length > 0 ? (
            <Box key="changed" flexDirection="column" borderStyle="round" borderColor={YELLOW} paddingX={1}>
              <Text bold>{`${changed.length} file${changed.length === 1 ? ' has' : 's have'} changed since the agent read ${changed.length === 1 ? 'it' : 'them'}`}</Text>
              <Text dimColor wrap="wrap">{changed.slice(0, 6).map(f => nameIn(f.path)).join(', ') + (changed.length > 6 ? ` and ${changed.length - 6} more` : '')}</Text>
              <Button key="reread" plain label={changed.length === 1 ? 'Ask to read it again' : 'Ask to read them again'} onPress={() => ask(`Changed since you read ${changed.length === 1 ? 'it' : 'them'}, please read again: ${changed.map(f => nameIn(f.path)).join(', ')}.`)} />
            </Box>
          ) : null}
          {summarized > 0 ? <Text key="summarized" dimColor wrap="wrap">{`${summarized} file${summarized === 1 ? ' was' : 's were'} read before the chat was compacted. The agent now has a summary, not the text.`}</Text> : null}
          {mine.length === 0 ? <Text dimColor>Files appear here as the agent reads them.</Text> : null}
          {folders.map(folder => {
            const rest = unread.get(folder.name) ?? []
            return (
              <Box key={`dir-${folder.name}`} flexDirection="column">
                {heading(folder.name === './' ? 'Project root' : folder.name, `${folder.files.length} read`)}
                {folder.files.map(row)}
                {rest.length > 0 ? <Text dimColor wrap="truncate-end">{`Not read: ${rest.slice(0, 8).join(', ')}${rest.length > 8 ? ` and ${rest.length - 8} more` : ''}`}</Text> : null}
              </Box>
            )
          })}
          {mine.length > MAX_ROWS ? <Text dimColor>{`${mine.length - MAX_ROWS} files read earlier are not shown`}</Text> : null}
          {theirs.length > 0 ? (
            <Box key="agents-only" flexDirection="column">
              {heading('Read only by subagents', `${theirs.length}`)}
              <Text dimColor wrap="wrap">This chat has their reports, not these files.</Text>
              {theirs.slice(-MAX_ROWS / 2).map(row)}
            </Box>
          ) : null}
          {parts && parts.memoryFiles.length > 0 ? (
            <Box key="memory" flexDirection="column">
              {heading('Loaded at the start')}
              {parts.memoryFiles.map(m => (
                <Box key={m.path} flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text dimColor wrap="truncate-start">{nameIn(m.path.replace(/\\/g, '/'))}</Text>
                  <Text dimColor>{formatTokens(m.tokens)}</Text>
                </Box>
              ))}
            </Box>
          ) : null}
        </Box>
      )
    }
    const live = new Map((await $.agent.list().catch(() => [])).map(a => [a.id, a]))
    const now = await $.clock.now()
    // A run the engine counts as over is drawn over, even before its report arrives. One the engine
    // no longer lists at all was dropped without a report, so after a grace period it is drawn ended.
    const over: Record<string, AgentCard['status']> = { completed: 'completed', failed: 'failed', killed: 'stopped' }
    const cards = known.map(c => {
      if (c.status !== 'running') return c
      const a = live.get(c.id)
      const ended = a ? over[a.taskStatus] : now - c.startedAt > LOST_AFTER_MS ? 'stopped' : undefined
      return ended ? { ...c, status: ended } : c
    })
    const opened = await read($, openAgent)
    const menu = await read($, menuAgent)
    const usage = await $.session.usage().catch(() => null)
    // Every request the subagent made, as /cost counts them; the latest reading before the first count.
    const tokensOf = (c: AgentCard) => {
      const a = live.get(c.id)
      const summed = (a?.usage ?? []).reduce((n, u) => n + u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, 0)
      return summed || a?.tokenCount || c.tokens
    }
    const stateOf = (c: AgentCard) => (c.status === 'running' ? 'Working' : c.status === 'completed' ? 'Done' : c.status === 'failed' ? 'Failed' : 'Ended')
    const describe = (c: AgentCard) => {
      const a = live.get(c.id)
      const level = a?.effort ?? a?.lastRequest?.effort
      return `${c.type} · ${prettyModel(a?.model ?? c.model)}${level !== undefined ? ` · ${level}` : ''}`
    }

    // Opening a subagent: its live transcript in the main view, as the tasks list does; once the engine
    // has dropped it that view is refused, so the panel shows what its transcript file holds instead.
    const openMain = async (id: string) => {
      const r = await $.ui.view({ agentId: id })
      if ('deny' in r && r.deny) await update($, openAgent, () => id)
    }
    const messageBox = (id: string) => (
      <Input
        key={`msg-${id}`}
        placeholder="Message this agent"
        submitLabel="Send"
        onSubmit={async text => {
          if (!text.trim()) return
          const sent = await $.session.send({ to: { agentId: id }, text: text.trim() })
          $.ui.toast(sent.isDelivered ? 'stpx: message sent to the agent' : `stpx: not sent: ${sent.reason}`)
        }}
      />
    )

    if (cards.length === 0) {
      return (
        <Box flexDirection="column">
          {tabs}
          <Text dimColor>No subagents in this chat yet.</Text>
        </Box>
      )
    }

    const shown = opened ? cards.find(c => c.id === opened) : undefined
    if (shown) {
      const chat = await readAgentChat($, shown.id)
      const style: Record<ChatLine['role'], { prefix: string; color?: string; dim?: boolean }> = {
        task: { prefix: 'Task: ' },
        agent: { prefix: '' },
        tool: { prefix: '→ ', dim: true },
        result: { prefix: '', dim: true },
        error: { prefix: '✗ ', color: 'red' },
        you: { prefix: 'You: ', color: BAR_COLORS.MID },
      }
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" columnGap={2}>
            <Button key="back" plain label="← All agents" onPress={() => update($, openAgent, () => null)} />
            {live.has(shown.id) ? <Button key={`main-${shown.id}`} plain label="Open in main view" onPress={() => openMain(shown.id)} /> : null}
          </Box>
          <Box flexDirection="column">
            <Text bold>{shown.title}</Text>
            <Text dimColor>{`${describe(shown)} · ${stateOf(shown)} · ${formatTokens(tokensOf(shown))} tokens`}</Text>
          </Box>
          <Box flexDirection="column">
            {typeof chat === 'string' ? (
              <Text dimColor>{chat}</Text>
            ) : (
              chat.map((l, i) => (
                <Text key={`l${i}`} color={style[l.role].color} dimColor={style[l.role].dim} bold={l.role === 'task'} wrap="wrap">
                  {`${style[l.role].prefix}${clip(l.text, 600)}`}
                </Text>
              ))
            )}
          </Box>
          {messageBox(shown.id)}
        </Box>
      )
    }

    const totalTokens = cards.reduce((n, c) => n + tokensOf(c), 0)
    const first = Math.min(...cards.map(c => c.startedAt))
    const last = cards.some(c => c.status === 'running') ? now : Math.max(...cards.map(c => c.endedAt ?? now))
    const running = cards.filter(c => c.status === 'running')
    const finished = cards.filter(c => c.status !== 'running')
    const barPx = Math.max(120, Math.min(900, ((e.props.bodyColumns as number) || 60) * 8 - 130))

    const stat = (label: string, value: string) => (
      <Box key={label} flexDirection="column" borderStyle="round" paddingX={1} flexGrow={1}>
        <Text dimColor>{label}</Text>
        <Text bold color={BAR_COLORS.MID}>{value}</Text>
      </Box>
    )

    const card = (c: AgentCard) => {
      const color = c.status === 'failed' ? 'red' : CARD_COLORS[c.color]!
      const state = stateOf(c)
      const isWorking = c.status === 'running'
      const body = (
        <Box flexDirection="column" flexGrow={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold wrap="truncate-end">{c.title}</Text>
            <Text color={c.status === 'completed' ? 'green' : undefined}>{c.status === 'completed' ? '✓' : isWorking ? '…' : '✗'}</Text>
          </Box>
          <Box flexDirection="row" justifyContent="space-between">
            <Text dimColor wrap="truncate-end">{describe(c)}</Text>
            <Text dimColor>{`${formatTokens(tokensOf(c))} tokens · ${formatDuration((c.endedAt ?? now) - c.startedAt)}`}</Text>
          </Box>
          <Text color={isWorking ? BAR_COLORS.MID : c.status === 'completed' ? 'green' : 'red'}>{`${state} · ${c.stepCount} steps`}</Text>
          {c.steps.map((s, i) => (
            <Text key={`s${i}`} dimColor wrap="truncate-end">{s}</Text>
          ))}
          {Svg ? (
            <Svg source={cardBarSvg(color, isWorking, barPx)} alt={`${c.title}: ${state}`} width={barPx} height={CARD_BAR} />
          ) : (
            <Progress label={`${state} · ${c.stepCount} steps`} value={isWorking ? undefined : 1} max={1} color={color} />
          )}
        </Box>
      )
      // On a desktop the whole card is one button; the terminal's Progress cannot sit in one, so there
      // the menu's Open does it.
      const face = Svg ? (
        <Button key={`open-${c.id}`} plain label={c.title} onPress={() => openMain(c.id)}>
          <Box flexDirection="row" gap={1}>
            <Box flexShrink={0}>
              <Svg source={critterSvg(color, isWorking, c.status === 'completed')} alt={isWorking ? 'working' : state} width={CRITTER_W} height={CRITTER_H} />
            </Box>
            {body}
          </Box>
        </Button>
      ) : (
        body
      )
      const isMenuOpen = menu === c.id
      return (
        <Box key={c.id} flexDirection="column" borderStyle="round" paddingX={1} marginBottom={1}>
          <Box flexDirection="row" gap={1}>
            <Box flexGrow={1}>{face}</Box>
            <Box flexShrink={0}>
              <Button key={`menu-${c.id}`} plain label={isMenuOpen ? '✕' : '⋯'} onPress={() => update($, menuAgent, m => (m === c.id ? null : c.id))} />
            </Box>
          </Box>
          {isMenuOpen ? (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
                {live.has(c.id) ? <Button key={`m-open-${c.id}`} plain label="Open" onPress={() => openMain(c.id)} /> : null}
                <Button key={`m-here-${c.id}`} plain label="Show here" onPress={() => update($, openAgent, () => c.id)} />
                {isWorking ? (
                  <Button
                    key={`m-stop-${c.id}`}
                    plain
                    label="Stop"
                    onPress={async () => {
                      const r = (await $.tool.call({ tool: 'TaskStop', task_id: c.id } as never)) as { isError?: boolean; deny?: string }
                      $.ui.toast(r.deny || r.isError ? `stpx: could not stop ${c.title}` : `stpx: stopping ${c.title}`)
                    }}
                  />
                ) : null}
                {c.prompt ? <Button key={`m-prompt-${c.id}`} plain label="Copy prompt" onPress={p => $.ui.copy({ text: c.prompt!, surface: p.surface })} /> : null}
                <Button key={`m-id-${c.id}`} plain label="Copy id" onPress={p => $.ui.copy({ text: c.id, surface: p.surface })} />
                <Button key={`m-rm-${c.id}`} plain label="Remove card" onPress={() => update($, agents, list => list.filter(x => x.id !== c.id))} />
              </Box>
              {messageBox(c.id)}
            </Box>
          ) : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {tabs}
        <Text color="green">{`${cards.length} subagent${cards.length === 1 ? '' : 's'} in this chat`}</Text>
        <Box flexDirection="row" gap={1}>
          {stat('Total chat cost', usage?.cost ? `$${usage.cost.usd.toFixed(2)}` : 'unknown')}
          {stat('Subagent tokens', formatTokens(totalTokens))}
          {stat('Time', formatDuration(last - first))}
        </Box>
        {running.length > 0 ? <Text bold color={BAR_COLORS.MID}>{`Running · ${running.length}`}</Text> : null}
        {running.map(card)}
        {finished.length > 0 ? <Text bold color={BAR_COLORS.DEEP}>{`Finished · ${finished.length}`}</Text> : null}
        {finished.map(card)}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const drawn = await next(e)
    if (e.props.hasSurvey) return drawn

    const b = await read($, brief)
    const list = await read($, tasks)
    const t = await read($, tests)
    const s = await read($, signals)
    const autopilot = await read($, isAutopilot)
    const ownership = await read($, isOwnership)
    const detailed = await read($, isDetailed)
    const mode = await read($, router)
    const chosen = await read($, pick)
    const els = $.ui.resolve(e)
    const { Box, Button, Text } = els
    const cols = e.props.bodyColumns > 0 ? Math.floor(e.props.bodyColumns) : 100

    const checks = b?.done ?? []
    const checked = checks.filter(c => c.isDone).length
    const done = list.filter(x => x.status === 'completed').length
    const now = list.find(x => x.status === 'in_progress')
    const upNext = list.find(x => x.status === 'pending')
    // The bar follows the task list while there is one, and the brief's done checks otherwise.
    const isTasks = list.length > 0
    const total = isTasks ? list.length : checks.length
    const count = isTasks ? done : checked
    const title = b?.goal || 'stpx'
    const line = now ? `Now: ${now.text}` : isTasks && done === total ? 'All steps done' : upNext ? `Next: ${upNext.text}` : ''

    const hideBar = <Button key="hide-bar" label="✕" plain dimColor onPress={() => update($, isBarHidden, () => true)} />
    const showBar = total > 0 && !(await read($, isBarHidden))
    let bar: unknown = null
    if (showBar && e.surface !== 'terminal' && 'Svg' in els) {
      const { Svg } = els
      const px = Math.max(180, Math.min(1600, cols * 8 - 40))
      const label = isTasks ? 'Tasks' : 'Done'
      bar = (
        <Box key="bar" flexDirection="row" alignItems="center" gap={1}>
          <Svg source={barSvg({ title, label, done: count, total, isLive: Boolean(now) }, px)} alt={`${title}: ${label} ${count}/${total}`} width={px} height={BAR_H} />
          {hideBar}
        </Box>
      )
    } else if (showBar) {
      const titleW = Math.max(6, Math.min(28, title.length, Math.floor(cols / 3)))
      const tail = `${count}/${total} ${Math.round((count / total) * 100)}%`
      const c = barCells(count, total, Boolean(now), Math.max(6, cols - titleW - tail.length - 6))
      bar = (
        <Box key="bar" flexDirection="row" gap={1}>
          <Text color={BAR_COLORS.DEEP}>●</Text>
          <Text bold wrap="truncate-end">{clip(title, titleW)}</Text>
          <Text>
            <Text color={BAR_COLORS.MID}>{'█'.repeat(c.fill)}</Text>
            <Text color={BAR_COLORS.LIGHT}>{'▓'.repeat(c.live)}</Text>
            <Text dimColor>{'░'.repeat(c.empty)}</Text>
          </Text>
          <Text bold color={BAR_COLORS.MID}>{tail}</Text>
          {hideBar}
        </Box>
      )
    }

    const testMark = { none: ['tests ◌', 'gray'], pass: ['tests ✓', 'green'], fail: ['tests ✗', 'red'], stale: ['tests ~', 'yellow'] }[t] as [string, string]
    const flags = signalCount(s)
    const made = await read($, created)
    const replier = await read($, answeredBy)
    const rate = await read($, speed)
    const tier = b?.bar === 'production' || b?.bar === 'prod' ? 'PROD' : b?.bar === 'mvp' ? 'MVP' : ''
    const routeLabel =
      mode === 'off' ? 'router off' : mode === 'auto' && isHeldByPerson ? 'router auto: held by /model' : `router ${mode}${chosen ? `: ${chosen.name}` : ''}`
    const chip = (key: string, text: string, color?: string) => (
      <Box key={key} flexShrink={0}>
        <Text color={color}>{text}</Text>
      </Box>
    )

    const status = (
      <Box key="status" flexDirection="row" flexWrap="wrap" columnGap={2}>
        {chip('name', 'stpx', BAR_COLORS.MID)}
        {tier ? chip('tier', tier, tier === 'PROD' ? 'red' : 'yellow') : null}
        {b ? null : chip('hint', '/stpx:start sets a goal', 'gray')}
        {isTasks && checks.length > 0 ? chip('checks', `done ${checked}/${checks.length}`, checked === checks.length ? 'green' : undefined) : null}
        {chip('tests', testMark[0], testMark[1])}
        {flags > 0 ? chip('flags', `⚠ ${flags} leftovers`, 'yellow') : null}
        {replier ? chip('answered', `answered by ${prettyModel(replier)}`, 'gray') : null}
        {rate > 0 ? chip('speed', `${rate} tok/s`, 'gray') : null}
        {made.length > 0 ? chip('created', `+${made.length} new file${made.length === 1 ? '' : 's'}`, made.some(isScratch) ? 'yellow' : undefined) : null}
        <Button key="autopilot" plain label={autopilot ? 'autopilot on' : 'autopilot off'} onPress={() => update($, isAutopilot, v => !v)} />
        <Button key="ownership" plain label={ownership ? 'ownership on' : 'ownership off'} onPress={() => update($, isOwnership, v => !v)} />
        <Button
          key="router"
          plain
          label={routeLabel}
          onPress={async () => {
            const nextMode = NEXT_MODE[mode]
            isHeldByPerson = false
            routedFrom = ''
            await update($, router, () => nextMode)
            await $.store.set('router', nextMode)
            if (nextMode === 'off') await $.store.set('switch', 'ask')
          }}
        />
        <Button key="live" plain label="live code" onPress={() => openPane($, 'live')} />
        <Button key="context" plain label="context" onPress={() => openPane($, 'context')} />
        <Button key="agents" plain label="agents" onPress={() => openPane($, 'agents')} />
        <Button key="details" plain label={detailed ? 'less' : 'more'} onPress={() => update($, isDetailed, v => !v)} />
      </Box>
    )

    const details = detailed ? (
      <Box key="details" flexDirection="column">
        {checks.map((c, i) => (
          <Text key={`c${i}`} color={c.isDone ? 'green' : undefined}>
            {`${c.isDone ? '✓' : '○'} ${clip(c.text, 90)}`}
          </Text>
        ))}
        {made.slice(0, 8).map((f, i) => (
          <Text key={`f${i}`} color={isScratch(f) ? 'yellow' : undefined} dimColor={!isScratch(f)}>{`${isScratch(f) ? '⚠' : '+'} ${f}`}</Text>
        ))}
        {flags > 0 ? <Text color="yellow">{`leftovers: ${s.todo} TODO or placeholder, ${s.debug} debug output, ${s.emptyCatch} empty catch`}</Text> : null}
      </Box>
    ) : null

    return (
      <Box flexDirection="column">
        {drawn}
        <Box key="stpx" flexDirection="column">
          {bar as never}
          {line ? <Text key="line" dimColor wrap="truncate-end">{clip(line, cols)}</Text> : null}
          {status}
          {details}
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))
}

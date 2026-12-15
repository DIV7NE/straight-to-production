import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { RouterMode, Signals, Task, TaskStatus, TestState } from '../types'
import { MODE_SETS, TIERS, isOnTier, isSource, isTestCommand, modeSetFor, parseBrief, riskOf, signalsIn, tierFor } from './rules'
import type { ModeSet } from './rules'

const brief = atom({ plugin: 'stpx', key: 'brief' } as const, null)
const tasks = atom({ plugin: 'stpx', key: 'tasks' } as const, [])
const tests = atom({ plugin: 'stpx', key: 'tests' } as const, 'none')
const signals = atom({ plugin: 'stpx', key: 'signals' } as const, { todo: 0, debug: 0, emptyCatch: 0 })
const isAutopilot = atom({ plugin: 'stpx', key: 'isAutopilot' } as const, false)
const isOwnership = atom({ plugin: 'stpx', key: 'isOwnership' } as const, false)
const isDetailed = atom({ plugin: 'stpx', key: 'isDetailed' } as const, false)
const router = atom({ plugin: 'stpx', key: 'router' } as const, 'off')
const pick = atom({ plugin: 'stpx', key: 'pick' } as const, null)
const NEXT_MODE: Record<RouterMode, RouterMode> = { off: 'suggest', suggest: 'auto', auto: 'off' }

const BRIEF_PATH = /(^|[\\/])\.stpx[\\/]brief\.md$/
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = ['Bash', 'PowerShell'] as const
const MAX_CONTINUES = 3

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
    await update($, tasks, () => next)
    return
  }
  if (tool === 'TaskCreate' && typeof args.subject === 'string') {
    const id = (result as { task?: { id?: unknown } } | undefined)?.task?.id
    const task: Task = { text: args.subject, status: 'pending', ...(typeof id === 'string' ? { id } : {}) }
    await update($, tasks, list => [...list, task])
    return
  }
  if (tool === 'TaskUpdate' && typeof args.taskId === 'string') {
    const id = args.taskId
    await update($, tasks, list =>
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

/** The plans this app's own planners keep: helper-desk's `plan` steps and the desktop task list's items. */
async function mirrorPlan($: EngineInterface, args: Record<string, unknown>) {
  const rows = (Array.isArray(args.steps) ? args.steps : Array.isArray(args.items) ? args.items : null) as Record<string, unknown>[] | null
  if (!rows) return
  const next: Task[] = rows
    .map(x => ({ text: String(x.text ?? x.content ?? ''), status: isStatus(x.status) ? x.status : ('pending' as const) }))
    .filter(t => t.text)
  await update($, tasks, () => next)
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

const PLANNERS =/^mcp__(helper-desk__plan|ccd_turn__update_plan)$/
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk', 'channel'])

const signalCount = (s: Signals) => s.todo + s.debug + s.emptyCatch

export const register: Register = (on, options) => {
  const hasMythos = (options as { mythos?: unknown } | undefined)?.mythos === true

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    core = String(await $.fs.read(`${$.plugin.root}/core.md`)).trim()
    await loadBrief($)
    const saved = await $.store.get('router')
    if (saved === 'suggest' || saved === 'auto') await update($, router, () => saved)
    return r
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, tasks, () => [])
      await update($, tests, () => 'none')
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
    if (isFromPerson) continues = 0
    const mode = await read($, router)
    const previous = await read($, pick)
    // A short follow-up ("ok, do it") belongs to the task already routed, so it keeps that pick.
    const isFollowUp = previous !== null && e.text.trim().length < 80
    if (mode !== 'off' && isFromPerson && !e.isMeta && e.text.trim() && !isFollowUp) {
      // Two small-model calls per new task, sent together; a failed call keeps what was there.
      const goal = (await read($, brief))?.goal
      const task = `Task: ${clip(e.text, 2000)}${goal ? `\nProject goal: ${goal}` : ''}`
      const [tierLabel, modeLabel] = await Promise.all([
        $.model.classify(task, TIERS.map(t => t.label), { model: 'haiku' }).catch(() => undefined),
        $.model.classify(task, MODE_SETS.map(m => m.label), { model: 'haiku' }).catch(() => undefined),
      ])
      await applyModes($, mode, modeSetFor(modeLabel))
      const found = tierFor(tierLabel)
      const tier = found?.name === 'mythos · max' && !hasMythos ? { ...found, name: 'fable · max', model: 'fable' } : found
      if (tier) {
        const chosen = { name: tier.name, model: tier.model, ...(tier.effort ? { effort: tier.effort } : {}) }
        await update($, pick, () => chosen)
        if (mode === 'auto') {
          if (previous?.name !== tier.name) $.ui.toast(`stpx: running this on ${tier.name}`)
        } else if (currentModel && !isOnTier(currentModel, tier)) {
          $.ui.toast(`stpx: you are on ${currentModel}; ${tier.name} fits this task better (/model to switch)`)
        }
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Auto routing rewrites the main loop's requests only; helper agents keep the model they were given.
  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) currentModel = e.model
    const chosen = e.agentId ? null : (await read($, router)) === 'auto' ? await read($, pick) : null
    if (!chosen) return yield* next(e)
    return yield* next({ ...e, model: chosen.model, ...(chosen.effort ? { effort: chosen.effort } : {}) })
  })

  for (const tool of SHELL_TOOLS) {
    on('tool.check', { tool }, async ($, e, next) => {
      const command = (e.input as { command?: unknown }).command
      const why = typeof command === 'string' ? riskOf(command) : undefined
      return why ? { decision: 'ask' as const, reason: `stpx: ${why}. Run it?` } : next(e)
    }).catch(($, e, next) => next(e))
  }

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (r.deny !== undefined || e.agentId) return r
    const args = e as unknown as Record<string, unknown>
    const path = typeof args.file_path === 'string' ? args.file_path : typeof args.notebook_path === 'string' ? args.notebook_path : ''

    if (EDIT_TOOLS.has(e.tool) && path) {
      if (BRIEF_PATH.test(path)) {
        await loadBrief($)
        $.ui.invalidate('prompt.context')
      } else {
        await addSignals($, args)
        if (isSource(path)) await update($, tests, t => (t === 'pass' ? 'stale' : t))
      }
    } else if ((e.tool === 'Bash' || e.tool === 'PowerShell') && typeof args.command === 'string' && isTestCommand(args.command)) {
      const state: TestState = r.isError ? 'fail' : 'pass'
      await update($, tests, () => state)
    } else if (e.tool === 'TodoWrite' || e.tool === 'TaskCreate' || e.tool === 'TaskUpdate') {
      if (!r.isError) await mirrorTask($, e.tool, args, r.result)
    } else if (PLANNERS.test(e.tool) && !r.isError) {
      await mirrorPlan($, args)
    }
    return r
  }).catch(($, e, next) => next(e))

  // Autopilot: a stop with done checks still open sends the agent back, a bounded number of times.
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    if (r.block || !(await read($, isAutopilot))) return r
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
    const { Box, Button, Progress, Text } = $.ui.resolve(e)
    const routeLabel = mode === 'off' ? 'router off' : `router ${mode}${chosen ? `: ${chosen.name}` : ''}`

    const done = list.filter(x => x.status === 'completed').length
    const now = list.find(x => x.status === 'in_progress')
    const checks = b?.done ?? []
    const checked = checks.filter(c => c.isDone).length
    const testMark = { none: ['◌', 'gray'], pass: ['✓', 'green'], fail: ['✗', 'red'], stale: ['~', 'yellow'] }[t] as [string, string]
    const flags = signalCount(s)
    const bar = b?.bar === 'production' || b?.bar === 'prod' ? 'PROD' : b?.bar === 'mvp' ? 'MVP' : ''

    const row = (
      <Box flexDirection="row" columnGap={2}>
        <Text bold color="magenta">stpx</Text>
        {bar ? <Text bold color={bar === 'PROD' ? 'red' : 'yellow'}>{bar}</Text> : null}
        {b?.goal ? <Text wrap="truncate-end">{clip(b.goal, 60)}</Text> : <Text dimColor>/stpx:start sets a goal</Text>}
        {list.length > 0 ? <Progress label="Tasks" value={done} max={list.length} valueText={`${done}/${list.length}`} color="magenta" /> : null}
        {checks.length > 0 ? <Text color={checked === checks.length ? 'green' : undefined}>done {checked}/{checks.length}</Text> : null}
        <Text color={testMark[1]}>tests {testMark[0]}</Text>
        {flags > 0 ? <Text color="yellow">⚠ {flags}</Text> : null}
        <Button key="autopilot" plain label={autopilot ? 'autopilot on' : 'autopilot off'} onPress={() => update($, isAutopilot, v => !v)} />
        <Button key="ownership" plain label={ownership ? 'ownership on' : 'ownership off'} onPress={() => update($, isOwnership, v => !v)} />
        <Button
          key="router"
          plain
          label={routeLabel}
          onPress={async () => {
            const nextMode = NEXT_MODE[mode]
            await update($, router, () => nextMode)
            await $.store.set('router', nextMode)
          }}
        />
        <Button key="details" plain label={detailed ? 'less' : 'more'} onPress={() => update($, isDetailed, v => !v)} />
      </Box>
    )

    const details = detailed ? (
      <Box flexDirection="column">
        {now ? <Text dimColor>Now: {clip(now.text, 80)}</Text> : null}
        {checks.map(c => (
          <Text color={c.isDone ? 'green' : undefined}>{c.isDone ? '✓' : '○'} {clip(c.text, 90)}</Text>
        ))}
        {flags > 0 ? (
          <Text color="yellow">
            signals: {s.todo} TODO/placeholder, {s.debug} debug output, {s.emptyCatch} empty catch
          </Text>
        ) : null}
      </Box>
    ) : null

    return (
      <Box flexDirection="column">
        {drawn}
        {row}
        {details}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}

import { expect, mock, test } from 'claude-code/testing'

type On = Parameters<NonNullable<Parameters<typeof test>[2]>>[1]

const BAND = {
  plugin: 'stpx',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const BRIEF = ['# Shop', 'Goal: Ship invoice export', 'Bar: MVP', 'Done when:', '- [ ] totals match the ledger'].join('\n')

/** A file the mod asks for, matched by its ending since the engine spells paths natively. */
const find = (files: Record<string, string>, path: string) =>
  Object.keys(files).find(k => path.replace(/\\/g, '/').endsWith(k))

/** Stands in for the engine: a project at /proj whose `npm test` fails while `failing` is set. */
function rig(on: On, files: Record<string, string>) {
  const state = { failing: true }
  on('session.start', async ($, e) => ({ cwd: e.cwd }) as never)
  on('session.cwd', async () => ({ value: '/proj' }) as never)
  on('fs.exists', async ($, e) => ({ value: find(files, (e as { path: string }).path) !== undefined }) as never)
  on('fs.read', async ($, e) => {
    const path = (e as { path: string }).path
    return { value: /core\.md$/.test(path) ? 'core text' : (files[find(files, path) ?? ''] ?? '') } as never
  })
  on('ui.invalidate', async () => ({ value: undefined }) as never)
  on('tool.call', async ($, e) => {
    const command = (e as { command?: string }).command ?? ''
    return { result: 'ok', isError: command.includes('test') && state.failing } as never
  })
  on('tool.check', async () => ({ decision: 'allow' }) as never)
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)
    return (<Box />) as never
  })
  return state
}

async function bandText($: Parameters<NonNullable<Parameters<typeof test>[2]>>[0], surface: 'terminal' | 'desktop') {
  const ui = await $.ui.mount({ ...BAND, surface })
  const box = (await ui.find({ type: 'Box' }))?.text ?? ''
  const svg = (await ui.find({ type: 'Svg' })) as { props?: { alt?: string } } | undefined
  const texts = `${box} ${svg?.props?.alt ?? ''}`
  await ui.unmount()
  return texts
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the band follows the brief and the test results (${surface})`, async ($, on) => {
    const files: Record<string, string> = { '.stpx/brief.md': BRIEF }
    const project = rig(on, files)
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })

    expect(await bandText($, surface)).toContain('Ship invoice export')
    expect(await bandText($, surface)).toContain('MVP')

    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(await bandText($, surface)).toContain('tests ✗')

    project.failing = false
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(await bandText($, surface)).toContain('tests ✓')

    await $.tool.call({ tool: 'Edit', file_path: '/proj/src/app.ts', old_string: 'a', new_string: 'b // TODO later' })
    const after = await bandText($, surface)
    expect(after).toContain('tests ~')
    expect(after).toContain('⚠ 1')
  })
}

const LONG_PROMPT = 'Reverse the packer on this binary, find the license check and explain how it validates keys'

function routerRig(on: On, toasts: string[]) {
  rig(on, {})
  on('store.get', async () => ({ value: 'auto' }) as never)
  on('model.classify', async ($, e) => ({ value: (e as { labels: readonly string[] }).labels[4] }) as never)
  on('ui.toast', async ($, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
}

test('frontier work goes to Mythos only when the setting allows it', { options: { mythos: true } }, async ($, on) => {
  const toasts: string[] = []
  routerRig(on, toasts)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: LONG_PROMPT, origin: { kind: 'composer' }, wait: false })
  expect(toasts).toEqual(['stpx: running this on mythos · max'])
  expect(await bandText($, 'terminal')).toContain('router auto: mythos · max')
})

test('without Mythos access frontier work falls back to Fable, and a short follow-up keeps the pick', async ($, on) => {
  const toasts: string[] = []
  routerRig(on, toasts)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: LONG_PROMPT, origin: { kind: 'composer' }, wait: false })
  await $.prompt.submit({ text: 'ok, do it', origin: { kind: 'composer' }, wait: false })
  expect(toasts).toEqual(['stpx: running this on fable · max'])
})

test('autopilot sends the agent back at most three times while checks are open', async ($, on) => {
  rig(on, { '.stpx/brief.md': BRIEF })
  on('classic.Stop', async () => ({}) as never)
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })

  const off = await $.classic.Stop({ stop_hook_active: false })
  expect(off.block).toBeUndefined()

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'autopilot' })
  await ui.unmount()

  const blocks: (string | undefined)[] = []
  for (let i = 0; i < 4; i++) blocks.push((await $.classic.Stop({ stop_hook_active: i > 0 })).block)
  expect(blocks.filter(Boolean).length).toBe(3)
  expect(blocks[0]).toContain('totals match the ledger')

  // A re-prompt the engine raises itself does not refill the budget; the person's next message does.
  await $.prompt.submit({ text: 'continue', origin: { kind: 'task-notification' }, wait: false })
  expect((await $.classic.Stop({ stop_hook_active: true })).block).toBeUndefined()
  await $.prompt.submit({ text: 'keep going', origin: { kind: 'composer' }, wait: false })
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toBeDefined()
})

test('removing a TODO lowers the leftover count', async ($, on) => {
  rig(on, {})
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/a.ts', old_string: 'x', new_string: 'x // TODO one\n// TODO two' })
  expect(await bandText($, 'terminal')).toContain('⚠ 2')
  await $.tool.call({ tool: 'Edit', file_path: '/proj/a.ts', old_string: '// TODO two', new_string: '' })
  expect(await bandText($, 'terminal')).toContain('⚠ 1')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a planner's list in the model's response draws the progress bar (${surface})`, async ($, on) => {
    rig(on, {})
    // The list is read from the response, wherever the tool call itself is answered.
    on('turn.step', async function* () {
      return {
        turnId: 't1',
        index: 0,
        answer: '',
        stopReason: 'tool_use',
        usage: null,
        toolUses: [
          {
            name: 'mcp__helper-desk__plan',
            input: { steps: [{ text: 'Write parser', status: 'completed' }, { text: 'Add export', status: 'in_progress' }] },
          },
        ],
      } as never
    })
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })
    const step = $.turn.step({ turnId: 't1', index: 0, model: 'sonnet', messageCount: 1 })
    for await (const _ of step) void _
    const band = await bandText($, surface)
    expect(band).toContain('1/2')
    expect(band).toContain('Now: Add export')
  })
}

test('a destructive command asks the person first, in Bash and PowerShell', async ($, on) => {
  rig(on, {})
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'git push --force origin main' } })).decision).toBe('ask')
  expect((await $.tool.check({ tool: 'PowerShell', input: { command: 'Remove-Item -Recurse -Force C:\\Users\\me' } })).decision).toBe('ask')
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'git status' } })).decision).toBe('allow')
})

function deciderRig(on: On, toasts: string[], mode: 'suggest' | 'auto') {
  rig(on, {})
  on('store.get', async () => ({ value: mode }) as never)
  // The second label of each list: routine work, unattended.
  on('model.classify', async ($, e) => {
    const labels = (e as { labels: readonly string[] }).labels
    return { value: labels[1] } as never
  })
  on('ui.toast', async ($, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
}

const AWAY = "I'm heading out for the afternoon, finish the whole CSV exporter and its tests while I'm gone"

test('in auto mode the decider turns autopilot on for unattended work', async ($, on) => {
  const toasts: string[] = []
  deciderRig(on, toasts, 'auto')
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: AWAY, origin: { kind: 'composer' }, wait: false })
  expect(toasts).toContain('stpx: autopilot on for this task')
  expect(await bandText($, 'terminal')).toContain('autopilot on')
})

test('in suggest mode the decider only suggests', async ($, on) => {
  const toasts: string[] = []
  deciderRig(on, toasts, 'suggest')
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: AWAY, origin: { kind: 'composer' }, wait: false })
  expect(toasts).toContain('stpx suggests autopilot on for this task (buttons above the prompt)')
  expect(await bandText($, 'terminal')).toContain('autopilot off')
})

test('the ✕ hides the bar until the task list changes', async ($, on) => {
  rig(on, {})
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write parser' } as never)
  expect(await bandText($, 'terminal')).toContain('0/1')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'hide-bar' })
  await ui.unmount()
  expect(await bandText($, 'terminal')).not.toContain('0/1')
  await $.tool.call({ tool: 'TaskCreate', subject: 'Add export' } as never)
  expect(await bandText($, 'terminal')).toContain('0/2')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the agents panel opens with the first subagent and shows a card per agent (${surface})`, async ($, on) => {
    rig(on, {})
    const opened: string[] = []
    let n = 0
    mock.clock(on, { now: 1_000_000 })
    on('agent.spawn', async () => ({ model: 'claude-sonnet-5-5', agentId: `a${++n}` }) as never)
    on('agent.list', async () => ({ value: [{ id: 'a1', tokenCount: 7_600_000, effort: 'medium', model: 'claude-sonnet-5-5' }] }) as never)
    on('agent.report', async ($, e) => ({ text: (e as { text: string }).text }) as never)
    on('session.usage', async () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 45.51 } } }) as never)
    on('ui.open', async ($, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } } as never
    })
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })

    await $.agent.spawn({ tool_use_id: 's1', prompt: 'x', description: 'Research frontier models', subagentType: 'general-purpose' } as never)
    await $.agent.spawn({ tool_use_id: 's2', prompt: 'x', description: 'Research testing', subagentType: 'general-purpose' } as never)
    expect(opened).toEqual(['stpx-agents'])

    await $.tool.call({ tool: 'Read', file_path: '/proj/notes.md', agentId: 'a1' } as never)
    await $.tool.call({ tool: 'WebFetch', url: 'https://docs.example.com/x', agentId: 'a1' } as never)
    await $.agent.report({ agentId: 'a1', subagentType: 'general-purpose', status: 'completed', text: 'done' } as never)

    const ui = await $.ui.mount({
      plugin: 'stpx',
      surface,
      component: 'Pane',
      requestId: 'stpx-agents',
      props: { title: 'stpx agents', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: {}, view: {} },
    } as never)
    const text = (await ui.find({ type: 'Box' }))?.text ?? ''
    await ui.unmount()
    expect(text).toContain('2 subagents in this chat')
    expect(text).toContain('$45.51')
    expect(text).toContain('7.6M')
    expect(text).toContain('Running · 1')
    expect(text).toContain('Finished · 1')
    expect(text).toContain('Done · 2 steps')
    expect(text).toContain('Opening docs.example.com')
    expect(text).toContain('general-purpose · Sonnet 5.5 · medium')
  })
}

test('a card sums every request of its agent and shows it finished once the engine says so', async ($, on) => {
  rig(on, {})
  mock.clock(on, { now: 1_000_000 })
  on('agent.spawn', async () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }) as never)
  const usage = (n: number) => ({ input_tokens: n, output_tokens: n, cache_read_input_tokens: n, cache_creation_input_tokens: n })
  on('agent.list', async () => ({ value: [{ id: 'a1', tokenCount: 49_000, taskStatus: 'completed', usage: [usage(10_000), usage(26_250)] }] }) as never)
  on('session.usage', async () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0.28 } } }) as never)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.agent.spawn({ tool_use_id: 's1', prompt: 'x', description: 'List skills', subagentType: 'Explore' } as never)
  await $.tool.call({ tool: 'SubagentHandback', agentId: 'a1' } as never)

  const ui = await $.ui.mount({
    plugin: 'stpx',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'stpx-agents',
    props: { title: 'stpx agents', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: {}, view: {} },
  } as never)
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()
  expect(text).toContain('145k tokens')
  expect(text).toContain('Finished · 1')
  expect(text).toContain('Done · 0 steps')
  expect(text).not.toContain('SubagentHandback')
})

test('auto mode asks before a switch that rebuilds a large cache, and switches on yes', async ($, on) => {
  const toasts: string[] = []
  const questions: string[] = []
  let answer = 'Stay on this model'
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e) => {
    const q = (e as unknown as { questions: { question: string }[] }).questions[0]?.question ?? ''
    questions.push(q)
    return { result: { answers: { [q]: answer } } } as never
  })
  rig(on, {})
  on('store.get', async () => ({ value: 'auto' }) as never)
  on('ui.toast', async ($, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
  let tokens = 1_000
  on('session.usage', async () => ({ value: { startedAt: 0, context: { window: 200000, tokens }, rateLimits: [] } }) as never)
  let label = 1
  on('model.classify', async ($, e) => ({ value: (e as { labels: readonly string[] }).labels[label] }) as never)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: LONG_PROMPT, origin: { kind: 'composer' }, wait: false })
  expect(await bandText($, 'terminal')).toContain('router auto: sonnet · medium')
  expect(questions).toHaveLength(0)

  tokens = 120_000
  label = 3
  await $.prompt.submit({ text: `${LONG_PROMPT} and redesign the whole module`, origin: { kind: 'composer' }, wait: false })
  expect(questions.at(-1)).toContain('fable · high fits this task better')
  expect(questions.at(-1)).toContain('120k')
  expect(await bandText($, 'terminal')).toContain('router auto: sonnet · medium')

  answer = 'Switch now'
  await $.prompt.submit({ text: `${LONG_PROMPT} and redesign the other module`, origin: { kind: 'composer' }, wait: false })
  expect(questions).toHaveLength(2)
  expect(await bandText($, 'terminal')).toContain('router auto: fable · high')
})

test('a /model switch wins over the auto pick', async ($, on) => {
  const seen: string[] = []
  rig(on, {})
  on('store.get', async () => ({ value: 'auto' }) as never)
  on('model.classify', async ($, e) => ({ value: (e as { labels: readonly string[] }).labels[1] }) as never)
  on('ui.toast', async () => ({ value: undefined }) as never)
  on('session.usage', async () => ({ value: { startedAt: 0, context: { window: 200000, tokens: 1000 }, rateLimits: [] } }) as never)
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
  on('turn.step', async function* ($, e) {
    seen.push((e as { model: string }).model)
    return { turnId: 't', index: 0, answer: '', stopReason: 'end_turn', usage: null, toolUses: [] } as never
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const step = async (model: string) => {
    const s = $.turn.step({ turnId: 't', index: 0, model, messageCount: 1 })
    for await (const _ of s) void _
  }
  await step('claude-fable-5-2')
  await $.prompt.submit({ text: LONG_PROMPT, origin: { kind: 'composer' }, wait: false })
  await step('claude-fable-5-2')
  // The person types /model opus: the session's own model changes, and that choice holds.
  await step('claude-opus-5-5')
  await step('claude-opus-5-5')
  expect(seen).toEqual(['claude-fable-5-2', 'sonnet', 'claude-opus-5-5', 'claude-opus-5-5'])
  expect(await bandText($, 'terminal')).toContain('router auto: held by /model')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`scratch files the agent creates are named at the stop, once per prompt (${surface})`, async ($, on) => {
    // Keyed by path ending: on Windows the engine resolves /proj to a drive path before asking.
    const disk = new Set<string>(['src/app.ts'])
    const onDisk = (p: string) => [...disk].some(d => p.replace(/\\/g, '/').endsWith(`/${d}`))
    on('session.start', async ($, e) => ({ cwd: e.cwd }) as never)
    on('session.cwd', async () => ({ value: '/proj' }) as never)
    on('fs.exists', async ($, e) => ({ value: onDisk((e as { path: string }).path) }) as never)
    on('fs.read', async () => ({ value: 'core text' }) as never)
    on('tool.call', async ($, e) => {
      const p = (e as { file_path?: string }).file_path
      if (p) disk.add(p.replace(/^\/proj\//, ''))
      return { result: 'ok' } as never
    })
    on('classic.Stop', async () => ({}) as never)
    on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
    on('ui.render', async ($, e) => {
      const { Box } = $.ui.resolve(e)
      return (<Box />) as never
    })
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })

    await $.tool.call({ tool: 'Write', file_path: '/proj/src/app.ts', content: 'x' } as never)
    await $.tool.call({ tool: 'Write', file_path: '/proj/src/parser.ts', content: 'x' } as never)
    await $.tool.call({ tool: 'Write', file_path: '/proj/tmp_check.py', content: 'x' } as never)
    expect(await bandText($, surface)).toContain('+2 new files')

    const first = await $.classic.Stop({ stop_hook_active: false })
    expect(first.block).toContain('- tmp_check.py')
    expect(first.block).not.toContain('parser.ts')
    expect((await $.classic.Stop({ stop_hook_active: true })).block).toBeUndefined()

    await $.prompt.submit({ text: 'continue', origin: { kind: 'composer' }, wait: false })
    expect((await $.classic.Stop({ stop_hook_active: false })).block).toContain('tmp_check.py')

    disk.delete('tmp_check.py')
    await $.prompt.submit({ text: 'again', origin: { kind: 'composer' }, wait: false })
    expect((await $.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  })
}

test('the classifier is given short labels it can answer exactly, with the definitions in the text', async ($, on) => {
  const toasts: string[] = []
  rig(on, {})
  on('store.get', async () => ({ value: 'auto' }) as never)
  on('ui.toast', async ($, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('session.usage', async () => ({ value: { startedAt: 0, context: { window: 200000, tokens: 1000 }, rateLimits: [] } }) as never)
  on('prompt.submit', async ($, e) => ({ text: (e as { text: string }).text }) as never)
  // A real model answers with the category's name, so the mock accepts nothing longer.
  on('model.classify', async ($, e) => {
    const { labels, text } = e as { labels: readonly string[]; text: string }
    const wants = labels.includes('unattended') ? 'unattended' : 'complex'
    expect(text).toContain(`${wants}:`)
    return { value: labels.find(l => l === wants) } as never
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: LONG_PROMPT, origin: { kind: 'composer' }, wait: false })
  expect(await bandText($, 'terminal')).toContain('router auto: opus · high')
  expect(await bandText($, 'terminal')).toContain('autopilot on')
})

const PANE_TARGET = {
  plugin: 'stpx',
  component: 'Pane',
  requestId: 'stpx-agents',
  props: { title: 'stpx agents', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: {}, view: {} },
} as const

test('the agents panel opens a subagent, shows its chat, messages it and stops it (desktop)', async ($, on) => {
  const viewed: unknown[] = []
  const sent: unknown[] = []
  const stopped: unknown[] = []
  const transcript = [
    JSON.stringify({ type: 'user', message: { content: 'Count the TypeScript files' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', name: 'Glob', input: { pattern: '**/*.ts' } }] } }),
  ].join('\n')
  mock.clock(on, { now: 1_000_000 })
  on('session.start', async ($, e) => ({ cwd: e.cwd }) as never)
  on('session.cwd', async () => ({ value: '/proj' }) as never)
  on('session.info', async () => ({ value: { transcriptPath: '/home/.claude/projects/p/sess.jsonl' } }) as never)
  on('fs.exists', async ($, e) => ({ value: /agent-a1\.jsonl$/.test((e as { path: string }).path) }) as never)
  on('fs.stat', async () => ({ value: { kind: 'file', size: transcript.length, mtimeMs: 0, isLink: false, version: 1 } }) as never)
  on('fs.read', async ($, e) => ({ value: /agent-a1/.test((e as { path: string }).path) ? transcript : 'core text' }) as never)
  on('agent.spawn', async () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }) as never)
  on('agent.list', async () => ({ value: [{ id: 'a1', taskStatus: 'running', tokenCount: 1000 }] }) as never)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  on('ui.view', async ($, e) => {
    viewed.push(e)
    return { value: {} } as never
  })
  on('session.send', async ($, e) => {
    sent.push(e)
    return { isDelivered: true } as never
  })
  on('tool.call', async ($, e) => {
    stopped.push(e)
    return { result: 'ok' } as never
  })
  on('ui.toast', async () => ({ value: undefined }) as never)
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)
    return (<Box />) as never
  })
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await $.agent.spawn({ tool_use_id: 's1', prompt: 'Count the TypeScript files', description: 'Count TS files', subagentType: 'Explore' } as never)

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'desktop' } as never)
  await ui.press({ key: 'open-a1' })
  expect(viewed).toEqual([expect.objectContaining({ agentId: 'a1' })])

  await ui.press({ key: 'menu-a1' })
  await ui.press({ key: 'm-stop-a1' })
  expect(stopped).toEqual([expect.objectContaining({ tool: 'TaskStop', task_id: 'a1' })])

  await ui.input({ key: 'msg-a1', text: 'also count tests/' })
  // The engine spells { agentId } the SendMessage tool's way before delivering it.
  expect(sent).toEqual([expect.objectContaining({ to: 'a1', text: 'also count tests/' })])

  await ui.press({ key: 'm-here-a1' })
  const chat = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(chat).toContain('← All agents')
  expect(chat).toContain('Task: Count the TypeScript files')
  expect(chat).toContain('On it.')
  expect(chat).toContain('→ Searching **/*.ts')
  await ui.press({ key: 'back' })
  expect((await ui.find({ type: 'Box' }))?.text ?? '').toContain('Running · 1')
  await ui.unmount()
})

test('a card the engine dropped without a report is drawn ended after a minute', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  rig(on, {})
  on('agent.spawn', async () => ({ model: 'claude-sonnet-5-5', agentId: 'gone' }) as never)
  on('agent.list', async () => ({ value: [] }) as never)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.agent.spawn({ tool_use_id: 's1', prompt: 'x', description: 'Classify callers', subagentType: 'general-purpose' } as never)
  const text = async () => {
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' } as never)
    const t = (await ui.find({ type: 'Box' }))?.text ?? ''
    await ui.unmount()
    return t
  }
  expect(await text()).toContain('Running · 1')
  await clock.advance(61_000)
  expect(await text()).toContain('Finished · 1')
  expect(await text()).toContain('Ended')
})

test('the band shows the model the API says answered, not only the one the router chose', async ($, on) => {
  rig(on, {})
  on('turn.step', async function* () {
    return { turnId: 't', index: 0, answer: 'hi', stopReason: 'end_turn', usage: { model: 'claude-sonnet-5-5', input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, toolUses: [] } as never
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const step = $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of step) void _
  expect(await bandText($, 'terminal')).toContain('answered by Sonnet 5.5')
})

test('the band shows output tokens per second, timed while the response streams', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  rig(on, {})
  on('turn.step', async function* () {
    yield { kind: 'text', index: 0, text: 'a' } as never
    await clock.advance(2_000)
    yield { kind: 'text', index: 0, text: 'b' } as never
    return { turnId: 't', index: 0, answer: 'ab', stopReason: 'end_turn', usage: { model: 'claude-sonnet-5-5', input_tokens: 1, output_tokens: 150, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, toolUses: [] } as never
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const step = $.turn.step({ turnId: 't', index: 0, model: 'claude-sonnet-5-5', messageCount: 1 })
  for await (const _ of step) void _
  expect(await bandText($, 'terminal')).toContain('75 tok/s')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the live view shows a file while it is written, then its diff (${surface})`, async ($, on) => {
    mock.clock(on, { now: 1_000_000 })
    const opened: string[] = []
    let isMidStream: () => void = () => {}
    const midStream = new Promise<void>(done => (isMidStream = done))
    let resume: () => void = () => {}
    const paused = new Promise<void>(done => (resume = done))
    const content = `export const total = 42\n${'// filler\n'.repeat(20)}`
    on('tool.call', { tool: 'Edit' }, async () => ({ result: { structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-before', '+after'] }] } }) as never)
    rig(on, {})
    on('ui.open', async ($, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } } as never
    })
    on('turn.step', async function* () {
      yield { kind: 'tool', index: 0, id: 'w1', name: 'Write' } as never
      yield { kind: 'input', index: 0, json: JSON.stringify({ file_path: '/proj/src/total.ts', content }).slice(0, -30) } as never
      isMidStream()
      await paused
      return { turnId: 't', index: 0, answer: '', stopReason: 'tool_use', usage: null, toolUses: [] } as never
    })
    await $.session.start({ cwd: '/proj', surface, isInteractive: true })
    const pane = async () => {
      const ui = await $.ui.mount({ ...PANE_TARGET, surface } as never)
      const text = (await ui.find({ type: 'Box' }))?.text ?? ''
      const code = ((await ui.find({ type: 'Code' })) as { props?: { source?: string; format?: string } } | undefined)?.props
      await ui.unmount()
      return { text, code }
    }

    const running = (async () => {
      for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'm', messageCount: 1 })) void _
    })()
    await midStream
    const during = await pane()
    expect(during.text).toContain('Writing src/total.ts')
    expect(during.text).toContain('writing')
    expect(during.code?.source).toContain('export const total = 42')
    expect(opened).toEqual(['stpx-agents'])
    resume()
    await running

    // The call keeps its id from the stream to the run, so it replaces the entry being written.
    await $.tool.call({ tool: 'Write', tool_use_id: 'w1', file_path: '/proj/src/total.ts', content } as never)
    expect((await pane()).text).not.toContain('writing')
    await $.tool.call({ tool: 'Edit', file_path: '/proj/src/total.ts', old_string: 'before', new_string: 'after' } as never)
    const after = await pane()
    expect(after.text).toContain('Editing src/total.ts')
    expect(after.code).toEqual(expect.objectContaining({ format: 'diff', source: '@@ -3,1 +3,1 @@\n-before\n+after' }))
    // It opened by itself once; a second edit does not bring back a pane the person closed.
    expect(opened).toEqual(['stpx-agents'])
  })
}

test('an interrupted response leaves nothing marked as being written', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  rig(on, {})
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  on('turn.step', async function* () {
    yield { kind: 'tool', index: 0, id: 'w1', name: 'Write' } as never
    for (;;) yield { kind: 'input', index: 0, json: `{"file_path":"/proj/a.ts","content":"${'x'.repeat(200)}` } as never
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  let seen = 0
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'm', messageCount: 1 })) {
    if (++seen === 3) break
  }
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' } as never)
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()
  expect(text).toContain('Code appears here')
})

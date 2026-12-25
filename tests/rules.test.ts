import { expect, test } from 'claude-code/testing'

import { TIERS, agentTranscriptPath, isScratch, parseTranscript, describeStep, formatDuration, formatTokens, isOnTier, isPlumbing, prettyModel, isSource, isTestCommand, parseBrief, signalsIn } from '../hooks/rules'

test('test runners are recognised across stacks', async () => {
  for (const command of ['npm test', 'pnpm run test', 'pytest -q', 'cargo test', 'go test ./...', 'dotnet test', 'npx vitest run', 'claude plugin test .']) {
    expect(isTestCommand(command), command).toBe(true)
  }
  for (const command of ['npm install', 'git status', 'cat test.txt']) {
    expect(isTestCommand(command), command).toBe(false)
  }
})

test('the brief yields goal, bar and done checks', async () => {
  const b = parseBrief(['# Shop', 'Goal: Ship invoice export', 'Bar: MVP', 'Done when:', '- [x] export runs', '- [ ] totals match the ledger', 'Off-limits: prod DB'].join('\n'))
  expect(b.goal).toBe('Ship invoice export')
  expect(b.bar).toBe('mvp')
  expect(b.done).toEqual([
    { text: 'export runs', isDone: true },
    { text: 'totals match the ledger', isDone: false },
  ])
  expect(parseBrief('').done).toEqual([])
})

test('leftovers in written text are counted', async () => {
  const s = signalsIn('// TODO wire this\nconsole.log(x)\ntry { a() } catch (e) {}\n# FIXME later')
  expect(s).toEqual({ todo: 2, debug: 1, emptyCatch: 1 })
  expect(signalsIn('const total = sum(items)')).toEqual({ todo: 0, debug: 0, emptyCatch: 0 })
})

test('only source files make test results stale', async () => {
  expect(isSource('src/app.ts')).toBe(true)
  expect(isSource('README.md')).toBe(false)
  expect(isSource('.stpx/brief.md')).toBe(false)
})

test('the current model is matched to a tier by family', async () => {
  const [haiku, sonnet, opus, fable, mythos] = TIERS
  expect(isOnTier('claude-opus-5-5', opus!)).toBe(true)
  expect(isOnTier('claude-sonnet-5-5', fable!)).toBe(false)
  expect(isOnTier('claude-mythos-5-2', mythos!)).toBe(true)
  expect(isOnTier('claude-fable-5-2', sonnet!)).toBe(false)
  expect(isOnTier('', haiku!)).toBe(false)
})

test('a subagent step reads as what it is doing', async () => {
  expect(describeStep('Read', { file_path: 'D:\\p\\src\\app.ts' })).toBe('Reading src/app.ts')
  expect(prettyModel('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(prettyModel('gpt-x')).toBe('gpt-x')
  expect(isPlumbing('SubagentHandback')).toBe(true)
  expect(describeStep('Bash', { command: 'npm test', description: 'Run the tests' })).toBe('Running: Run the tests')
  expect(describeStep('WebFetch', { url: 'https://docs.example.com/a/b' })).toBe('Opening docs.example.com')
  expect(describeStep('mcp__ctx__query', {})).toBe('Using query')
})

test('tokens and durations are formatted for the panel', async () => {
  expect(formatTokens(950)).toBe('950')
  expect(formatTokens(41_900_000)).toBe('41.9M')
  expect(formatTokens(12_400)).toBe('12k')
  expect(formatDuration(577_000)).toBe('9:37')
  expect(formatDuration(3_725_000)).toBe('1:02:05')
})

test('only a command whose exit status is the test run counts as a test result', async () => {
  for (const command of ['npm test', 'cd app && npm test', 'npm test 2>&1', 'cargo test --all']) {
    expect(isTestCommand(command), command).toBe(true)
  }
  for (const command of ['npm test | tail -5', 'npm test || true', 'npm test; true', 'echo npm test', 'grep pytest notes.md', 'npm test -- --passWithNoTests', 'npm test || exit 0']) {
    expect(isTestCommand(command), command).toBe(false)
  }
})

test('scratch and backup copies are told apart from project files', async () => {
  for (const path of ['src/tmp_check.py', 'scratch.js', 'debug-output.txt', 'src/app_old.ts', 'src/app-copy.tsx', 'config.json.bak', 'parser_v2.go', 'notes.orig', 'run.log', 'C:\\p\\temp_test.ps1']) {
    expect(isScratch(path), path).toBe(true)
  }
  for (const path of ['src/app.ts', 'src/template.ts', 'docs/debugging.md', 'src/oldest-first.ts', 'tests/app.test.ts', 'src/v2/api.ts', 'CHANGELOG.md']) {
    expect(isScratch(path), path).toBe(false)
  }
})

test('a subagent transcript reads as its task, its words, its tool calls and its failures', async () => {
  const lines = [
    '{"type":"assistant","message":{"content":[{"type":"text","text":"cut off"}]', // a partial line from the read's start
    JSON.stringify({ type: 'user', message: { content: 'Count the TypeScript files' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Looking now.' }, { type: 'tool_use', name: 'Glob', input: { pattern: '**/*.ts' } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'a.ts', is_error: false }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'D:\\p\\src\\a.ts' } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'File not found', is_error: true }] } }),
    JSON.stringify({ type: 'user', message: { content: 'also check tests/' } }),
  ].join('\n')
  expect(parseTranscript(lines)).toEqual([
    { role: 'task', text: 'Count the TypeScript files' },
    { role: 'agent', text: 'Looking now.' },
    { role: 'tool', text: 'Searching **/*.ts' },
    { role: 'tool', text: 'Reading src/a.ts' },
    { role: 'error', text: 'File not found' },
    { role: 'you', text: 'also check tests/' },
  ])
  expect(agentTranscriptPath('C:\\u\\.claude\\projects\\p\\abc.jsonl', 'a12')).toBe('C:\\u\\.claude\\projects\\p\\abc/subagents/agent-a12.jsonl')
})

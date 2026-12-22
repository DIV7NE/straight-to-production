import { expect, test } from 'claude-code/testing'

import { entryFor, finishEntry, partialInput } from '../hooks/live'

test('arguments cut off mid-stream still give the code written so far', () => {
  expect(partialInput('{"file_path":"/p/a.ts","content":"const a = 1\\nconst b')).toEqual({ file_path: '/p/a.ts', content: 'const a = 1\nconst b' })
  expect(partialInput('{"edits":[{"new_string":"x = \\"{')).toEqual({ edits: [{ new_string: 'x = "{' }] })
  expect(partialInput('{"file_path":"/p/a.ts","cont')).toBeUndefined()
  expect(partialInput('{"content":"a\\')).toBeUndefined()
})

test('a file being written shows its newest lines under their own numbers', () => {
  const content = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')
  const entry = entryFor('t1', 'Write', { file_path: '/p/a.ts', content }, 'writing')
  expect(entry.startLine).toBe(21)
  expect(entry.earlier).toBe(20)
  expect(entry.code.split('\n')[0]).toBe('line 21')
  expect(entry.code.endsWith('line 50')).toBe(true)
  // Running and done keep the same lines, so nothing jumps when the last piece lands.
  const running = entryFor('t1', 'Write', { file_path: '/p/a.ts', content }, 'running')
  expect(finishEntry(running, 'Write', { structuredPatch: [] }, false)).toEqual({ ...entry, state: 'done' })
})

test('a finished edit becomes its diff, and a cut hunk counts only the lines kept', () => {
  const entry = entryFor('t1', 'Edit', { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' }, 'running')
  const small = finishEntry(entry, 'Edit', { structuredPatch: [{ oldStart: 7, oldLines: 2, newStart: 7, newLines: 2, lines: [' x', '-a', '+b', '\\ No newline at end of file'] }] }, false)
  expect(small.format).toBe('diff')
  expect(small.code).toBe('@@ -7,2 +7,2 @@\n x\n-a\n+b')

  const lines = Array.from({ length: 100 }, (_, i) => `+n${i}`)
  const big = finishEntry(entry, 'Edit', { structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 100, lines }] }, false)
  expect(big.code.split('\n')[0]).toBe('@@ -1,0 +1,40 @@')
  expect(big.hidden).toBe(60)
})

test('colour codes and control characters never reach the drawing', () => {
  const entry = entryFor('t1', 'Bash', { command: 'npm test' }, 'running')
  const done = finishEntry(entry, 'Bash', { stdout: '\x1b[32mpass\x1b[0m\r\n\x07ok\ttab', stderr: '' }, false)
  expect(done.output).toBe('pass\nok\ttab')
})

test('a failed call keeps what it tried to write', () => {
  const entry = entryFor('t1', 'Edit', { file_path: '/p/a.ts', new_string: 'b' }, 'running')
  expect(finishEntry(entry, 'Edit', 'old_string not found', true)).toEqual({ ...entry, state: 'failed' })
})

test('a pane full of the longest entries stays under the 100000 characters one drawing may hold', () => {
  const lines = Array.from({ length: 100 }, () => `+${'x'.repeat(500)}`)
  const hunks = lines.map((l, i) => ({ oldStart: 100000 + i, oldLines: 0, newStart: 100000 + i, newLines: 1, lines: [l] }))
  const diff = finishEntry(entryFor('t', 'Edit', {}, 'running'), 'Edit', { structuredPatch: hunks }, false)
  const run = finishEntry(entryFor('t', 'Bash', { command: lines.join('\n') }, 'running'), 'Bash', { stdout: lines.join('\n') }, false)
  for (const e of [diff, run]) expect((e.code.length + (e.output?.length ?? 0)) * 12).toBeLessThan(100_000)
})

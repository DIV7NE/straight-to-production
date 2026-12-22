import { expect, test } from 'claude-code/testing'

import type { FileSeen } from '../types'
import { absolute, addRange, byFolder, gapsText, hitsIn, isLookingOnly, looksIn, mergeEdit, mergeLooks, seenText, shellLooks, shiftRanges } from '../hooks/context'

const P = 'D:/p'
const file = (over: Partial<FileSeen> = {}): FileSeen => ({
  path: 'D:/p/a.ts', total: 100, ranges: [], tokens: 0, reads: 1, at: 1, mtimeMs: 1, isAgents: false, isEdited: false, isChanged: false, isSummarized: false, ...over,
})
const disk = (n: number, mtimeMs = 1) => ({ path: 'D:/p/a.ts', mtimeMs, at: 2, isAgents: false, lines: Array.from({ length: n }, () => 'abc') })

test('shell commands that print a file give the lines they print', () => {
  const cases: [string, unknown[]][] = [
    ['cat src/a.ts', [{ path: 'D:/p/src/a.ts' }]],
    ['cd /d/q && sed -n 1,134p a.ts; sed -n "290,372p;400p" b.ts', [{ path: 'D:/q/a.ts', from: 1, to: 134 }, { path: 'D:/q/b.ts', from: 290, to: 372 }, { path: 'D:/q/b.ts', from: 400, to: 400 }]],
    ["sed -n '12,$p' a.ts", [{ path: 'D:/p/a.ts', from: 12 }]],
    ['head -40 a.ts', [{ path: 'D:/p/a.ts', from: 1, to: 40 }]],
    ['tail -n 5 a.ts', [{ path: 'D:/p/a.ts', last: 5 }]],
    ['tail -n +20 a.ts', [{ path: 'D:/p/a.ts', from: 20 }]],
    ['cat a.ts | head -30 2>/dev/null', [{ path: 'D:/p/a.ts', from: 1, to: 30 }]],
    ['sed -n 100,200p a.ts | tail -10', [{ path: 'D:/p/a.ts', from: 191, to: 200 }]],
    ['F="lib/x.ts"; cat "$F"', [{ path: 'D:/p/lib/x.ts' }]],
    ['cat a.ts | grep foo', [{ path: 'D:/p/a.ts', isSearch: true }]],
  ]
  for (const [command, looks] of cases) expect([command, looksIn(command, P)]).toEqual([command, looks])
  expect(looksIn('Get-Content src\\a.ts -TotalCount 15', P, true)).toEqual([{ path: 'D:/p/src/a.ts', from: 1, to: 15 }])
})

test('a command that shows the agent nothing of a file is no read of it', () => {
  for (const command of ['cat a.ts > b.ts', 'cat a.ts &>/dev/null', 'x=$(cat a.ts)', "cat > a.ts <<'EOF'\ncat secret.ts\nEOF", "sed -i 's/a/b/' a.ts", 'wc -l a.ts', 'cat a.ts | wc -l', 'cat src/*.ts', 'cat $UNKNOWN', 'echo "cat a.ts"', '# cat a.ts', 'cat a.ts | node x.js']) {
    expect([command, looksIn(command, P)]).toEqual([command, []])
  }
})

test('a search shows the lines it matched, not the whole file', () => {
  expect([...hitsIn('hooks/a.ts:12:x\nhooks/a.ts:13:y\nD:/p/b.ts:7:z\nno match here', P)]).toEqual([['D:/p/hooks/a.ts', [[12, 13]]], ['D:/p/b.ts', [[7, 7]]]])
  expect(shellLooks('grep -n foo a.ts', '3:foo\n9:foo', P, false)).toEqual([{ path: 'D:/p/a.ts', from: 3, to: 3, isSearch: true }, { path: 'D:/p/a.ts', from: 9, to: 9, isSearch: true }])
  // Without line numbers the file was searched, and nothing more is known.
  expect(shellLooks('grep foo a.ts', 'foo', P, false)).toEqual([{ path: 'D:/p/a.ts', isSearch: true }])
  // The numbers in a compiler's messages are no search results.
  expect(shellLooks('tsc', 'a.ts:3:1 error', P, false)).toEqual([])
})

test('only a command made of nothing but looking counts as a look', () => {
  for (const c of ['cat a | head', 'cd x && ls; git log | head -3', 'grep -rn x . 2>/dev/null', 'sed -n 1,5p a']) expect([c, isLookingOnly(c)]).toEqual([c, true])
  for (const c of ['npm test', 'cat a > b', 'sed -i s/a/b/ a', 'git push', 'find . -delete', 'ls && rm x', '']) expect([c, isLookingOnly(c)]).toEqual([c, false])
})

test('paths of every shell name the same file', () => {
  for (const p of ['/d/p/a.ts', 'd:\\p\\a.ts', './a.ts', 'x/../a.ts', 'D:/p/a.ts']) expect(absolute(p, 'D:\\p')).toBe('D:/p/a.ts')
  expect(absolute('src/a.ts', '/home/me')).toBe('/home/me/src/a.ts')
})

test('ranges join where they touch', () => {
  expect(addRange([[1, 10], [30, 40]], [11, 20])).toEqual([[1, 20], [30, 40]])
  expect(addRange([[1, 10], [30, 40]], [5, 35])).toEqual([[1, 40]])
})

test('an edit moves the lines known below it and adds the ones it wrote', () => {
  // Lines 10 to 12 become five lines, so what was line 50 is now line 52.
  expect(shiftRanges([[1, 20], [50, 60]], [{ oldStart: 10, oldLines: 3, newStart: 10, newLines: 5 }])).toEqual([[1, 22], [52, 62]])
  // Lines never read stay unknown around the edit.
  expect(shiftRanges([], [{ oldStart: 10, oldLines: 3, newStart: 10, newLines: 5 }])).toEqual([[10, 14]])
})

test('reading more of a file adds up, and reading a changed one starts over', () => {
  const first = mergeLooks(undefined, disk(100), [{ path: '', from: 1, to: 50 }])
  expect(first).toEqual(file({ ranges: [[1, 50]], tokens: 50, at: 2 }))
  const more = mergeLooks(first, disk(100), [{ path: '', last: 10 }])
  expect([more.ranges, more.tokens, more.reads]).toEqual([[[1, 50], [91, 100]], 60, 2])
  expect(mergeLooks({ ...more, isChanged: true }, disk(100, 2), [{ path: '', from: 1, to: 5 }]).ranges).toEqual([[1, 5]])
  // Its text is gone from the chat after a compaction, tokens and all.
  const again = mergeLooks({ ...more, isSummarized: true }, disk(100), [{ path: '', from: 1, to: 5 }])
  expect([again.ranges, again.tokens, again.isSummarized]).toEqual([[[1, 5]], 5, false])
  // A search that names no lines tells nothing new of a changed file.
  expect(mergeLooks({ ...more, isChanged: true }, disk(100, 2), [{ path: '', isSearch: true }]).isChanged).toBe(true)
})

test('a file the agent wrote is known whole', () => {
  const written = mergeEdit(undefined, disk(40), [])
  expect([written.ranges, written.isEdited]).toEqual([[[1, 40]], true])
})

test('the words name what was seen and what was not', () => {
  expect(seenText(file())).toBe('searched')
  expect(seenText(file({ ranges: [[1, 100]] }))).toBe('all 100')
  expect(seenText(file({ ranges: [[10, 20]] }))).toBe('10–20 of 100')
  expect(seenText(file({ ranges: [[30, 30]] }))).toBe('line 30 of 100')
  expect(seenText(file({ ranges: [[10, 20], [30, 30]] }))).toBe('12 of 100')
  expect(gapsText(file({ ranges: [[2, 20], [30, 99]] }))).toBe('1, 21–29, 100')
})

test('the map groups files by folder in a fixed order, the project first', () => {
  const files = ['C:/tmp/z.ts', 'D:/p/src/b.ts', 'D:/p/readme.md', 'D:/p/src/a.ts'].map(path => file({ path }))
  expect(byFolder(files, 'D:\\p').map(f => [f.name, f.files.map(x => x.path.slice(-4))])).toEqual([['./', ['e.md']], ['src/', ['a.ts', 'b.ts'].map(x => x)], ['C:/tmp/', ['z.ts']]])
})

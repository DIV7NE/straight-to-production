# Running a review

A reviewer that did not make the work catches what its maker reads past. Keep the reviewer independent: give it the goal and the material, not your reasoning, so it does not inherit your conclusions.

## Brief for the reviewer

Spawn one helper agent on the `sonnet` model with:

- the goal and the "Done when" checks from `.stpx/brief.md`, if it exists;
- where the work is: the diff (`git diff` against the base, or the named files), or the rendered output and how to produce it;
- the checklist below;
- this output format: each finding with its location (file:line, timestamp or frame), the concrete failure it causes, and a severity of blocker, should-fix or minor; then a short list of what it checked and found clean.

## Checklist

1. **Correctness.** Does it do what the goal says, including the error, empty and boundary cases a real user will hit?
2. **Security.** Untrusted input validated at the boundary, auth that fails closed, no secrets in code or logs, no new dependency without a reason.
3. **Unfinished work.** TODO and FIXME markers, stubs, placeholder text, mock or sample data in delivered paths, commented-out code, debug output.
4. **Tests.** Apply `testing.md` in this folder: tests that cannot fail, mocks of the thing under test, expected values copied from current output, weakened or skipped tests.
5. **Hygiene.** Stray or temporary files, duplicated logic that existed elsewhere, names that do not match the project's, docs left stale by the change.
6. **Creative work.** Look at the rendered output against the brief's direction. Flag generic defaults the brief did not ask for. Flag stock AI phrasing in any text.

## Acting on the findings

Verify each finding yourself before you act on it: trace the code path or reproduce it. Drop the ones that do not hold and say so. Fix confirmed findings that are in scope; list the rest for the person.

Run at most three rounds, and stop at the first round with no blocker. A clean round after a fix is the evidence; a reviewer that keeps finding only minor issues is a signal to stop.

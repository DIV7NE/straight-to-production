---
name: ship
description: Done gate for any kind of work. Runs the agreed done checks where the work really lives, checks the tests can fail, scans for unfinished work, leftovers and secrets, checks project hygiene, gets one independent review, and reports what is verified and what is not. Use when you believe the work is finished.
disable-model-invocation: true
argument-hint: "[anything to focus on]"
---

# Ship

Focus, if given: $ARGUMENTS

Done means verified, not believed. Work through these in order, fixing what you find as you go, and keep the evidence (the command and its output, the screenshot, the measurement) for the report.

## 1. The done checks

Take the "Done when" list from `.stpx/brief.md`, or derive it from the request if there is no brief. Run each check where the work actually lives: start the app and use it, send the endpoint a real request, render the frames and look at them, play the build, ping the host. Tick a box only on evidence. A check only a person can make (feel, sound, taste, hardware in hand) goes to them, clearly marked as not yet verified.

## 2. Tests

For changed logic, read `${CLAUDE_PLUGIN_ROOT}/references/testing.md`, add the tests the change needs, and go through its checklist. Run the full suite and keep the exact command and result.

## 3. Leftovers

Search the change for what should not ship: TODO, FIXME, HACK and XXX markers, stubs and placeholder text, mock or sample data in delivered paths, commented-out code, debug prints, focused or skipped tests, credentials and keys, stray temporary or generated files. Check `.gitignore` covers build output and local files.

## 4. Hygiene

List every file the work added or left behind (`git status`, plus anything outside version control). Each new file is used by the project or clearly belongs in it; scratch scripts, debug output, logs, and `old`, `copy`, `v2` or `.bak` versions are deleted. Files, functions and dependencies the change made unused are removed, and generated output is in `.gitignore`.

Docs and README match the new behaviour. New dependencies are needed, pinned and from a trusted source. No duplicate of logic that already existed. Names and structure match the rest of the project.

## 5. Independent review

Unless `/stpx:review` already ran on this exact change, read `${CLAUDE_PLUGIN_ROOT}/references/review.md` and run one review round.

## 6. Report

Lead with the outcome in one sentence, then:

- **Verified:** each done check with its evidence.
- **Not verified:** what could not be checked here and who can check it.
- **Fixed during ship:** what this pass changed.
- **Risks:** anything the person should know before relying on it.

Then offer to run `/simplify` on the change in a separate session, so a fresh context looks for reuse and over-engineering; where sessions are not available, suggest the person runs it.

Commit only if the person asked for commits. Pushing, publishing or deploying waits for their yes.

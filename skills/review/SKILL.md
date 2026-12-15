---
name: review
description: Fresh-eyes review of the current change or output by a separate agent that did not make it. Reports real bugs, security holes, unfinished work, weak tests, mess and generic or AI-sounding output, ranked by severity, then verifies and fixes what holds. Use when work is ready for a second look.
disable-model-invocation: true
argument-hint: "[files, commit range or output to review; default: uncommitted changes]"
---

# Review

What to review: $ARGUMENTS. With nothing named, review the uncommitted changes, or the last commit if the tree is clean. For output that is not code (a render, a video, a document), produce it first so the reviewer can look at it.

Read `${CLAUDE_PLUGIN_ROOT}/references/review.md` and follow it: brief one independent reviewer on the `sonnet` model, verify each finding yourself, fix the confirmed ones in scope, and stop at the first round with no blocker, three rounds at most.

Report to the person in this order: blockers found and fixed, findings left for them with the reason, findings you rejected and why, and what the reviewer checked and found clean.

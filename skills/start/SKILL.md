---
name: start
description: Kick off a project or task of any kind (software, game, mod, video, design, network, data recovery, business). Pins down the goal, production or MVP, and how done will be checked, researches how this kind of thing is made today, and suggests skills or tools worth adding. Use when starting something new or choosing a direction.
disable-model-invocation: true
argument-hint: "[what you want to make or do]"
---

# Start

The request: $ARGUMENTS

The aim is a shared picture of the goal, fast. Spend minutes here, not hours.

## 1. Look before asking

Read what already exists: the project's files and README, any `.stpx/brief.md` or `.stpx/notes.md`, recent history. If the request plus what you found already gives the goal, the audience, production or MVP, and a way to check done, skip to step 5 and say which defaults you assumed.

## 2. Ask only what is left

Ask in numbered questions, one short round, and put your recommended answer with a one-line reason under each, so the person can reply "yes" or "yes, but 3 is X". A second round only if the answers opened something new. Settle:

- **Production or MVP.** MVP means the core path works end to end, with real security and data safety, while polish, scale and edge features wait. Production means the full bar. Security and data safety stay at full strength in both, because an MVP with real users holds real data.
- **What kind of thing this is** and who it is for.
- **What done looks like**, as something that can be run, measured or looked at.
- **How to run and check it**: the build, run and test commands, or the equivalent for the medium, when the project does not already make them obvious.
- **Anything off-limits**: systems, files or actions that need the person's yes.

## 3. Research the medium

Skip this when the domain is familiar and stable for you. Otherwise send one helper agent on the `sonnet` model, bounded to roughly ten minutes, to find:

- the current tools and versions people use for this, and how they install;
- how practitioners check quality here (render and look, playtest, measure, request), so the done checks are real;
- the common failure modes, and the tells of generated or amateur work in this field.

Save the findings with their sources and today's date to `.stpx/notes.md`. Prefer primary sources; mark anything unverified.

## 4. Find helpers worth installing

Search Claude Code plugin marketplaces, skill registries and GitHub for skills, plugins or MCP servers made for this domain. A curated skill can lift results; a generic one only adds noise. For each candidate:

- read the whole skill and every script or hook it ships before suggesting it, since installing it runs its instructions in this session;
- check that it is maintained and used, and that it does not fight these notes;
- drop anything generic, bloated or redundant with what the model already does well.

Suggest at most three, one line each on what it adds. Install only after the person says yes, scoped to this project unless they ask for global.

## 5. Directions, for creative work

For anything visual, written, audible or playable, sketch three or four genuinely different directions in a few lines each, grounded in the subject. Recommend one and commit to it unless the person picks another.

## 6. Write the brief

Write `.stpx/brief.md`, under 30 lines. It is loaded into every session of this project, so it holds only what the project's own files do not already say:

```
# <name>
Goal: <one sentence>
Kind: <what this is, for whom>
Bar: production | MVP
Done when:
- [ ] <check that can be run, measured or looked at>
Run and check: <commands or steps, only those not obvious from the project>
Off-limits: <irreversible or outward-facing actions that need a yes, things not to touch>
Direction: <chosen direction, if creative>
```

Add `.stpx/` to `.gitignore` unless the person wants it tracked. Then start the work, unless the person asked only for planning.

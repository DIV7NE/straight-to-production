# stpx: straight to production

A Claude Code plugin that gives the agent the habits of an experienced colleague on any kind of project, and shows you what it has actually verified. Software, games and mods, video, design, networks, data recovery, business research: the guidance is about how the work goes, so it applies to all of them.

It is deliberately small. There are no mandatory brainstorm, plan or review phases. Three commands run when you call them, and a short set of always-on guidance replaces most of what people put in `CLAUDE.md`.

## Install

```
/plugin marketplace add DIV7NE/straight-to-production
/plugin install stpx@stpx
```

Requires a Claude Code release with plugin hooks modules (developed against 2.1.345).

## What it does

**Always on.** A short guidance section is added to the system prompt of every session: know the goal and the done check, look things up instead of guessing, reuse before writing, verify where the work really runs, report what is true. A few lines hold everywhere, each with its reason: a way back before irreversible changes, your yes before anything reaches other people, nothing unfinished presented as finished, no weakened checks, secrets kept out. Creative calls are left to the agent.

**The project brief.** `.stpx/brief.md` holds the goal, production or MVP, the done checks, how to run and test the project, and what is off-limits. It is loaded into every session of the project, so a project-level `CLAUDE.md` becomes optional.

**The band.** Above the prompt, a Claude-orange progress bar follows the task list the agent keeps (or the brief's done checks when there is none), with the step in progress beneath it. A row under it shows production or MVP, done checks ticked, the last test result (`✓`, `✗`, or `~` when code changed since it passed), a count of leftovers such as TODO markers, debug output and empty catch blocks in what the agent wrote, and the output speed of the main chat's last response in tokens per second (the API's output token count, thinking included, over the time it streamed). Its buttons toggle:

- **autopilot**: for unattended runs. When the agent stops while done checks in the brief are still open, it is sent back with the open items named, up to three times, then stops and reports.
- **ownership**: tells the agent to treat the project as its own and fix design problems at the root. This produces broader changes and more output, so it is off by default.
- **router** (starts off; the button cycles off, suggest, auto): on each new task, two small-model calls pick the model and effort (Haiku for trivial work up to Fable for hard work) and whether autopilot or ownership fits. `suggest` only tells you, and only when your current model does not fit; `auto` switches. A change of model starts the prompt cache over, so once a conversation passes about 30k tokens of context, `auto` asks before switching: switch now, stay, or always switch (which holds across sessions until you turn the router off). If you pick a model yourself with `/model`, auto routing holds off until you press the router button again. In auto mode the model shown in the app's own bottom bar does not change: a plugin can rewrite the model of each request but cannot set the session's model without writing it into your settings file, so the band shows the model actually used (`router auto: sonnet · medium`). Security research and reverse engineering go to Mythos only if you turn on the plugin's `mythos` setting, since it needs Mythos access; otherwise they go to Fable at max effort.

**The side panel.** A pane with three tabs. It opens by itself once per chat, at the first file edit or the first subagent, and the band's `live code`, `context` and `agents` buttons reopen it. `Clear`, at the top right, empties the tab you are on; calls and subagents still running stay. It only clears the display: the agent keeps what it has read.

*Live code* shows the agent's work as it happens, newest first: a file or edit appears while the model is still writing it, then turns into the real diff, and commands show their output. Calls that only look at files (reads, searches, `cat`, `sed -n`, `git log`) share one card, a line each, with the text of the newest. Subagents' work is shown there too, under the subagent's name. It keeps the last 12 calls and shortens long ones.

*Context* maps what the agent knows of your project. At the top, what fills the context window: files read, the rest of the chat, and instructions and tools. Below it, every file it has read, by folder, each with a strip as long as the file and the lines it saw filled in, how much that is, and the tokens it cost (all token counts are estimates). Under each folder are the files it has not read. It follows the Read and Grep tools and shell commands such as `cat`, `head`, `sed -n` and `grep -n`; a file read inside a script does not show.

- A file that changed on disk after it was read turns yellow, and one button asks the agent to read it again.
- A file read before the chat was compacted turns gray, since only a summary of it is left.
- Files only subagents read are listed apart: this chat has their reports, not the files.
- Click a file for the lines it has not seen and a button that asks for the rest. Buttons write the request in the prompt box; you send it.

*Agents* has a card per subagent with its task, model and effort, tokens, time, last steps and a progress bar, under totals for chat cost, subagent tokens and time. Click a card to open that subagent's live conversation in the main view. Its `⋯` button opens actions: show the conversation inside the panel, send the agent a message (a finished agent resumes from its transcript), stop a running one, copy its prompt or id, or remove the card.

**Project hygiene.** The band counts the files the agent created. When it stops while a file it created looks like scratch or a backup copy (`tmp_`, `debug`, `_old`, `-copy`, `v2`, `.bak`, `.log` and similar), it is sent back once per prompt to delete it or say why it belongs. The guidance also asks for the smallest change that reaches the goal, and after a sizeable change the agent offers to run `/simplify` in a separate session.

**The guard.** Commands that recursively delete outside the project (`rm -r`, PowerShell's `Remove-Item` and its `rm`/`ri`/`rd` aliases, cmd's `del /s` and `rd /s`), force-push, hard-reset, format disks or drop database tables ask for your confirmation first, even when Bash is pre-approved.

## Commands

| Command | What it does |
| --- | --- |
| `/stpx:start [what you want]` | Asks only what the agent cannot look up (production or MVP, what done looks like), researches how this kind of thing is made today, suggests vetted skills or tools worth installing, and writes the brief. A request that is already clear goes straight to work. |
| `/stpx:review [scope]` | An independent reviewer on a smaller model checks the change or output for bugs, security problems, unfinished work, weak tests and generic output. Findings are verified before anything is fixed; at most three rounds. |
| `/stpx:ship [focus]` | Runs the done checks where the work actually runs, checks the tests can fail, scans for leftovers and secrets, runs one review, and reports what is verified and what is not. Commits only if you ask. |

## Development

```
claude plugin validate .
claude plugin test .
```

The guidance lives in `core.md`, the commands in `skills/`, shared checklists in `references/`, and the hooks module in `hooks/register.tsx`, with its pure logic in `hooks/rules.ts` and `hooks/live.ts` and its drawings in `hooks/bar.ts` and `hooks/art.ts`.

## License

MIT

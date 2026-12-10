<p align="center"><img src="media/icon.png" width="96" alt=""></p>

<h1 align="center">Code Explainer</h1>

<p align="center">Agentic code explainer for Orca<br>
a quick <b>overview</b>, a piece-by-piece <b>breakdown</b>, a <b>call hierarchy</b>, or an <b>interactive flowchart</b> you step through.</p>

![Code Explainer: a file open at full width in the Code Explainer editor with its changed lines marked, and an Interactive flowchart of its loop in the Code Explainer tab in Orca's right sidebar.](media/cover.png)

Code Explainer is a plugin for [Orca](https://github.com/stablyai/orca). It adds a code editor with a selection menu. Highlight code and pick one of four actions. The answer appears in the **Code Explainer tab** in Orca's right sidebar, written by the agent you already use (Claude Code or Codex), and your code keeps the editor's full width. The agent can read the rest of your project to give context, but it can't change anything.

## The four actions

Highlight code. Four stacked buttons appear under the selection, and the same four are in the right-click menu:

### Explain: what is this for? (`⌘⇧E`)

A short, high-level overview, with no line-by-line walkthrough. It opens with a one-line **In short**, then:

- **What it's for:** the problem the code solves.
- **Where it fits:** who calls or uses it and what it relies on, with file paths.
- **Inputs and outputs:** what goes in, what comes out, and any side effects.
- **Ask next:** three follow-up questions you can click to ask.

![An Explain answer in the Code Explainer tab, next to the editor at full width with its changed lines marked.](media/screenshots/2-explain.png)

### ≡ Break it down: how does each piece work? (`⌘⌥B`)

One level deeper than Explain. It takes the selection apart statement by statement, then splits each statement into its expressions, operators and calls, in the order they run. It's all text: no flowchart and nothing interactive. It opens with **In short**, then:

- **Breakdown diagram:** a text tree of the code. Each statement sits under its block, and each part under its statement, with its line and a short `←` note. Numbered chunks (`[1]`, `[2]`, …) point to the steps below.
- **Step by step:** one item per numbered chunk. It covers what each operator and call does (precedence, short-circuiting, type coercion, mutation) and why it's there.
- **Putting it together:** how the chunks combine, what comes out, and any side effects.
- **Watch out for:** only when an operator or statement hides a real trap.

```text
percent(part, whole)                         :1   ← percentage of part in whole
├─ [1] if (whole === 0) return 0             :2   ← guard before dividing
│     ├─ whole === 0                              ← strict equality: no type coercion
│     └─ return 0                                 ← leaves early; nothing below runs
└─ [2] return Math.min(Math.round(…), 100)   :3   ← the result
      ├─ part / whole * 100                       ← / then *, left to right
      ├─ Math.round(…)                            ← to the nearest whole number
      └─ Math.min(…, 100)                         ← caps it at 100
```

After any answer, the **Show the breakdown diagram** suggestion draws just the diagram for the code you last asked about.

### ⑂ Call hierarchy: how does it connect? (`⌘⌥H`)

A text call tree from the entry point that reaches your selection down to everything it calls. Each call is indented under its caller, with the file name where a call crosses files and a short `←` note on what each step does. The agent reads the called code first so the names are real, and marks anything it couldn't confirm with `(?)`.

```text
(?) caller not found      ← nothing in the project calls countValid
   └─ countValid(items, limit)   src/total.ts:1
         └─ for (const item of items)   ← :3, goes through items in order
               ├─ item < 0  → continue   ← :4, skips negative values
               ├─ item > limit → break   ← :7, stops the whole loop
               └─ count += 1             ← :10, counts the accepted item
         └─ return count                 ← :12
```

![A Call hierarchy answer in the Code Explainer tab: the end of the call tree and how the flow works, with file and line references.](media/screenshots/3-call-hierarchy.png)

### ▶ Interactive: how does it run, step by step? (`⌘⌥I`)

A flowchart of the selected code that you step through like a debugger, without running anything:

- **◀ Prev / Next ▶** (or the arrow keys) move through the steps in execution order.
- **State buttons** jump between the situations worth comparing, such as `iteration 1: item 2`, `iteration 2: item -1` (where `continue` fires) or `iteration 3: item 7` (where `break` fires).
- At each step, the active boxes light up, a note says **why** it happens, a table shows the **variable values** (changed values highlighted), and the matching **lines light up in your editor**.

| A loop | A whole function |
| --- | --- |
| ![An Interactive flowchart of a hashing loop with the first step's boxes highlighted.](media/screenshots/4-interactive-steps.png) | ![An Interactive flowchart of a whole function, from the start values through the loop to the return.](media/screenshots/5-interactive-state.png) |

### Which one should I use?

| | Explain | Break it down | Call hierarchy | Interactive |
| --- | --- | --- | --- | --- |
| **Answers** | What is this for, and where does it fit? | What does each statement and operator do? | What does this call, and what calls it? | How does it actually run, case by case? |
| **Shape** | Short sections: purpose, context, inputs/outputs | Breakdown tree, then numbered steps | Indented text tree with file and line notes | Flowchart with steps, states, variables and editor highlights |
| **Depth** | High level, no line-by-line | Every statement, expression and operator, in order | Structure across functions and files | Execution, one step at a time with example values |
| **Best for** | Unfamiliar code, a quick orientation | Dense expressions, unfamiliar syntax, close reading | Tracing callers and dependencies, refactoring | Loops, branches, early returns, state machines |
| **Shortcut** | `⌘⇧E` | `⌘⌥B` | `⌘⌥H` | `⌘⌥I` |

After any answer you can ask a follow-up, click a suggested question, stop the agent, or start a new conversation. Each workspace keeps its own conversation. To switch between Claude Code and Codex, pick one at the top of the Code Explainer tab: the two can't continue each other's conversations, so switching starts a new one.

## Explain a change

The Code Explainer editor marks the lines you changed since the last commit, the same lines Orca's diff shows (it uses the same diff, Monaco's, with Orca's defaults: changes of indentation or trailing spaces alone aren't marked):

<p align="center"><img src="media/screenshots/explain-change-dark.png" width="640" alt="The Code Explainer editor with change marks: green bars on two added lines, a blue bar on a modified return line (whose block also holds a removed function, as in git diff), Change 2 of 3 at the top right, and the selection menu with As a change checked above Explain, Break it down, Call hierarchy and Interactive."></p>

- a **green bar** beside added lines, a **blue bar** beside modified lines, and a **red wedge** where lines were removed. The scrollbar shows the same marks.
- **Hover a bar or wedge** to see the old lines, as they were at the last commit.
- When the file opens with changes, the first changed block is in view. **Change 1 of 4 ↑ ↓** at the top right, or **⌥F5** / **⇧⌥F5**, moves between blocks.
- The marks follow as you type or an agent edits the file. After you commit, they clear when you come back to the tab.

**Explain a change:** select inside a marked block, or just put the cursor in one, and press `⌘⇧E` (or any of the four actions). The menu shows **As a change**, on by default: the agent gets the old and the new lines and explains what the code did before, what it does now, and why it matters. Click the chip off to explain the code as it is now; it stays off in that editor until you click it on again. Break it down, Call hierarchy and Interactive keep their format and mark what is new or changed. The question reads `path:lines (change)` in the Code Explainer tab, and follow-ups work as usual. A very large change goes to the agent in part (it's told so, and reads the rest of the file itself); a selection over more than 50 changes sends the first 50. If a commit lands after the marks were drawn, Explain updates them first and asks you to press again, so the old lines always come from the commit the marks show.

**From Source Control:** click the changed file (Orca's diff opens), then **Open file tab** in the diff's header. `.py`, `.go`, `.rs`, `.gd` and the other code files open straight in Code Explainer; for `.ts`, `.js`, `.json`, `.md`, `.css`, `.yaml` and `.toml`, also click **Code Explainer** beside **Source** at the top of the tab. Orca's diff view itself doesn't offer plugin editors.

New files (untracked, or a repository with no commits yet) show every line as added. A staged rename compares with the old file. A file in a submodule, or in a repository inside the project, compares with that repository's last commit. No marks are drawn, with a one-line note saying why, when Code Explainer can't find the file in your projects (an unsaved file), the file is ignored by `.gitignore`, the folder isn't a Git repository, Git isn't installed or refuses the folder (`safe.directory`), or the workspace is on another host (SSH). Secret files (`.env`, keys), binary files and files over 512 KiB get no marks.

## The Code Explainer tab

Answers live in their own tab in Orca's right sidebar, with the lightbulb icon, in the same row as Explorer, Agents, Source Control and Checks. Orca puts plugin tabs after its own, so it sits at the end of the row.

<p align="center"><img src="media/screenshots/tab-dark.png" width="300" alt="The Code Explainer tab in Orca's right sidebar at 300 px, showing the end of an Interactive answer: a flowchart of the selected function and the explanation below it, with suggested questions and the follow-up box."></p>

- Picking an action in the editor switches the sidebar to the tab (opening the sidebar if it is closed) and the answer streams there. Orca's window isn't brought forward and keeps its focus.
- The tab shows the focused workspace's conversation and follows you when you switch workspaces. You can open it any time from the sidebar, or with **Code Explainer: Show the Code Explainer tab** in the command palette.
- It keeps running while you look at another tab, so a long answer keeps streaming and keeps its scroll position.
- In an Interactive answer, stepping through the flowchart highlights the step's lines in the Code Explainer editor that shows that file.
- If Orca can't switch to the tab (for example, its CLI is missing), the editor says *Answer is in the Code Explainer tab in the right sidebar*, with a **Show tab** button, and the tab notes why it didn't open by itself.

## Install

**From Orca's plugin directory:** search for *Code Explainer*, or open `orca://plugins/orvillelim.code-explainer?catalog=community`. Orca shows what the plugin can access before you approve it; see [Privacy and safety](#privacy-and-safety).

**From GitHub**, pinned to the newest release (add `@v1.0.2` to pick one):

```sh
orca plugin install orvillelim/orca-code-explainer                         # shows its access, prints a fingerprint
orca plugin install orvillelim/orca-code-explainer --approve <fingerprint>
```

**From a local copy**, such as one you've changed:

```sh
git clone https://github.com/orvillelim/orca-code-explainer.git
cd orca-code-explainer
npm install
npm run reinstall    # builds, shows its access, installs once you answer y
```

Run `npm run reinstall` again after each change; it replaces the installed copy. Don't use `orca plugin install .` in this folder: Orca refuses the symlinks that `npm install` puts in `node_modules`, so the script installs a clean copy of the plugin's files instead.

You need Orca 1.4.291 or newer, and the [Claude Code](https://docs.anthropic.com/en/docs/claude-code) or [Codex](https://github.com/openai/codex) CLI installed and signed in.

In Settings → Plugins → Code Explainer you choose:

- **Agent:** Claude Code or Codex, for new conversations.
- **Model and effort**, for each agent, from a list. The default leaves the CLI's own choice. Claude Code's models (Fable, Opus, Sonnet, Haiku) are always their latest version. Codex's list is its models when this version of the plugin came out, so a newer one needs a plugin update. Changes apply from the next question.
- **Surrounding lines:** how many lines above and below the selection are sent with it.

## Opening files in Code Explainer

- These open in Code Explainer by default: `.py`, `.go`, `.rs`, `.java`, `.c`, `.rb` and other code files, plus Godot files (`.gd`, `.gdshader`, `.tscn`, `.tres`). Godot files use the same grammars as Orca's Godot plugin.
- For the types Orca opens itself (`.ts`, `.js`, `.json`, `.md`, `.yaml`, …), click **Code Explainer** beside **Source** at the top of the editor tab. Orca doesn't let plugins take those over.
- Code Explainer is for reading and explaining code. It highlights every language and you can edit and save, but it has no smart completions, hover or go to definition. Switch to **Source** for those.
- The editor opens first and keeps its full width; answers are in the Code Explainer tab. Previously opened files remember their syntax language so highlighting can start before the file lookup finishes.
- To go back to Orca's editor everywhere, turn the plugin off in Settings → Plugins.

## Zoom

The editor and the Code Explainer tab zoom separately.

- **⌘⌥= / ⌘⌥- / ⌘⌥0** zoom the editor or the tab, whichever has focus.
- **⌘ + scroll** (or pinch) zooms the one under the pointer.
- **− 100% +** in the tab zooms the tab.

Plain ⌘= / ⌘- don't reach plugins on Orca 1.4.256. Newer Orca versions pass their editor zoom to the plugin automatically.

## Privacy and safety

- **Your code goes only to your agent.** The selection and the files the agent asks to read are sent to the agent you chose (Claude Code or Codex), under your own account. The plugin has no analytics or tracking.
- **The agent can't edit anything or run commands.** Its own file, shell and web tools are turned off. Its only tools are three read-only ones: list, read and search files inside the open project folder. They refuse paths outside the project, binary files, very large files, and secret or key files (`.env`, `*.pem`, `*.key`, …).
- **The interactive diagram is data, not code.** The agent writes it as JSON. The plugin validates it and draws it with Mermaid in strict mode, using Orca's own sanitizer.

Local workspaces only: projects on SSH hosts aren't supported yet.

### What runs

- **Orca's own CLI**, `orca` (the copy inside `/Applications/Orca.app` first, then your `PATH`), only to show the Code Explainer tab. No plugin API can pick which sidebar tab Orca shows, so the plugin runs `orca plugin list --json` once to find its own key, then `orca plugin open <key> --panel explain --json` when you pick an action or press **Show tab**. The palette command **Code Explainer: Show the Code Explainer tab** runs the same call. It changes only which tab the sidebar shows: it never brings Orca's window forward or takes focus. Orca's approval screen doesn't list this, because it isn't a host API. On Windows the plugin can't start `orca.cmd` this way, so the tab doesn't open by itself there; the editor tells you the answer is in the tab instead.
- **Git**, read-only, for the change marks and to find the open file: `git rev-parse`, `git show HEAD:<file>`, `git ls-files` (also the project's file list, changed files first, so a project with large ignored build folders is searched in full) and `git diff --cached --name-status` (to follow a staged rename), in the workspace's folder (or the submodule's, for a file inside one). Each runs without a shell, with a 5-second timeout and an output cap. Paths are read literally (`--literal-pathspecs`, so `[slug].tsx` isn't a pattern), Git's index lock is never taken, and the repository's `core.fsmonitor` program isn't started (`-c core.fsmonitor=false`). It doesn't run for workspaces on another host.
- **Your agent's CLI**, `claude` or `codex`, from your `PATH` (or `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`). It starts for each question, signs in with your own login, and exits when the answer is done.
  - Its own file, shell and web tools are off. Its only tools are the plugin's three read-only ones: list, read and search project files.
  - It runs in an empty folder (`~/Library/Caches/orca-code-explainer/agents/…` on macOS), not in your project. It doesn't load your CLI settings, hooks or other MCP servers; your sign-in still works. That's also why it uses the model and effort from the plugin's settings, not the ones set in your CLI.
- **A local MCP server, `code_explainer`**, inside the plugin's own process. It's how the agent reads your project.
  - It listens on `127.0.0.1` only, on a random port, so other computers can't reach it.
  - It has three read-only tools: `list_project_files`, `read_project_file` and `search_project_code`.
  - The agent gets it for one answer at a time, when the plugin starts the CLI. It's never added to your Claude Code or Codex MCP settings.
  - Each answer gets a new random token that opens only its own project, and the token is revoked when the answer ends. Requests without it are refused.

### What it reads

- **The open file's location.** Orca doesn't tell plugins the file's path, so the plugin looks through your local workspaces, the focused one first, for the file with the same text. It only opens files of the types Code Explainer edits and of the right size, and the comparison happens on your computer. It remembers where it found each file, so a file you open again needs no search.
- **The open file at the last commit** (`git show HEAD:<file>`), to mark what changed. Secret files are refused. When you explain a change, the old lines go to your agent with the new ones.
- **Project instructions:** `CLAUDE.md` for Claude Code or `AGENTS.md` for Codex, from the project root and the folders down to the selected file. At the root it falls back to the other file when yours is missing.
- **Files the agent asks for**, through the file server, inside that project only.

### What leaves your computer

Only what your agent sends to its provider (Anthropic or OpenAI) under your account: your selection with the lines around it (20 above and below by default; Settings → Surrounding lines), the questions you type, the project instructions, and the files the agent reads. The plugin itself makes no internet requests.

### What it saves

- **Conversations**, in Orca's storage for the plugin: the last 30 messages of each workspace (about 15 questions and their answers), the agent session to resume, and which instruction files were already sent. **New conversation** clears them.
- **The agent's working folder**, one per workspace, in the cache folder above.
- **File locations and language hints**, keyed by a fingerprint of the file's text, never the text itself. A location is stored per workspace, as `<workspace id>-<fingerprint>` with the path inside that workspace, and is checked against the file's current text before it's used. When you remove a worktree workspace, its locations are deleted. Up to 400 of each; the oldest are dropped first, which is also how a removed folder workspace's locations go, since Orca doesn't report those.
- Claude Code and Codex keep their own session history, as they always do. That's how a conversation continues from one question to the next.

Nothing is written to your project.

### What it never does

- Change your projects: neither the plugin nor the agent edits, creates or deletes files in them.
- Run anything besides your agent's CLI and Orca's own CLI (only to show the tab), and the agent itself can't run commands.
- Let the agent read outside the project folder (symlinks included), binary files, files over 1 MB, or files named like secrets.

## How it works

```
Orca editor tab ──text──► editor frame (Monaco, menu) ──explain──►  worker (Node) ──► orca plugin open
                                ▲                                     │     (shows the tab)
                                └── step lines ◄──┐                   │ spawns, tools off
                                                  │                   ▼
Code Explainer tab (right sidebar) ◄── streamed answer ◄── claude / codex
  conversation, follow-ups, walkthrough ──────────┘                   │ MCP (loopback, per-run token)
                                                                      ▼
                                                       read-only project reader
```

- **`src/editor/`:** the editor frame.
  - `main.ts` keeps Monaco in sync with Orca's document, sends explanations and highlights a walkthrough step's lines.
  - `selection-action.ts` is the menu; `editor-notice.ts` the note shown when the tab can't open by itself.
  - `editor-zoom.ts` handles the editor's zoom.
  - `change-highlight/` marks the lines changed since the last commit and steps through them.
- **`src/panel/`:** the Code Explainer tab.
  - `main.ts` follows the focused workspace and draws its conversation.
  - `explain-pane.ts` and `answer-markdown.ts` render the conversation.
  - `walkthrough.ts` and `mermaid-runtime.ts` draw the interactive flowchart.
- **`src/models/`:** `protocol.ts`, the types of the messages between the editor, the tab and the worker.
- **`src/shared/`:** Monaco setup, Godot grammars, zoom and colors used by both, and `constants.mjs`: the fixed values more than one file uses, and the zoom's. `change-highlight/` holds the line diff behind the change marks, which the worker uses too.
- **`src/explain-modes.mjs`:** the instructions for each of the four actions, in one place.
- **`worker/`:**
  - `main.mjs` handles conversations and finds the file by its content, since Orca doesn't give plugins the path.
  - `orca-cli.mjs` runs Orca's CLI to show the tab.
  - `agent-cli.mjs` starts the CLIs with their tools turned off.
  - `workspace-mcp.mjs` and `project-reader.mjs` are the read-only file access.
  - `project-context.mjs` loads `CLAUDE.md` / `AGENTS.md`.
- **`vendor/orca/`:** a few MIT-licensed Orca source files reused as-is (language grammars, TextMate highlighter, Mermaid config, zoom steps). See `NOTICE.md`.

## Develop

```sh
npm install
npm run build        # bundles dist/ (npm run watch for unminified rebuilds)
npm run types        # writes Orca's plugin typings into .orca/
npm run typecheck
npm test             # file lookup, the tab's worker requests, and the Orca CLI helper (with a fake orca)
orca plugin dev load .   # loads this folder into Orca; rebuilds apply on their own
npm run reinstall    # builds and installs this folder as the copy Orca runs
```

## License

MIT, see `LICENSE`. This repository also includes MIT-licensed code from Orca and the Godot VS Code plugin, and bundles open-source npm packages. See `NOTICE.md`.

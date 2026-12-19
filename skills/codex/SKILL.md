---
name: codex
description: Point-to-point headless delegation to OpenAI Codex (`codex`) via cospan ($cospan:codex). Delegate code review, second-opinion debugging, repository research, scoped implementation tasks, reference-based creative exploration, or (only when explicitly requested via Codex) raster image generation/editing to OpenAI Codex CLI. Model shortcuts include `sol`, `terra`, `astra`, `luna`. Use when you need explicit model/effort selection or an isolated detached cospan session.
---

# $cospan:codex — Delegate to OpenAI Codex (`codex`)

`$cospan:codex` is a **persona-free** point-to-point delegation primitive. State the concrete task directly in `prompt`, and select `readonly: true` (research/review/verification) vs `readonly: false` (default writable workspace edits). Use `restricted: true` to ensure OS sandboxing even on older installations.

**Engineering Track (default).** For routine tasks, AGY sets file scope, acceptance commands and visual polish. For complex work, compare designs before choosing the architecture.

**Creative / High-Ceiling Exploration Track.** For 3D modeling, visual reconstruction, simulations or prototypes, start with `send --restricted --creative` (alias `--goal-only`, incompatible with `--raw`). After the user approves a design from a read-only review, branch to implement or render it with `node "<skill-dir>/../../bin/cospan.mjs" fork --id <job-id> --writable --restricted --creative --prompt "<user prompt>"`. Pass the user’s prompt verbatim (use `--prompt-file` for multiline input), including their intent, end goal and acceptance criteria. Add only original references and objective environment facts. Never prescribe architecture, file structure or steps. Let Astra render, compare against the originals with `view_image` and iterate until the result meets the criteria.

**Both tracks.** AGY MUST attach each original file via `--image <path>` for reference images, photos, screenshots or mockups on `send`, `continue`, `fork` or `ask`. Never replace an image with text. Reattach the originals needed for each new turn.

**Show the evidence.** AGY MUST open and inspect the actual renders, screenshots, charts, UI previews and design comparisons (e.g. with `read_file`). Show the user key renders and Astra’s core trade-offs directly. A text-only summary loses evidence.

**Design first.** For complex architecture, concurrency, algorithms, 3D or physics simulations and deep refactors, first ask Astra to inspect the codebase and propose designs with trade-offs (`send --readonly --restricted --to codex --model astra`). Use Sol instead under the `eco` profile. AGY must leave the architecture open. Ask the reviewer to identify constraints, challenge assumptions and explain how to test each design before choosing one. Once aligned with the user, implement in that exact warm session with `continue --id <job-id> --writable --restricted` or `fork` competing designs. Read-only access persists until explicitly changed with `--writable`.

**Never invoke raw `codex exec` directly** or through shell scripts, helper wrappers, heredocs, or subprocess calls, even if earlier messages did so. This bypasses Cospan’s sandbox settings, startup gate, job tracking, and default `agy-codex stats` reporting. Route every headless Codex invocation through `cospan` (`send`, `continue`, `fork`, `ask`, or `flow`).

**Codex quota.** Run `node "<skill-dir>/../../bin/agy-codex.mjs" quota --json` (read-only, zero model tokens) when asked about remaining usage, reset times or reset credits (重置卡), and before non-trivial batches, multi-job runs, or `flagship`/`astra` bursts at `max` or `ultra`. Check `source`, `advisory`, `pacing`, and `autopilot`. Offline snapshots may be stale and cannot show reset credits. AGY usage is cached locally for up to 10 minutes.

- When the active profile uses `autopilot.balance`, compare weekly local Codex (ChatGPT subscription) and AGY Gemini headroom, giving tight 5h limits priority. Never invoke or switch to AGY’s internal Claude (`3p`) quota without explicit user declaration. Pass `--agy-group 3p` only when the user explicitly opts into using AGY Claude.
- For `conserve_both`, pause fan-out and ask whether to wait for a reset or narrow the task. In `single_side`, use Codex pacing alone.
- `surplus` / `abundant` (low burn pace, near reset, or a credit expiring within 48h): profile defaults or higher effort for hard tasks are fine while quota is available. Flag expiring credits.
- `tight` calls for `workhorse` (`sol`) with `low` or `medium` effort. Prioritize high-stakes audits and stuck loops.
- `exhausted` always takes priority. Pause Codex dispatch and report the reset time and whether reset credits are available. **Never automatically consume or redeem a reset credit.**

**Headless time limits.** Budget 30–60m for routine `cospan send` jobs (default 60m, hard ceiling 120m). Cap automatic effort at `high` for audits/verification and `max` for complex builds. **Never auto-dispatch `--effort ultra`** (it spawns extra subagents without raising single-model reasoning quality; use `ultra` only when the user explicitly asks for it). **NEVER pass `--effort persistent` for routine jobs.** Only when the user explicitly requests long-running persistent exploration on a supported Codex model may AGY use `--effort persistent --timeout 4h` (default 4h, maximum 12h). Opt in explicitly on each `send`, `continue` or `fork`. Creative mode alone does not extend the timeout.

**Sandbox grants.** Keep `--restricted`. For authorized writes outside the workspace, repeat `--add-dir <dir>` on a writable `send`. Start a new `send` to add directories later. For approved network access, use `--allow-network` on a writable `send`, `continue` or `fork`. Neither grant works with `--readonly`. Codex `ask` is always read-only and accepts `--image` but rejects both `--add-dir` and `--allow-network`.

**Parallel alternatives.** For Best-of-N, use `cospan fork` for each design from one finished Codex review. Pass `--id <job-id> --writable --restricted --worktree` and a prompt per branch. Use `--wait` on Windows. Each child reuses warm context in a new thread. Cache reuse varies. Use its own job ID for follow-ups. On writable `send`, `continue` or `fork` in a Git repository, `--worktree` isolates edits in a Codex-managed Git worktree. Review each diff and run tests there.

**Guardian.** If `approval_policy="never"` would block Blender, GPU tools or Playwright, use `--approve-for-me` only on an initial writable Codex `send`. Guardian automatically reviews requests within `workspace-write` and may deny them. It forces restricted mode and conflicts with `--unrestricted`. A `restart` replays the original Guardian setting. A `continue` or `fork` cannot request Guardian.

**Choose the host.** Stay in Antigravity + Cospan for cross-ecosystem or personal tools, parallel fan-out, adversarial cross-review and quota or stats tracking. Proactively recommend the native Codex App or `codex` TUI for a single visual, 3D or game project needing real-time mid-turn steering, native `computer_use` or GPU GUI interaction, or multi-hour `persistent` runs. Offer to gather context and assets in a Codex session and hand it over via `codex resume <id>`.

**Interactive handoff.** Once a session ID appears, the user can click “Copy codex resume” in the sidebar even while the job runs. To avoid concurrent writes, wait for the job to finish or pause, or run `cospan cancel <job-id>` and wait for it to stop before running `codex resume <id>` in a terminal. Find the same `resume_command` in `cospan status <job-id> --json` or `observe`.

**Long `ultra` reports.** For an audit or blueprint, ask for an executive summary and a P0/P1 table first. With `--readonly --restricted`, Codex cannot write workspace files. Have it return the full report after the summary. Cospan saves the reply in `~/.cospan/trajectories/.../jobs/<id>.result.md` (see `result_file` in `status <id>`). Capture long wait output outside the host context, or request concise structured findings if capture is unavailable. For a writable blueprint, tell Codex to save the full report in a specified scratch file and print only the summary. Limit stdout relayed to the host to <= 2 KB total, including the executive summary, P0/P1 table and full report path. Pass that path to downstream workers so they read the report directly from disk.

**Codex speed override.** Only on explicit user request, set `--service-tier fast|standard|inherit` (MCP `service_tier`) for one `send`, `ask`, `continue`, `fork` or `restart`. Omit it or use `inherit` to keep native settings. Overrides never carry over to another turn or change the model or effort. `--service-tier standard` sends `service_tier="default"`. On older Codex CLIs that only accept `fast|flex`, omit the option or use `inherit`.

## 1. Preferred Path: Bundled `cospan` MCP Tools

Always prefer the bundled `cospan` MCP tools over raw shell command calls—they run outside host command sandboxing and block cleanly inside a single tool call without polling overhead:

1. **Dispatch (`cospan_send`):**
   Call MCP tool `cospan_send` with:
   - `cwd`: **required** absolute path of your current repository/workspace
   - `to`: `"codex"`
   - `prompt`: your task instructions
   - `readonly`: `true` for read-only inspection/review, `false` (default) when file edits are allowed
   - Use `restricted: true`. Optional fields include `model`, `effort`, `raw` and `timeout` (for example, `"60m"`).
   - Pass originals as `images: ["a.png", "b.png"]` on `cospan_send`, `cospan_continue`, `cospan_fork` or `cospan_ask`. For creative work, set `creative: true` on `cospan_send` or `cospan_fork`.
   - For Guardian, use `approve_for_me: true` on a writable `cospan_send` only. Use `worktree: true` to isolate writable Codex sends, continuations and forks in Git.
   - `readonly: true` enforces `restricted: true`. For approved writable jobs, use `add_dirs` only on `cospan_send` and `allow_network: true` only on `cospan_send`, `cospan_continue` or `cospan_fork`. `cospan_ask` is always read-only and rejects both grants. Omit `images` and `add_dirs` when unused. Each must contain at least one nonblank path when supplied.
   - **Models & effort (verbatim shortcut contract)**: pass user model shortcuts **verbatim** to `model` / `--model` (`sol`, `terra`, `astra`, `luna`), pass explicit full model IDs or `<provider>/<model>` verbatim when specified, or omit `model` / `--model` when unspecified so `cospan` uses effective target defaults (`~/.cospan/config.json` and `<workspace>/.cospan/config.json` defaults; pass `inherit` to defer to Codex CLI settings). **Never guess or expand version numbers (such as `gpt-6.0-*`) or append effort suffixes (such as `-medium`) on the host side**—always pass reasoning effort separately via `effort` / `--effort` (supported `--effort`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` (use `persistent` only with a model that supports it, such as `astra`)) and let `cospan` resolve shortcuts deterministically at runtime. Semantic capability roles (`flagship`, `workhorse`, `light`), unpinned GPT shortcuts, and additional effort levels follow Codex’s local `models_cache.json`. Check `node "<skill-dir>/../../bin/cospan.mjs" --help` for the current effort list.

2. **Collect (`cospan_wait`):**
   Call MCP tool `cospan_wait` with `{ "cwd": "<workspace>", "id": "<job_id>", "timeout": "20m" }` (or `{ "cwd": "<workspace>", "ids": ["<id1>", "<id2>"], "timeout": "20m" }` for batch WaitAll).
   - `cospan_wait` blocks quietly until the detached worker(s) finish and returns `status` + full deliverable outputs in one shot.
   - **Batch vs. separate `cospan_wait`:** pass `ids: [id1, id2, ...]` when the next step needs all parallel outputs together (e.g., merging multi-module reviews or validating parallel subtasks together)—wakes the host only once. Issue separate `cospan_wait` calls when parallel jobs are independent with uneven runtimes (e.g., 2 min vs. 15 min) and you want to act on whichever finishes first.
   - If `exit_code === 2` (`status === "running"`), call `cospan_wait` again (batch timeout returns bounded <= 8 KiB JSON without duplicating completed bodies).
   - If `exit_code === 5` (`status === "attention"`), ask the user before calling `cospan_continue`.

3. **Follow-up / Peek / Fast Q&A:**
   - Multi-turn continuation in the same codex session: `cospan_continue` (`cwd`, `id` or `last: true`, `prompt` with only the delta instruction) -> then `cospan_wait` on the new job ID. Use `continue` for 1–2 tight same-scope turns (e.g. review → implement); start a fresh `send` for new waves or when a parent session already ran ~20+ commands. Keep briefs concise (< ~2 KB target) with exact file paths and exact test command (including interpreter/venv path).
   - For an independent branch, call `cospan_fork` with `cwd`, `job_id` and `prompt`. Use `last: true` with optional `target: "codex"` only outside parallel runs. Collect each child with `cospan_wait`. After user agreement, pass `writable: true` and `restricted: true` on `cospan_continue` or `cospan_fork` to implement from a read-only review. For a creative implementation or render, also set `creative: true` on `cospan_fork`.
   - Mid-flight bounded snapshot (<= 8 KiB JSON with `phase` and `touched_files`): `cospan_observe` (`cwd`, `id`).
   - Fast zero-tool foreground Q&A: `cospan_ask` (`cwd`, `to: "codex"`, `prompt`).
   - Cancel: `cospan_cancel` (`cwd`, `id`).

4. **Result Handling & Evidence Boundaries:**
   - Preserve codex's `file:line` citations, observed facts vs inferences, and severity ordering verbatim.
   - Never mask a failed or incomplete delegation with a silent host-side substitute—surface the delegation failure first.
   - When `readonly: true` was used for a review, present the findings before auto-applying controversial edits if the user only asked for a review.

## 2. CLI Fallback (only if `cospan` MCP server is unavailable)

Run from your workspace with the Codex sandbox enabled.

```bash
node "<skill-dir>/../../bin/cospan.mjs" send --to codex --restricted [--readonly] --prompt "<task>"
node "<skill-dir>/../../bin/cospan.mjs" wait <job-id...> --timeout 10m
```

## 3. Raster Image Generation & Editing (Non-Codex Hosts, Explicit Opt-In)

- **Only when running in a non-Codex host (such as Claude Code or DeepSeek Harness) and the user explicitly asks to generate or edit an image via Codex**: read `<skill-dir>/references/draw.md` (`references/draw.md` in this skill's directory) before dispatching. Inside Codex itself, use `$imagegen` directly instead of delegating.

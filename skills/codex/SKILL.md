---
name: codex
description: Point-to-point headless delegation to OpenAI Codex (`codex`) via cospan ($cospan:codex). Delegate code review, second-opinion debugging, repository research, scoped implementation tasks, or (only when explicitly requested via Codex) raster image generation/editing to OpenAI Codex CLI. Model shortcuts include `sol`, `terra`, `astra`, `luna`. Use when you need explicit model/effort selection or an isolated detached cospan session.
---

# $cospan:codex — Delegate to OpenAI Codex (`codex`)

`$cospan:codex` is a **persona-free** point-to-point delegation primitive. State the concrete task directly in `prompt`, and select `readonly: true` (research/review/verification) vs `readonly: false` (default writable workspace edits). Runs `unrestricted` by default unless `restricted: true` or `config.json` opts into OS sandboxing.

**Never invoke raw `codex exec` directly** or through shell scripts, helper wrappers, heredocs, or subprocess calls, even if earlier messages did so. This bypasses Cospan’s sandbox settings, startup gate, job tracking, and default `agy-codex stats` reporting. Route every headless Codex invocation through `cospan` (`send`, `ask`, or `flow`).

**Codex quota.** Run `node "<skill-dir>/../../bin/agy-codex.mjs" quota --json` (read-only, zero model tokens) when asked about remaining usage, reset times or reset credits (重置卡), and before heavy multi-job runs or `astra` bursts at `max` or `ultra`. Check `source` and `advisory`. Offline snapshots may be stale and cannot show reset credits.

- `abundant`, a reset soon or a credit expiring within 48h allows profile defaults or higher effort for hard tasks while quota is available. Flag expiring credits.
- `tight` calls for `sol` with `low` or `medium` effort. Reserve Codex for high-stakes audits and stuck loops.
- `exhausted` always takes priority. Pause Codex dispatch and report the reset time and whether reset credits are available. **Never automatically consume or redeem a reset credit.**

**Headless time limits.** Budget 30–60m for routine `cospan send` jobs (default 60m, hard ceiling 120m). Cap effort at `max` for complex builds or `ultra` for large audits. **NEVER pass `--effort persistent` for routine jobs.** It targets long autonomous runs (up to 24h) that can outlast the job timeout.

**Long `ultra` reports.** For an audit or blueprint, ask for an executive summary and a P0/P1 table first. With `--readonly --restricted`, Codex cannot write workspace files. Have it return the full report after the summary. Cospan saves the reply in `~/.cospan/trajectories/.../jobs/<id>.result.md` (see `result_file` in `status <id>`). Capture long wait output outside the host context, or request concise structured findings if capture is unavailable. For a writable blueprint, tell Codex to save the full report in a specified scratch file and print only the summary. Limit stdout relayed to the host to <= 2 KB total, including the executive summary, P0/P1 table and full report path. Pass that path to downstream workers so they read the report directly from disk.

## 1. Preferred Path: Bundled `cospan` MCP Tools

Always prefer the bundled `cospan` MCP tools over raw shell command calls—they run outside host command sandboxing and block cleanly inside a single tool call without polling overhead:

1. **Dispatch (`cospan_send`):**
   Call MCP tool `cospan_send` with:
   - `cwd`: **required** absolute path of your current repository/workspace
   - `to`: `"codex"`
   - `prompt`: your task instructions
   - `readonly`: `true` for read-only inspection/review, `false` (default) when file edits are allowed
   - `restricted` *(optional)*: `true` to opt into strict OS sandboxing (defaults to `unrestricted`)
   - `model` *(optional)* / `effort` *(optional)* / `raw` *(optional)* / `timeout` *(optional, e.g. `"60m"`)*
   - **Models & effort (verbatim shortcut contract)**: pass user model shortcuts **verbatim** to `model` / `--model` (`sol`, `terra`, `astra`, `luna`), pass explicit full model IDs or `<provider>/<model>` verbatim when specified, or omit `model` / `--model` when unspecified so `cospan` uses effective target defaults (`~/.cospan/config.json` and `<workspace>/.cospan/config.json` defaults; pass `inherit` to defer to Codex CLI settings). **Never guess or expand version numbers (such as `gpt-6.0-*`) or append effort suffixes (such as `-medium`) on the host side**—always pass reasoning effort separately via `effort` / `--effort` (supported `--effort`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` (use `persistent` only with a model that supports it, such as `astra`)) and let `cospan` resolve shortcuts deterministically at runtime. Unpinned GPT shortcuts and additional effort levels follow Codex’s local `models_cache.json`. Check `node "<skill-dir>/../../bin/cospan.mjs" --help` for the current effort list.

2. **Collect (`cospan_wait`):**
   Call MCP tool `cospan_wait` with `{ "cwd": "<workspace>", "id": "<job_id>", "timeout": "20m" }` (or `{ "cwd": "<workspace>", "ids": ["<id1>", "<id2>"], "timeout": "20m" }` for batch WaitAll).
   - `cospan_wait` blocks quietly until the detached worker(s) finish and returns `status` + full deliverable outputs in one shot.
   - **Batch vs. separate `cospan_wait`:** pass `ids: [id1, id2, ...]` when the next step needs all parallel outputs together (e.g., merging multi-module reviews or validating parallel subtasks together)—wakes the host only once. Issue separate `cospan_wait` calls when parallel jobs are independent with uneven runtimes (e.g., 2 min vs. 15 min) and you want to act on whichever finishes first.
   - If `exit_code === 2` (`status === "running"`), call `cospan_wait` again (batch timeout returns bounded <= 8 KiB JSON without duplicating completed bodies).
   - If `exit_code === 5` (`status === "attention"`), ask the user before calling `cospan_continue`.

3. **Follow-up / Peek / Fast Q&A:**
   - Multi-turn continuation in the same codex session: `cospan_continue` (`cwd`, `id` or `last: true`, `prompt` with only the delta instruction) -> then `cospan_wait` on the new job ID.
   - Mid-flight bounded snapshot (<= 8 KiB JSON with `phase` and `touched_files`): `cospan_observe` (`cwd`, `id`).
   - Fast zero-tool foreground Q&A: `cospan_ask` (`cwd`, `to: "codex"`, `prompt`).
   - Cancel: `cospan_cancel` (`cwd`, `id`).

4. **Result Handling & Evidence Boundaries:**
   - Preserve codex's `file:line` citations, observed facts vs inferences, and severity ordering verbatim.
   - Never mask a failed or incomplete delegation with a silent host-side substitute—surface the delegation failure first.
   - When `readonly: true` was used for a review, present the findings before auto-applying controversial edits if the user only asked for a review.

## 2. CLI Fallback (only if `cospan` MCP server is unavailable)

Run unsandboxed in your workspace directory:
```bash
node "<skill-dir>/../../bin/cospan.mjs" send --to codex [--readonly] --prompt "<task>"
node "<skill-dir>/../../bin/cospan.mjs" wait <job-id...> --timeout 10m
```

## 3. Raster Image Generation & Editing (Non-Codex Hosts, Explicit Opt-In)

- **Only when running in a non-Codex host (such as Claude Code or DeepSeek Harness) and the user explicitly asks to generate or edit an image via Codex**: read `<skill-dir>/references/draw.md` (`references/draw.md` in this skill's directory) before dispatching. Inside Codex itself, use `$imagegen` directly instead of delegating.

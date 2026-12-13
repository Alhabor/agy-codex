---
name: jobs
description: Internal lifecycle reference for cospan detached jobs inside Codex.
user-invocable: false
---

# cospan:jobs (Codex Host Protocol)

Use the `cospan` MCP tools with `cwd` set to your active workspace root (state & trajectories live under `~/.cospan/trajectories/`):
- `cospan_wait` — block cleanly on a single `id` or batch WaitAll `ids: [...]` (batch when all parallel outputs are needed together; separate calls when runtimes are uneven and you want to act on whichever finishes first).
- `cospan_observe` — bounded <= 8 KiB JSON progress snapshot without reading the full result body.
- `cospan_continue` — resume a thread by `id` or `last: true`. Inspect partial edits before continuing. Use `worktree: true` only for a fresh checkout.
- `cospan_fork` — branch a finished Codex `job_id` into a new thread. Use `worktree: true` to isolate writable alternatives.
- `cospan_restart` — replay a job by `id` with its saved prompt and grants. Read-only Codex jobs stay restricted. Managed worktrees start fresh.
- `cospan_result` — read the stored output of a finished `job_id`.
- `cospan_cancel` — cancel a running `job_id`.
- `cospan_status` — list recorded jobs for `cwd`.
- `cospan_flow` — launch, list, or inspect traces of programmable cross-harness workflows.

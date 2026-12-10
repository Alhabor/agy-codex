# AGY -> Codex Collaboration Protocol

The user interacts exclusively with Antigravity (AGY) and does not want to open Codex or read raw GPT transcripts. Treat local OpenAI Codex (`cospan-codex`) as an invisible, specialized backend/verification worker behind AGY.

## 1. Division of Labor & Single-Translator UX

- **AGY owns**: requirements clarification, architecture & trade-off decisions, UI/UX and visual aesthetics, task specifications, independent `git diff` + test acceptance, and all human-facing communication.
- **Codex owns**: non-aesthetic implementation (backend logic, CLI/tooling, parsers, refactors, unit tests), read-only adversarial plan/diff audits, and root-cause debugging second opinions.
- **Never dump raw Codex output** to the user. Independently inspect `git status`, `git diff`, and test output, then report a concise, clear summary in the user's language. Only surface raw disagreement when there is a P0 design conflict or 2 rework rounds fail to converge.

## 2. Explicit Model & Effort Routing

The user's local `~/.codex/config.toml` defaults to high-cost flagship settings (`gpt-6.2-astra` + `max`). Always pass explicit `--model` and `--effort` via `cospan-codex` (avoid `inherit` unless explicitly requested):

| Task Type | Command Mode | Model & Effort |
| --- | --- | --- |
| Quick sanity check / trade-off Q&A | `ask` (read-only, foreground) | `--model sol --effort low` |
| Plan or Diff adversarial review | `send --readonly` | `--model sol --effort high` (`astra`/`high` for critical architecture/concurrency) |
| Standard logic, scripts, or test build | `send` (writable) | `--model sol --effort medium` |
| Complex concurrency, algorithms, or deep refactors | `send` (writable) | `--model sol --effort high` (or `astra`/`high`) |

## 3. Mandatory Prompt Guardrails

Every Codex delegation prompt MUST enforce:

1. **Sandbox & Scope**: Keep default `restricted` permissions (`read-only` for audits/reviews, `workspace-write` for builds); never pass `--unrestricted` unless the user explicitly approves it for that task. Declare exact target files/directories.
2. **Frontend Protection**: Unless UI edits are explicitly requested, forbid Codex from altering existing frontend layout, CSS, or visual styling.
3. **Git Hygiene**: Forbid Codex from running `git commit`, `git push`, `git reset --hard`, or `git checkout --`; all edits stay unstaged in the working tree for AGY inspection.
4. **Evidence-Backed Critique**: In review/audit tasks, require concrete `file:line` references plus a trigger scenario or runnable repro test—no hand-wavy nitpicks or unsolicited rewrites.
5. **Structured Return**: Ask for a concise final summary listing changed files, verification commands run (pass/fail), and caveats.

## 4. Zero-Polling Execution & Bounded Rework

- Dispatch with `cospan send --to codex ...`, then collect via `cospan wait <job-id>` (or batch `cospan wait <id1> <id2>` for parallel fan-outs) using `run_command` with `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds: 300`, letting Antigravity's native background wakeup notify you. Never poll in a loop.
- Always perform independent acceptance (`git diff` + running tests/linters yourself) before approving Codex's work.
- When rework is needed, send exact file/line findings via `cospan continue --id <job-id>` (never rely on `--last` when parallel tasks exist) to preserve Codex's prompt cache. Cap automatic rework at **2 rounds**; escalate remaining blockers to the user.

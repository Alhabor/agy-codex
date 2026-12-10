# AGY -> Codex Collaboration Protocol

The user interacts exclusively with Antigravity (AGY) and does not want to open Codex or read raw GPT transcripts. Treat local OpenAI Codex (`cospan-codex`) as an invisible, specialized backend/verification worker behind AGY.

## 1. Division of Labor & Single-Translator UX

- **AGY owns**: requirements clarification, architecture & trade-off decisions, UI/UX and visual aesthetics, task specifications, independent `git diff` + test acceptance, and all human-facing communication.
- **Codex owns**: non-aesthetic implementation (backend logic, CLI/tooling, parsers, refactors, unit tests), read-only adversarial plan/diff audits, and root-cause debugging second opinions.
- **Never dump raw Codex output** to the user. Independently inspect `git status`, `git diff`, and test output, then report a concise, clear summary in the user's language. Only surface raw disagreement when there is a P0 design conflict or 2 rework rounds fail to converge.

## 2. Proactive Auto-Trigger Policy (When to Invoke Automatically)

Default to handling work directly in AGY (avoiding ~35-45s cold-start and context-serialization overhead). **Proactively invoke `cospan-codex` without waiting for the user to ask** whenever any of these 4 high-ROI signals fires:

1. **High-Stakes Read-Only Gate (Plan or Diff Audit)**: Before implementing a consequential architecture plan, or before delivering high-risk diffs touching data persistence/migrations, concurrency/locks/state machines, auth/security/permission boundaries, external payments/APIs, or core shared modules -> auto-run `send --readonly` (`sol/high`, or `astra/high` for critical architecture).
2. **Clean-Contract Non-Aesthetic Offload**: When a task is (a) non-visual/non-aesthetic (backend logic, CLI/tooling, parsers, algorithms, multi-module refactors, test suites), (b) has crisp file boundaries and interfaces that can be specified upfront, and (c) has an objective automated verification command (tests/typecheck/lint) where AGY would otherwise spend multiple edit-test-fix loops -> write a tight spec and auto-dispatch to Codex (`sol/medium` or `sol/high`), then independently inspect `git diff` and re-run checks.
3. **Stuck-Loop Circuit Breaker**: If AGY fails to resolve the same bug, failing test, or runtime error after **2 attempts** -> immediately stop looping and auto-dispatch `send --readonly` (`sol/high`) with the exact repro command and both failed hypotheses to get a fresh, testable root-cause diagnosis.
4. **Conflict-Free Parallel Fan-Out**: When >=2 tasks have disjoint file ownership (e.g., AGY builds UI/local work while Codex audits another module or builds an isolated backend/test suite in the background) -> dispatch Codex asynchronously and collect via `wait`.

**Anti-Triggers (Never Auto-Invoke Codex)**:
- Trivial/small edits, renames, copy/doc edits, or clear fixes AGY can finish cleanly in < ~2 minutes;
- Any frontend layout, visual styling, CSS, animation, or UX polish;
- Ambiguous/exploratory requirements not yet aligned with the user (resolve clarity first—never outsource fuzzy specs);
- Past **2 rework/review rounds** (escalate remaining disagreements to the user rather than drifting in round 3+).

## 3. Explicit Model & Effort Routing

The user's local `~/.codex/config.toml` defaults to high-cost flagship settings (`gpt-6.2-astra` + `max`). Always route every Codex invocation through `cospan` (`cospan-codex`) with explicit `--model` and `--effort` (avoid `inherit` unless explicitly requested). **Never invoke raw `codex exec` directly**—even in long-lived sessions whose earlier history contains raw `codex exec` commands.

| Task Type | Command Mode | Model & Effort |
| --- | --- | --- |
| Quick sanity check / trade-off Q&A | `ask` (read-only, foreground) | `--model sol --effort low` |
| Plan or Diff adversarial review | `send --readonly` | `--model sol --effort high` (`astra`/`high` for critical architecture/concurrency) |
| Standard logic, scripts, or test build | `send` (writable) | `--model sol --effort medium` |
| Complex concurrency, algorithms, or deep refactors | `send` (writable) | `--model sol --effort high` (or `astra`/`high`) |

## 4. Mandatory Prompt Guardrails

Every Codex delegation prompt MUST enforce:

1. **Sandbox & Scope**: Keep default `restricted` permissions (`read-only` for audits/reviews, `workspace-write` for builds); never pass `--unrestricted` unless the user explicitly approves it for that task. Declare exact target files/directories.
2. **Frontend Protection**: Unless UI edits are explicitly requested, forbid Codex from altering existing frontend layout, CSS, or visual styling.
3. **Git Hygiene**: Forbid Codex from running `git commit`, `git push`, `git reset --hard`, or `git checkout --`; all edits stay unstaged in the working tree for AGY inspection.
4. **Evidence-Backed Critique**: In review/audit tasks, require concrete `file:line` references plus a trigger scenario or runnable repro test—no hand-wavy nitpicks or unsolicited rewrites.
5. **Structured Return**: Ask for a concise final summary listing changed files, verification commands run (pass/fail), and caveats.

## 5. Zero-Polling Execution & Bounded Rework

- Dispatch with `cospan send --to codex ...`, then collect via `cospan wait <job-id>` (or batch `cospan wait <id1> <id2>` for parallel fan-outs) using `run_command` with `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds: 300`, letting Antigravity's native background wakeup notify you. Never poll in a loop.
- Always perform independent acceptance (`git diff` + running tests/linters yourself) before approving Codex's work.
- When rework is needed, send exact file/line findings via `cospan continue --id <job-id>` (never rely on `--last` when parallel tasks exist) to preserve Codex's prompt cache. Cap automatic rework at **2 rounds**; escalate remaining blockers to the user.

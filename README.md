# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md"><strong>English</strong></a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p>
  <a href="#quick-start-no-coding-needed">Quick Start (Beginner)</a> ·
  <a href="#for-engineers-architecture--safety">For Engineers</a> ·
  <a href="#cli-reference">CLI Reference</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**Give Antigravity (Gemini) an invisible OpenAI Codex (GPT) partner—so you get stronger code, automatic double-checking, and fewer stuck bugs without ever leaving Antigravity.**

Think of it as a two-person dream team: **you only chat with Antigravity**, just like usual. Antigravity handles your ideas, design, and UI. Whenever a task needs heavy backend logic, a strict second opinion, or gets stuck on a stubborn bug, Antigravity quietly asks local **OpenAI Codex** in the background, verifies the result, and reports back to you in plain language.

- **New to coding / just want better results?** → Follow [30-Second Start](#quick-start-no-coding-needed) below—just paste one message into Antigravity.
- **Experienced engineer who doesn't want to reinvent the wheel?** → Jump straight to [For Engineers: Architecture & Safety](#for-engineers-architecture--safety) and [CLI Reference](#cli-reference).

> **Built on [keli-wen/cospan](https://github.com/keli-wen/cospan) (MIT).**
>
> `agy-codex` keeps a minimal diff on top of Cospan's async orchestration engine and sidebar UI, tailored specifically for the **Antigravity → Codex** single-translator workflow.

---

## Quick Start (No Coding Needed)

### What you need first

1. **Antigravity (`agy`)** — desktop app recommended (the live progress sidebar works in Antigravity Desktop App; terminal CLI also works without the GUI panel).
2. **OpenAI Codex CLI (`codex`)** — works with a **ChatGPT Plus / Pro subscription** (`codex login`) **or** an **OpenAI API key / custom proxy**. Not installed yet? You can install it with `npm install -g @openai/codex` (or `brew install --cask codex`), or simply paste the message below and Antigravity will tell you exactly what's missing.
3. **Node.js `>= 20.6` and `git`** — standard free tools; zero extra packages to download.

### Step 1: Paste this one message into Antigravity

Copy and send this directly in Antigravity—it checks your machine, installs everything safely, verifies that Codex works, and guides you if anything is missing:

```text
Read the raw text of https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md
(use curl -fsSL on macOS/Linux, curl.exe -fsSL on Windows PowerShell; if raw.githubusercontent.com is blocked,
git clone https://github.com/Alhabor/agy-codex.git and read its local docs/INSTALL_FOR_AGENTS.md)
and follow it to install and verify agy-codex for Antigravity. Respond in my language.
```

> [!NOTE]
> **Do not paste this GitHub URL into Antigravity's built-in plugin installer.** Use the message above (or the manual terminal install below) so the Codex-only skills, automatic collaboration rule, and sidebar are generated properly.

### Step 2: Reload or restart Antigravity

Restart Antigravity once so the new collaboration rules and the **Cospan** progress sidebar take effect.

### Step 3: Use it naturally (no terminal commands needed)

Just chat with Antigravity like you always do! When a task benefits from Codex, Antigravity calls it automatically in the background (you can peek at the **Cospan** sidebar in Antigravity Desktop App anytime).

You can also just **tell Antigravity in plain words**:

- _"Switch agy-codex to eco profile"_ — save quota (recommended for ChatGPT Plus users)
- _"How much Codex quota do I have left, when does it reset, and do I have any reset credits?"_ — runs `agy-codex quota`
- _"Show my agy-codex stats for the last 7 days"_ — see how often Codex helped you and check quota hygiene
- _"Update agy-codex"_ — runs `agy-codex upgrade` and reapplies your saved settings
- _"Uninstall agy-codex"_ — remove it cleanly anytime

Codex's local `models_cache.json` keeps automatic GPT model selection and supported reasoning levels current without manual config edits. Custom model pins stay in effect.

<details>
<summary><strong>Prefer manual terminal install? (macOS / Linux / Windows)</strong></summary>

**macOS / Linux (bash / zsh):**

```bash
REPO="$HOME/.agy-codex/repo"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only; else git clone https://github.com/Alhabor/agy-codex.git "$REPO"; fi && \
  node "$REPO/bin/agy-codex.mjs" install
```

**Windows (PowerShell):**

```powershell
$Repo = "$HOME\.agy-codex\repo"
if (Test-Path "$Repo\.git") { git -C $Repo pull --ff-only } else { git clone https://github.com/Alhabor/agy-codex.git $Repo }
if ($LASTEXITCODE -eq 0) { node "$Repo\bin\agy-codex.mjs" install }
```

Verify anytime (0 tokens):

```bash
# macOS / Linux (when ~/.local/bin is on PATH)
agy-codex doctor --check --offline

# Windows (PowerShell) or any shell without PATH shims
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

</details>

---

## What Changes After Installing?

| Situation                                         | Before (Antigravity alone)           | After (`agy-codex`)                                                                                          |
| ------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| **Quick edits, docs, UI & visual design**         | Fast & aesthetic                     | Antigravity handles visual design. Codex can fix interaction logic while preserving the existing appearance. |
| **Heavy backend logic, scripts & tests**          | Multiple slow edit-test loops        | Antigravity scopes the work, delegates the build to Codex, then reviews the diff and test results            |
| **Risky plans & changes (auth, DB, concurrency)** | Single-model blind spots             | Antigravity automatically runs a read-only sandboxed Codex review to catch real bugs before shipping         |
| **Stuck on the same bug twice**                   | Easy to loop on the same wrong guess | After 2 failed attempts, Antigravity automatically asks Codex for a fresh root-cause diagnosis               |
| **Independent tasks (e.g. UI + backend)**         | Sequential                           | Antigravity works on UI locally while Codex builds/audits the backend in parallel                            |

<a id="choose-a-profile-eco--balanced--thorough"></a>

### Choose a Profile (`auto` / `eco` / `balanced` / `thorough` / `astra`)

Switch anytime without reinstalling (`agy-codex profile eco` or just ask Antigravity):

| Profile                | Best For                                                                                                                                                 | Quick Q&A (`ask`)  | Read-Only Audit (`--readonly --restricted`)                  | Standard Build / Tests                                           | Complex Logic / Concurrency                          |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------- |
| **`auto`** _(default)_ | **Hands-off dual-engine autopilot** (flagship-first with effort scaling + auto `workhorse` step-down; ask first-time Plus users whether to choose `eco`) | `flagship` / `low` | `flagship` / `high` (`workhorse` / `medium` in `tight`)      | AGY for mechanical edits, `flagship` / `medium` for tricky logic | `flagship` / `high` (up to `max` when pacing allows) |
| **`eco`**              | **ChatGPT Plus** / quota-conscious / no `astra` access                                                                                                   | `sol` / `low`      | `sol` / `medium` (`sol` / `high` for critical security/data) | `sol` / `low` or `medium`                                        | `sol` / `high`                                       |
| **`balanced`**         | **Everyday development** (static Sol-first quality-to-cost ratio)                                                                                        | `sol` / `low`      | `sol` / `high` (`astra` / `high` for critical architecture)  | `sol` / `medium`                                                 | `sol` / `high` (or `astra` / `high`)                 |
| **`thorough`**         | **ChatGPT Pro** / high-stakes engineering                                                                                                                | `sol` / `low`      | `astra` / `high`                                             | `astra` / `medium`                                               | `astra` / `high`                                     |
| **`astra`**            | All delegated tasks on Astra                                                                                                                             | `astra` / `low`    | `astra` / `high`                                             | scoped `medium` / multi-file `high`                              | `astra` / `max`                                      |

`auto` weighs risk, judgment and complexity. There is no file or line threshold. AGY handles visuals, layout, copy, docs, trivial edits under two minutes and unclear requirements. It also handles mechanical changes and familiar patterns across any number of files. For tricky logic with a clear scope or a bug with an unknown cause, delegate even a single-file fix to `flagship` / `medium` (`workhorse` in `conserve` or `tight`).

Follow `autopilot.balance`. Honor quota pauses first, then let `codex_only` override the preference for AGY on eligible work. Delegate substantial routine nonvisual work on a module or in a separate worktree only when `autopilot.offload_routine` is true.

To compare quota headroom, `autopilot.balance` subtracts the share of quota used from the share of the weekly window elapsed for each side. A tight 5-hour limit takes priority. If both sides are constrained, pause and ask the user. `posture` and `recommended` still describe Codex alone.

With **`auto`** (default), Antigravity reads Codex pacing (`surplus` / `balanced` / `conserve` / `tight` / `exhausted`) and uses semantic capability roles (`flagship`, `workhorse`, `light`) from `models_cache.json` automatically. Minor same-family model upgrades adapt silently; structural changes (new model families, new workhorse generations, retiring models, or expiring reset credits) prompt you once and can be acknowledged with `agy-codex quota --ack <id>`.

Install with `agy-codex install --profile astra` or switch with `agy-codex profile astra` if you prefer fixed Astra-first routing. The `astra` shortcut follows `models_cache.json` unless pinned with `--model-map astra=corp/astra`. The fallback for `send` on `astra` is `astra` / `high`, and for `ask` it’s `astra` / `low`. If the cached model lacks a tier, the installer selects a supported effort. Use `ultra` only on explicit request for a large read-only audit or architecture blueprint.

### Codex speed override

Only set a speed when the user explicitly requests it for the current Codex turn. `send`, `ask`, `continue`, `fork` and `restart` accept `--service-tier fast|standard|inherit` (MCP `service_tier`). For example, `cospan send --to codex --service-tier fast --prompt "…"` requests Fast. The override never carries over or changes the model, reasoning effort or saved defaults.

Omit the option or use `inherit` to keep the native Codex setting. `--service-tier standard` passes `service_tier="default"`, which requires a Codex CLI that accepts `"default"`. On older builds that accept only `fast` or `flex`, omit the option or use `inherit`. Fast availability and usage depend on the model and plan.

---

## For Engineers: Architecture & Safety

Frontier models perform best inside their native harnesses (`Model × Harness`), not stripped down behind bare API proxies. `agy-codex` wraps `keli-wen/cospan` into an opinionated, battle-tested **AGY → Codex** distribution:

| Approach                        |            Async Background Runs             |     Safe Sandbox + Silent Notify     | Guided Auto-Triggering  |       Cost / Model Guardrails       | Session Resume (`continue`) | Progress Panel + Telemetry |
| ------------------------------- | :------------------------------------------: | :----------------------------------: | :---------------------: | :---------------------------------: | :-------------------------: | :------------------------: |
| Raw `codex exec` in shell       |                    Manual                    |                  No                  |           No            |        Easy to burn defaults        |  Fragile (`--last` races)   |             No             |
| Sync Codex MCP wrapper          |            Times out on long runs            |                Varies                |           No            |               Manual                |           Rarely            |             No             |
| Upstream `cospan` (5×5 general) |               Yes (up to 120m)               |   Opt-in (`unrestricted` default)    | Manual `/cospan-codex`  |          Manual per prompt          |             Yes             |        Sidebar only        |
| **`agy-codex` (AGY → Codex)**   | **Routine up to 120m, persistent up to 12h** | **Yes (`restricted` + `notify=[]`)** | **Yes (5-signal rule)** | **Yes (4 presets + `--model-map`)** |  **Yes (exact `job-id`)**   |   **Sidebar + `stats`**    |

### Architecture at a Glance

```text
  You ──(natural conversation)──▶ Antigravity (Gemini)
                                     │  Clarifies requirements, UI/UX and acceptance checks
                                     │  Compares options with you before implementation
                                     │
                                     │  Guided by 5 high-ROI signals in rules/AGENTS.md
                                     │  (async cospan send / wait / continue / fork)
                                     ▼
                            OpenAI Codex CLI (local)
                                     │  Astra reviews complex designs read-only first
                                     │  Sandboxed: read-only (audit) / workspace-write (build)
                                     │  Silent: -c notify=[] (never edits ~/.codex/config.toml)
                                     │  Isolated local logs: ~/.cospan/trajectories/ (0700)
                                     ▼
            Antigravity checks diffs, tests and actual renders
                                     │
                                     ▼
         You see key visuals, trade-offs and verification results
```

<a id="4-signal-auto-trigger-policy--anti-triggers"></a>

### 5-Signal Auto-Trigger Policy & Anti-Triggers

The routing rules in `~/.gemini/config/plugins/cospan/rules/AGENTS.md` use five signals.

1. **High-Stakes Read-Only Gate** — Consequential plans or diffs touching persistence/migrations, concurrency/locks/state machines, auth/security, payments/APIs, or core shared modules → `send --readonly --restricted` requiring concrete `file:line` + trigger/repro.
2. **Testable implementation** — In `auto`, use the risk and complexity rules above. Only static profiles use the size guideline of more than one file or at least 40 lines when quota is abundant. Specify file boundaries and a focused acceptance check.
3. **Stuck-Loop Circuit Breaker** — Same bug, failing test, or runtime error unresolved after **2 attempts** → stop looping, dispatch `send --readonly --restricted` with repro command and both failed hypotheses.
4. **Conflict-Free Parallel Fan-Out** — In `auto`, follow `autopilot.fanout` before dispatching in parallel. If permitted, ≥2 tasks with disjoint file ownership → async dispatch + host-level zero-polling wakeup (`wait --timeout 30m` on POSIX, single-command `--wait` on Windows).
5. **Empirical verification** — Run in-memory experiments or fuzz tests in the background with `send --readonly --restricted` and report reproducible findings. In `auto`, use `flagship` / `high`.

**Limits on delegation.** Stop after two rounds of rework or review. In `auto`, implement and verify once in a single writable pass. Skip read-only audits for routine work. For high-stakes changes, run at most one pre-merge audit for P0/P1 issues only. Never dispatch `--effort ultra` automatically. It requires an explicit user request. Pass paths without pre-reading entire files into AGY, review `--stat` and the verification summary, and check `quota --json` at most once per batch.

For long reports with `--readonly --restricted`, return the summary followed by the full report. Cospan saves the reply in `<id>.result.md`. For writable tasks, save the report in the designated scratch file and return the summary and file path.

> **Honest boundary check:** Triggers, profiles, and the 2-round cap are **prompt-level rules** in `rules/AGENTS.md`, not hard API billing blockers. Pay-as-you-go API users should still set provider spend limits.

### Production Safety, Compatibility & Coexistence Guarantees

- **Codex-scoped sandbox**: Sets `defaults.codex.permissions: "restricted"` and `defaults.codex.effort`—never widens or overwrites top-level `permissions` for other Cospan harnesses; audits always pass `--readonly --restricted`.
- **Zero edits to `~/.codex/config.toml`**: Suppresses desktop notification hooks per invocation via `-c notify=[]`.
- **No unauthorized git mutations**: Default point-to-point mode forbids `git commit`, `git push`, `git reset --hard`, and `git checkout --` _(optional `--with-flow` workflows follow their own stage definitions)_.
- **No silent fallback & exact continuation**: Forbids falling back to raw `codex exec` in long sessions and resumes exact `job-id`s via `continue --id <job-id>` _(in author testing on ChatGPT Pro sessions, this commonly achieved 95%+ prompt cache hits, depending on provider and cache window)_.
- **Cross-platform reliability**: Embeds `node "<repo>/bin/cospan.mjs"` in `rules/AGENTS.md` (requires only Node.js `>= 20.6` on `PATH`—no `cospan` PATH shim needed), uses `--wait` on Windows, decodes PowerShell 5.1 UTF-16LE `--prompt-file` cleanly, handles non-Git workspaces, and reminds AGY to run package installs/network fetches before offline `restricted` tasks.
- **Upstream `cospan` coexistence**: Refuses to overwrite unmanaged upstream Cospan plugins unless `--force` is passed, and `uninstall --purge-config` protects shared `~/.cospan/config.json` whenever another Cospan Antigravity or Codex plugin is present.
- **Local privacy**: Trajectory logs under `~/.cospan/trajectories/` are created with POSIX `0700` owner-only permissions and preserved on uninstall; redact private paths/prompts before attaching logs to issues.

---

## CLI Reference

_(On Windows PowerShell or shells without `~/.local/bin` on `PATH`, run `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" <command>` instead of bare `agy-codex`.)_

| Command                                                              | What It Does                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [flags]`                                          | Install slim AGY plugin, active profile rule, Codex-scoped restricted+silent defaults, optional shortcut mappings, and POSIX shims (`--profile`, `--model-map`, `--with-flow`, `--no-flow`, `--unrestricted`, `--restricted`, `--keep-notify`, `--silent-notify`, `--force`, `--no-bin-link`, `--bin-link`, `--json`)                                                                                                             |
| `agy-codex profile [auto\|eco\|balanced\|thorough\|astra]`           | Show or switch the active profile (atomically rewrites managed `rules/AGENTS.md` and aligns Codex model and effort defaults)                                                                                                                                                                                                                                                                                                      |
| `agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]` | Verify Node, `codex` contracts, managed plugin/rule/`cospan-codex` readiness, local `models_cache.json`, `config.toml` (`model_provider` and `OPENAI_API_KEY` presence), global vs workspace overrides, and competing routers. Reports plugin updates. `--check` exits non-zero if readiness or contracts fail. `--offline` skips the network check and ping. Add `--quota` for an advisory summary that never affects `--check`. |
| `agy-codex quota [--offline] [--json] [--ack <id>]`                  | Show AGY and Codex quota, reset times, pacing, model roles and routing advice. Codex falls back to a session snapshot offline or on failure. Reset credits require a live Codex query. Use `--ack <id>` to acknowledge a prompt.                                                                                                                                                                                                  |
| `agy-codex stats [--days N] [--workspace P]`                         | Offline, zero-token audit of Codex background jobs in `~/.cospan/trajectories/`. Stats combine the 50 most recent finished jobs per workspace and active jobs in `state.json` with available `history.jsonl` records. Includes the audit/build split, model and effort, compliance, cache hits, duration and coaching hints.                                                                                                      |
| `agy-codex upgrade`                                                  | Ask “Update agy-codex” to fast-forward a clean checkout (`git pull --ff-only`) and reinstall with your saved profile and settings.                                                                                                                                                                                                                                                                                                |
| `agy-codex uninstall [--purge-config]`                               | Safely remove the `agy-codex`-managed plugin and repo-owned shims while preserving upstream plugins/configs and `~/.cospan/trajectories/`                                                                                                                                                                                                                                                                                         |

```text
agy-codex quota [--refresh] [--codex-only] [--agy-group gemini|3p] [--offline] [--json] [--ack <id>]
```

`quota` and `doctor --quota` use `agy usage --json` (no model tokens, about 13 seconds on a cold start). Default dual-side balancing compares your **local Codex (ChatGPT subscription)** against Antigravity’s **Gemini** quota. `--agy-group 3p` is read-only inspection for Antigravity’s internal Claude/3P pool (separate from local Codex)—`agy-codex` only dispatches to your local `codex` CLI and never automatically invokes or spends AGY’s Claude quota without explicit user declaration. Sanitized usage data stays in `$COSPAN_HOME/agy-quota-cache.json` for 10 minutes. Each limit expires at its own reset. Stale weekly data never enters the comparison. If refresh fails or you are offline, a separate, still-valid `tight` or `exhausted` limit within those 10 minutes still protects that side. Use `--refresh` to bypass the cache or `--codex-only` to skip AGY. Offline mode and heartbeats use only cached AGY data. If AGY data is unavailable, routing falls back to Codex pacing alone.

Runtime commands (`send`, `ask`, `wait`, `continue`, `fork`, `observe`, `result`, `cancel`, `restart`, `status`, `config`, `flow`) work via both `cospan` and `agy-codex`. Pass `--with-flow` during install if you also want `cospan-flow` programmable workflows.

**Codex jobs and interactive handoff**

- **Design first.** For complex architecture, concurrency, algorithms, 3D or physics simulations and deep refactors, keep the design open. First ask Astra (`send --readonly --restricted --to codex --model astra`) to inspect the code and compare designs. Use Sol on `eco`. Once the user agrees, implement in that same session with `continue --id <job-id> --writable --restricted`. Without `--writable`, a read-only review stays read-only.
- **Parallel designs (Best-of-N).** For each alternative, run `cospan fork --id <job-id> --writable --restricted --worktree --prompt "<design>"` from the same finished Codex review. Each child gets a new thread with the parent’s context. Cache hits can vary. Follow up by child job ID. Reserve `--last --to codex` for sequential runs.
- **Isolated edits.** In a Git repository, add `--worktree` to writable `send`, `continue` or `fork` turns. Inspect the diff and run checks in the Codex-managed Git worktree where edits live. `restart` replays the original options and forks from the same parent when restarting a fork.
- **Reference images.** For `send`, `continue`, `fork` and `ask`, attach each original with a separate `--image <path>`. For example, use `--image front.png --image side.png`. Each continuation gets only its new attachments. `restart` reuses the original paths and grants.
- **Creative work.** Start with `send --restricted --creative` (alias `--goal-only`, incompatible with `--raw`). Once the user approves a design from a read-only review, branch to implement or render it with `cospan fork --id <job-id> --writable --restricted --creative --prompt "<user prompt>"`. Pass the user’s prompt verbatim with the original images, their acceptance criteria and objective environment facts. Leave architecture and file structure open. Let Astra render, compare and iterate. AGY must inspect the actual renders, screenshots, charts, UI previews and design comparisons with a viewer such as `read_file`, then show the user key visuals and Astra’s trade-offs directly.
- **Sandbox.** Keep `--restricted`. Codex `ask` is always read-only. It accepts `--image` but rejects `--add-dir` and `--allow-network`. For approved writes outside the workspace, repeat `--add-dir <dir>` on a writable `send`. Start a new `send` to add directories later. Use `--allow-network` only when needed on a writable `send`, `continue` or `fork`. Neither grant works with `--readonly`.
- **Guardian.** When `approval_policy="never"` would block Blender, GPU tools or Playwright, an initial writable Codex `send --approve-for-me` routes requests to automatic review in `workspace-write`. Guardian can deny requests. It forces restricted mode even under an unrestricted default and conflicts with `--readonly` and `--unrestricted`. Only `restart` replays this option.
- **Time limits.** Routine jobs default to 60m and stop at 120m. Only if the user explicitly requests long exploration and the model supports it, pass `--effort persistent --timeout 4h` on each `send`, `continue` or `fork` (default 4h, maximum 12h).
- **When to hand off.** Stay in Antigravity + Cospan for cross-ecosystem or personal tools, parallel work, adversarial cross-review and quota or stats tracking. For a single visual, 3D or game project that needs real-time mid-turn steering, native `computer_use` or GPU GUI interaction, or for multi-hour `persistent` runs, AGY should proactively recommend the native Codex App or `codex` TUI. AGY can prepare the context and assets in a session first, then hand it over.
- **Take over.** Once Codex supplies a session ID, click “Copy codex resume” in the sidebar even while the job runs. To avoid concurrent writes, wait for the job to finish or pause, or run `cospan cancel <job-id>` and wait for it to stop before running `codex resume <id>` in a terminal. Find the same `resume_command` in `cospan status <job-id> --json` or `observe`.

`agy-codex stats --days 7 --include-codex-sessions` also scans `$CODEX_HOME/sessions` (default `~/.codex/sessions`, override with `--codex-sessions-dir <path>`). A direct `codex exec` run without a matching Cospan thread ID is a possible bypass. Deleted job records can also explain a missing match. Subagents count separately under other sessions. Combined totals reconcile continuations with cumulative rollout usage, including counter resets. Without a rollout, nondecreasing continuation counters are treated as cumulative. Rollouts are filtered by start time. Use `--json` for the `codex_sessions` breakdown, including skipped compressed files and usage without thread IDs.

`doctor` reports retirements, newer models in the same tier, subagent version drift, package updates and installed plugin version mismatches. Use `--offline` to skip network checks. Unpinned shortcuts follow the latest eligible model in `models_cache.json`. Set a mapping or default to `auto` to track new versions. Old unmarked global defaults migrate automatically. Use `agy-codex install --model-map astra=<slug>` to pin a former default. Effort choices follow the cache. Never use `--model astra --effort persistent` for routine `send` jobs.

---

## FAQ

- **Can I use ChatGPT Plus, OpenAI API keys, or a corporate proxy (`model_provider`)?**
  Yes. Run `agy-codex doctor --check --offline` to inspect your setup. ChatGPT Plus users without `astra` should run `agy-codex profile eco`. API or custom proxy users can map shortcuts and default models in one command:

  ```bash
  agy-codex install --model-map sol=your-fast-model,astra=your-deep-model
  ```

- **Does it modify my `~/.codex/config.toml`?**
  Never. All settings live in `~/.cospan/config.json` and `~/.cospan/agy-codex.json`.
- **Already using upstream `cospan` with Claude Code or DeepSeek Harness?**
  `agy-codex install` detects unmanaged upstream plugins and stops safely. Pass `--force` only to replace it with the slim Codex-only bundle, or run `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule` to keep your other harness skills.
- **How do I completely remove logs or uninstall?**
  Run `agy-codex uninstall` (add `--purge-config` to remove global config when no other Cospan plugin is installed), then reload Antigravity. Delete `~/.cospan/trajectories/` manually if you also want to wipe local history logs.

---

## Credits & License

- Built on **[keli-wen/cospan](https://github.com/keli-wen/cospan)** by Keli Wen — core orchestration, CLI drivers, flow runtime, and sidebar UI come from upstream Cospan.
- Released under the [MIT License](LICENSE). See [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md) for the minimal-diff architecture and upstream rebase workflow.

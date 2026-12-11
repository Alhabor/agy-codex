# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md"><strong>English</strong></a> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> ·
  <a href="CUSTOMIZATIONS.md">Upstream Sync &amp; Architecture</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**Turn OpenAI Codex (`codex`) into Antigravity's invisible senior backend engineer and adversarial code reviewer.**

You interact **exclusively with Antigravity (AGY)**. You never have to switch terminals, manage Codex sessions, or read raw GPT transcripts. Antigravity owns requirements, architecture, UI/UX aesthetics, independent diff verification, and all communication with you—while proactively delegating heavy non-aesthetic builds, high-stakes read-only audits, stuck-bug second opinions, and conflict-free parallel work to local OpenAI Codex in the background.

> **Built on [keli-wen/cospan](https://github.com/keli-wen/cospan) (MIT).**
>
> `cospan` provides the async cross-harness orchestration engine, trajectory isolation, and Antigravity sidebar UI. `agy-codex` is a minimal-diff, opinionated distribution tailored specifically for the **Antigravity → Codex** single-translator workflow—adding ROI-gated collaboration rules, selectable cost/quality profiles, Codex-scoped restricted sandboxing by default, desktop notification suppression, cross-platform lifecycle commands, and offline telemetry auditing (`agy-codex stats`).

---

## Why `agy-codex`?

Frontier models perform best inside their native harnesses (`Model × Harness`), not stripped down behind bare API proxies. Yet naive `AGY → Codex` setups break down fast under daily heavy use:

| Approach                        |       Async Background Runs       |     Safe Sandbox + Silent Notify     | Guided Auto-Triggering  |       Cost / Model Guardrails       | Session Resume (`continue`) | Progress Panel + Telemetry |
| ------------------------------- | :-------------------------------: | :----------------------------------: | :---------------------: | :---------------------------------: | :-------------------------: | :------------------------: |
| Raw `codex exec` in shell       |              Manual               |                  No                  |           No            |        Easy to burn defaults        |  Fragile (`--last` races)   |             No             |
| Sync Codex MCP wrapper          |      Times out on long runs       |                Varies                |           No            |               Manual                |           Rarely            |             No             |
| Upstream `cospan` (5×5 general) |         Yes (up to 120m)          |   Opt-in (`unrestricted` default)    | Manual `/cospan-codex`  |          Manual per prompt          |             Yes             |        Sidebar only        |
| **`agy-codex` (AGY → Codex)**   | **Yes (default 60m, up to 120m)** | **Yes (`restricted` + `notify=[]`)** | **Yes (4-signal rule)** | **Yes (3 presets + `--model-map`)** |  **Yes (exact `job-id`)**   |   **Sidebar + `stats`**    |

### Architecture at a Glance

```text
  You ──(natural conversation)──▶ Antigravity (Gemini)
                                     │  Owns: requirements, architecture, UI/UX,
                                     │        specs, diff review, test gates
                                     │
                                     │  Guided by 4 high-ROI signals in rules/AGENTS.md
                                     │  (async cospan send / wait / continue)
                                     ▼
                            OpenAI Codex CLI (local)
                                     │  Sandboxed: read-only (audit) / workspace-write (build)
                                     │  Silent: -c notify=[] (never edits ~/.codex/config.toml)
                                     │  Isolated local logs: ~/.cospan/trajectories/ (0700)
                                     ▼
                           Antigravity inspects diff & tests
                                     │
                                     ▼
                      Concise summary back to you (Single-Translator UX)
```

---

## Quick Start (30 Seconds)

**Prerequisites:**

- **Node.js `>= 20.6`** (on `PATH`) and **`git`** — zero external npm runtime dependencies
- **Antigravity (`agy`)** — desktop app recommended (the live `Cospan` sidebar panel applies to Antigravity Desktop App; terminal-only `agy` CLI works without the GUI panel)
- **OpenAI Codex CLI (`codex`)** — install via `npm install -g @openai/codex` (or `brew install --cask codex` / Codex Desktop app), authenticated with either a **ChatGPT Plus / Pro subscription (`codex login`)** or **`OPENAI_API_KEY` / custom `model_provider`**

> [!NOTE]
> **Do not paste this GitHub URL directly into Antigravity's native plugin installer.** Use the Agent prompt or Node installer below so the slim Codex-only skills, profile-managed `rules/AGENTS.md`, and sidebar manifest are generated cleanly.

### Option 1: Agent-First Install (Recommended)

Paste this directly into Antigravity—it inspects your environment, warns about any conflicting routers without touching them, installs the slim Codex-only bundle, runs zero-token verification, and optionally runs a live smoke test:

```text
Read the raw text of https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md
(use curl -fsSL on macOS/Linux, curl.exe -fsSL on Windows PowerShell; if raw.githubusercontent.com is blocked,
git clone https://github.com/Alhabor/agy-codex.git and read its local docs/INSTALL_FOR_AGENTS.md)
and follow it to install and verify agy-codex for Antigravity. Respond in my language.
```

### Option 2: Manual Install (macOS / Linux / Windows)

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

Then **reload or restart Antigravity** so the plugin (`cospan-codex`, `cospan-jobs`), global collaboration rule (`rules/AGENTS.md`), and (in Antigravity Desktop App) the `Cospan` sidebar panel activate.

Verify your setup anytime (0 tokens—checks both Codex CLI contracts and installed plugin readiness):

```bash
# macOS / Linux (when ~/.local/bin is on PATH)
agy-codex doctor --check --offline

# Windows (PowerShell) or any shell without PATH shims
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

---

## How Automatic Collaboration Works

Instead of naive size rules (like "delegate whenever ≥3 files change", which research shows causes coordination overhead and context loss), `agy-codex` ships an evidence-backed **4-Signal Auto-Trigger Policy** inside `~/.gemini/config/plugins/cospan/rules/AGENTS.md`.

> **Important expectation check:** These triggers, profile tiers, and the 2-round rework cap are **prompt-level collaboration rules** in `rules/AGENTS.md` that guide Antigravity's behavior—they are not hard billing caps or runtime API blockers. API pay-as-you-go users should still monitor spend on their provider dashboard.

### 4 High-ROI Auto-Trigger Signals

1. **High-Stakes Read-Only Gate (Plan or Diff Audit)** — Before implementing a consequential plan or shipping risky diffs (persistence/migrations, concurrency/locks/state machines, auth/security, payments/external APIs, shared core modules), AGY dispatches `send --readonly --restricted` for cross-model adversarial review (`file:line` + trigger scenario / repro test).
2. **Clean-Contract Non-Aesthetic Offload** — For backend logic, CLI/tooling, parsers, algorithms, refactors, or unit tests with crisp file boundaries and an objective test/typecheck/lint gate, AGY writes a tight spec, dispatches Codex, and independently inspects `git diff` (or changed files in non-git workspaces) + runs checks.
3. **Stuck-Loop Circuit Breaker** — If AGY fails to fix the same bug, failing test, or runtime error after **2 attempts**, it stops looping and dispatches `send --readonly --restricted` with the exact repro command and both failed hypotheses.
4. **Conflict-Free Parallel Fan-Out** — When ≥2 tasks have disjoint file ownership (e.g., AGY polishes UI locally while Codex builds/audits an isolated backend module), AGY dispatches asynchronously and collects via host-level zero-polling wakeup (`wait --timeout 30m` on POSIX, `--wait` on Windows).

### 4 Anti-Triggers (Avoid Wasted Calls)

- Trivial edits, renames, copy/doc tweaks, or clear fixes AGY can finish cleanly in `< ~2 minutes`
- Any frontend layout, visual styling, CSS, animation, or UX polish (Codex is explicitly forbidden from touching UI styling unless asked)
- Ambiguous/exploratory requirements not yet aligned with the user
- Past **2 rework/review rounds** (remaining P0 disagreements escalate to you instead of drifting in round 3+)

### Built-In Safety & Compatibility Defaults

- **Codex-scoped OS sandbox**: Sets `defaults.codex.permissions: "restricted"` (`read-only` for audits, `workspace-write` for builds) without touching top-level `permissions` for other Cospan harnesses; audits always pass `--readonly --restricted`
- **Silent background execution**: `defaults.codex.disableNotify: true` passes `-c notify=[]` on headless runs—zero desktop notification spam, zero edits to your `~/.codex/config.toml`
- **Git hygiene**: In default point-to-point mode, Codex is forbidden from running `git commit`, `git push`, `git reset --hard`, or `git checkout --` _(note: optional upstream `cospan-flow` dev workflows have their own stage instructions if enabled)_
- **No silent fallback**: Explicitly forbids falling back to raw `codex exec` even in long-lived sessions
- **Exact-session continuation**: Rework resumes the exact `job-id` via `continue --id <job-id>` (in author testing on ChatGPT Pro sessions, this commonly achieved 95%+ prompt cache hits, depending on provider and cache window)
- **Platform-aware execution (no `cospan` PATH shim needed)**: Embeds `node "<repo>/bin/cospan.mjs"` into `rules/AGENTS.md` (requires only Node.js `>= 20.6` on `PATH`), uses the Windows single-command `--wait` recipe on `win32`, decodes PowerShell 5.1 UTF-16LE `--prompt-file` cleanly, and uses `wait --timeout 30m` (with exit-code `2` continuation) on macOS/Linux
- **Non-Git & offline-sandbox aware**: Works in non-Git workspaces and reminds AGY to run package installs or network fetches before dispatching offline `restricted` Codex tasks
- **Safe coexistence with upstream `cospan`**: Refuses to overwrite an existing unmanaged Cospan plugin unless `--force` is passed, and never deletes shared `~/.cospan/config.json` during uninstall when a non-`agy-codex` plugin is present

---

## Collaboration Profiles (`eco` / `balanced` / `thorough`)

Different Codex plans and budgets call for different tiers. Pick a profile at install time or switch anytime without reinstalling (updates both `rules/AGENTS.md` and `defaults.codex.effort`):

```bash
# macOS / Linux (or replace `agy-codex` with `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs"` on Windows)
agy-codex install --profile balanced   # default
agy-codex profile eco                  # great for ChatGPT Plus / no astra access
agy-codex profile --show               # inspect active profile
```

| Profile                    | Best For                                           | Quick Q&A (`ask`) | Plan / Diff Audit (`--readonly --restricted`)                | Standard Build / Tests    | Complex Logic / Concurrency          |
| -------------------------- | -------------------------------------------------- | ----------------- | ------------------------------------------------------------ | ------------------------- | ------------------------------------ |
| **`eco`**                  | ChatGPT Plus / quota-conscious / no `astra` access | `sol` / `low`     | `sol` / `medium` (`sol` / `high` for critical security/data) | `sol` / `low` or `medium` | `sol` / `high`                       |
| **`balanced`** _(default)_ | Everyday production dev (best ROI)                 | `sol` / `low`     | `sol` / `high` (`astra` / `high` for critical architecture)  | `sol` / `medium`          | `sol` / `high` (or `astra` / `high`) |
| **`thorough`**             | ChatGPT Pro / high-stakes engineering              | `sol` / `low`     | `astra` / `high`                                             | `sol` / `high`            | `astra` / `high`                     |

> **Need `cospan-flow` programmable workflows too?** Pass `--with-flow` during install. By default `agy-codex` mounts only `cospan-codex` and `cospan-jobs` to keep Antigravity's skill context clean.

---

## CLI Reference

_(On Windows PowerShell or shells without `~/.local/bin` on `PATH`, run `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" <command>` instead of bare `agy-codex`.)_

| Command                                       | What It Does                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [flags]`                   | Install slim AGY plugin, active profile rule, Codex-scoped restricted+silent defaults, optional shortcut mappings, and POSIX CLI shims (`--profile`, `--model-map`, `--with-flow`, `--no-flow`, `--unrestricted`, `--restricted`, `--keep-notify`, `--silent-notify`, `--force`, `--no-bin-link`, `--bin-link`, `--json`) |
| `agy-codex profile [eco\|balanced\|thorough]` | Show or switch the active collaboration profile (rewrites managed `rules/AGENTS.md` and aligns `defaults.codex.effort`)                                                                                                                                                                                                   |
| `agy-codex doctor [--check] [--ping]`         | Verify Node, `codex` binary/contracts, managed plugin/rule/`cospan-codex` readiness (non-zero exit on failed `--check`/`--ping`), local `~/.codex/models_cache.json`, `~/.codex/config.toml` lint (`model_provider`, `OPENAI_API_KEY` presence), and competing skills/MCP conflicts (read-only)                           |
| `agy-codex stats [--days N] [--workspace P]`  | Offline zero-token telemetry audit across retained Codex jobs in `~/.cospan/trajectories/`: job counts, audit/build ratio, model×effort breakdown, sandbox compliance, `continue` cache hit rate, and coaching hints                                                                                                      |
| `agy-codex upgrade`                           | Fast-forward a clean git checkout (`git pull --ff-only`) and re-apply your saved profile & install flags                                                                                                                                                                                                                  |
| `agy-codex uninstall [--purge-config]`        | Safely remove the `agy-codex`-managed AGY plugin bundle and repo-owned shims while preserving upstream-only plugins/configs and `~/.cospan/trajectories/`                                                                                                                                                                 |

Runtime dispatch commands (`send`, `ask`, `wait`, `continue`, `observe`, `result`, `cancel`, `restart`, `status`, `config`, `flow`) work via both `cospan` and `agy-codex`.

---

## Verify Activity & Quota Hygiene (`stats`)

Want to see how Codex is being invoked across your workspaces—and whether model/effort tiers stay sensible? Run:

```bash
agy-codex stats --days 7
```

It parses retained detached Codex job records in `~/.cospan/trajectories/` completely offline (0 tokens; Cospan retains up to 50 recent terminal jobs per workspace; foreground `ask` calls are not persisted) and reports:

- Retained Codex jobs across workspaces (live-reconciled status, read-only audits vs writable builds, `continue` count)
- Model × effort distribution (flagging any `max` / `ultra` usage or `inherit` resolution)
- Sandbox (`restricted`) and silent-notification compliance
- Overall and `continue`-session prompt cache hit rates (when reported by the provider)
- Human-readable duration summary and actionable coaching hints

In **Antigravity Desktop App**, you can also open the **Cospan** sidebar panel (`Session | All`) for real-time task progress.

---

## FAQ & Privacy

- **Does `agy-codex` modify my `~/.codex/config.toml`?**
  Never. All settings live in `~/.cospan/config.json` and `~/.cospan/agy-codex.json`; notification suppression is passed per-invocation via `-c notify=[]`.
- **What about ChatGPT Plus, OpenAI API keys, or corporate proxies (`model_provider`)?**
  Run `agy-codex doctor --check --offline`—it inspects `~/.codex/config.toml` (including `model_provider` and `OPENAI_API_KEY` presence, without reading secrets) and your local `~/.codex/models_cache.json`. For Plus accounts without `astra`, switch to `agy-codex profile eco`. For API / proxy custom model slugs, map both aliases and default dispatch in one command:

  ```bash
  agy-codex install --model-map sol=your-fast-model,astra=your-deep-model
  ```

- **Where are prompts and logs stored? Is it safe for work repos?**
  Full prompts, raw Codex stdout, and tool outputs are stored locally on disk under `~/.cospan/trajectories/` (created with owner-only `0700` permissions on macOS/Linux) so your project's `git status` stays clean. Uninstall preserves trajectories by default—delete `~/.cospan/trajectories/` manually if you want them wiped, and always redact private paths/prompts before attaching logs to GitHub issues.
- **What if I already use upstream `cospan` with Claude Code or DeepSeek Harness?**
  `agy-codex install` detects unmanaged upstream Cospan plugins and stops safely without removing your other harness skills. Pass `--force` only if you want to switch to the slim Codex-only bundle, or run `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule` to keep your other harness skills.
- **How do I uninstall cleanly?**
  Run `agy-codex uninstall` (add `--purge-config` to also remove `~/.cospan/config.json` and `targets.json`, which is skipped safely if an unmanaged upstream Cospan plugin is installed), then reload Antigravity.

---

## Credits & License

- Built on **[keli-wen/cospan](https://github.com/keli-wen/cospan)** by Keli Wen — all core orchestration, CLI drivers, flow runtime, and sidebar UI come from upstream Cospan.
- Released under the [MIT License](LICENSE). See [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md) for the exact minimal-diff architecture and upstream rebase workflow.

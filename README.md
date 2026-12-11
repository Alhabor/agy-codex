# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md"><strong>English</strong></a> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> ·
  <a href="CUSTOMIZATIONS.md">Upstream Sync &amp; Architecture</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**Turn OpenAI Codex (`codex`) into Antigravity's invisible senior backend engineer and adversarial code reviewer.**

You interact **exclusively with Antigravity (AGY)**. You never have to switch terminals, manage Codex sessions, or read raw GPT transcripts. Antigravity owns requirements, architecture, UI/UX aesthetics, independent diff verification, and all communication with you—while automatically delegating heavy non-aesthetic builds, high-stakes read-only audits, stuck-bug second opinions, and conflict-free parallel work to local OpenAI Codex in the background.

> **Built on [keli-wen/cospan](https://github.com/keli-wen/cospan) (MIT).**
>
> `cospan` provides the battle-tested async cross-harness orchestration engine, trajectory isolation, and Antigravity live sidebar. `agy-codex` is a minimal-diff, opinionated distribution tailored specifically for the **Antigravity → Codex** single-translator workflow—adding autonomous ROI-gated triggers, selectable cost/quality profiles, restricted sandboxing by default, desktop notification suppression, cross-platform lifecycle commands, and offline telemetry auditing (`agy-codex stats`).

---

## Why `agy-codex`?

Frontier models perform best inside their native harnesses (`Model × Harness`), not stripped down behind bare API proxies. Yet naive `AGY → Codex` setups break down fast under daily heavy use:

| Approach                        |   Async (No Timeout)   |     Safe Sandbox + Silent Notify     | Autonomous ROI Triggering | Cost / Model Guardrails | Prompt Cache Reuse (`continue`) | Live Progress + Telemetry |
| ------------------------------- | :--------------------: | :----------------------------------: | :-----------------------: | :---------------------: | :-----------------------------: | :-----------------------: |
| Raw `codex exec` in shell       |         Manual         |                  No                  |            No             |  Easy to burn defaults  |    Fragile (`--last` races)     |            No             |
| Sync Codex MCP wrapper          | Times out on long runs |                Varies                |            No             |         Manual          |             Rarely              |            No             |
| Upstream `cospan` (5×5 general) |          Yes           |   Opt-in (`unrestricted` default)    |  Manual `/cospan-codex`   |    Manual per prompt    |               Yes               |       Sidebar only        |
| **`agy-codex` (AGY → Codex)**   | **Yes (zero-polling)** | **Yes (`restricted` + `notify=[]`)** | **Yes (4-signal policy)** |   **Yes (3 presets)**   |    **Yes (exact `job-id`)**     |   **Sidebar + `stats`**   |

### Architecture at a Glance

```text
  You ──(natural conversation)──▶ Antigravity (Gemini)
                                     │  Owns: requirements, architecture, UI/UX,
                                     │        specs, git diff review, test gates
                                     │
                                     │  Auto-triggers on 4 high-ROI signals
                                     │  (async cospan send / wait / continue)
                                     ▼
                            OpenAI Codex CLI (local)
                                     │  Sandboxed: read-only (audit) / workspace-write (build)
                                     │  Silent: -c notify=[] (never touches ~/.codex/config.toml)
                                     │  Isolated logs: ~/.cospan/trajectories/
                                     ▼
                           Antigravity inspects git diff & tests
                                     │
                                     ▼
                      Concise summary back to you (Single-Translator UX)
```

---

## Quick Start (30 Seconds)

**Prerequisites:**

- **Node.js `>= 20.6`** and **`git`** (zero external npm runtime dependencies)
- **Antigravity (`agy`)**
- **OpenAI Codex CLI (`codex`)** installed and authenticated (`codex login`)

### Option 1: Agent-First Install (Recommended)

Paste this directly into Antigravity—it will inspect your environment, warn about any conflicting Codex skills/MCPs without touching them, install the slim Codex-only bundle, verify CLI contracts (zero tokens), and optionally run a smoke test:

```text
Read the raw text of https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md
(curl it — do not summarize) and follow it to install and verify agy-codex for Antigravity.
Respond in my language.
```

### Option 2: Manual Install (macOS / Linux / Windows)

**macOS / Linux (bash / zsh):**

```bash
git clone https://github.com/Alhabor/agy-codex.git ~/.agy-codex/repo
node ~/.agy-codex/repo/bin/agy-codex.mjs install
```

**Windows (PowerShell):**

```powershell
git clone https://github.com/Alhabor/agy-codex.git "$HOME\.agy-codex\repo"
node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" install
```

Then **reload or restart Antigravity** so the plugin (`cospan-codex`, `cospan-jobs`), global collaboration rule (`rules/AGENTS.md`), and `Cospan` sidebar panel activate.

Verify your setup anytime (0 tokens):

```bash
# macOS / Linux (when ~/.local/bin is on PATH)
agy-codex doctor --check

# Windows (PowerShell) or any OS without PATH shims
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check
```

---

## How Automatic Collaboration Works

Instead of naive size rules (like "delegate whenever ≥3 files change", which research shows causes coordination overhead and context loss), `agy-codex` ships an evidence-backed **4-Signal Auto-Trigger Policy** inside `~/.gemini/config/plugins/cospan/rules/AGENTS.md`:

### 4 High-ROI Auto-Trigger Signals

1. **High-Stakes Read-Only Gate (Plan or Diff Audit)** — Before implementing a consequential plan or shipping risky diffs (persistence/migrations, concurrency/locks/state machines, auth/security, payments/external APIs, shared core modules), AGY automatically dispatches `send --readonly` for cross-model adversarial review (`file:line` + trigger scenario / repro test).
2. **Clean-Contract Non-Aesthetic Offload** — For backend logic, CLI/tooling, parsers, algorithms, refactors, or unit tests with crisp file boundaries and an objective test/typecheck/lint gate, AGY writes a tight spec, dispatches Codex, and independently inspects `git diff` + runs checks.
3. **Stuck-Loop Circuit Breaker** — If AGY fails to fix the same bug, failing test, or runtime error after **2 attempts**, it immediately stops looping and dispatches `send --readonly` with the exact repro command and both failed hypotheses.
4. **Conflict-Free Parallel Fan-Out** — When ≥2 tasks have disjoint file ownership (e.g., AGY polishes UI locally while Codex builds/audits an isolated backend module), AGY dispatches asynchronously and collects via zero-polling `wait` (or `--wait` on Windows).

### 4 Anti-Triggers (Zero Wasted Calls)

- Trivial edits, renames, copy/doc tweaks, or clear fixes AGY can finish cleanly in `< ~2 minutes`
- Any frontend layout, visual styling, CSS, animation, or UX polish (Codex is explicitly forbidden from touching UI styling unless asked)
- Ambiguous/exploratory requirements not yet aligned with the user
- Past **2 rework/review rounds** (remaining P0 disagreements escalate to you instead of drifting in round 3+)

### Hard Safety & Hygiene Defaults

- **Sandboxed by default**: `defaults.codex.permissions: "restricted"` (`read-only` for audits, `workspace-write` for builds; never widens permissions for other Cospan harnesses)
- **Silent background execution**: `defaults.codex.disableNotify: true` passes `-c notify=[]` on headless runs—zero desktop notification spam, zero edits to your `~/.codex/config.toml`
- **No unauthorized git mutations**: Codex is forbidden from running `git commit`, `git push`, `git reset --hard`, or `git checkout --`
- **No silent fallback**: Explicitly forbids falling back to raw `codex exec` even in long-lived sessions
- **Cache-friendly continuation**: Rework resumes the exact `job-id` via `cospan continue --id <job-id>` (typically achieving 95%+ prompt cache hits)
- **Platform-aware execution (no `cospan` PATH shim needed)**: Automatically embeds the exact `node "<repo>/bin/cospan.mjs"` command into `rules/AGENTS.md` (requires only Node.js `>= 20.6` on `PATH`—no `cospan` symlink setup needed on Windows, WSL, Docker, or non-login shells), using the Windows single-command `--wait` recipe on `win32` and the POSIX `wait --timeout 30m` recipe on macOS/Linux
- **Non-Git & offline-sandbox aware**: Works cleanly in non-Git workspaces and reminds AGY to handle package installs / network fetches before dispatching offline `restricted` Codex tasks
- **Safe coexistence with upstream `cospan`**: Refuses to overwrite an existing unmanaged upstream Cospan plugin unless `--force` is passed, preventing accidental removal of other harness skills (`cospan-claude`, `cospan-dsh`, etc.)

---

## Collaboration Profiles (`eco` / `balanced` / `thorough`)

Different Codex subscriptions and workflows have different quota budgets. Pick a profile at install time or switch anytime without reinstalling:

```bash
agy-codex install --profile balanced   # default
agy-codex profile eco                  # switch anytime
agy-codex profile --show               # inspect active profile
```

| Profile                    | Best For                                           | Quick Q&A (`ask`) | Plan / Diff Audit (`--readonly`)                             | Standard Build / Tests    | Complex Logic / Concurrency          |
| -------------------------- | -------------------------------------------------- | ----------------- | ------------------------------------------------------------ | ------------------------- | ------------------------------------ |
| **`eco`**                  | ChatGPT Plus / quota-conscious / no `astra` access | `sol` / `low`     | `sol` / `medium` (`sol` / `high` for critical security/data) | `sol` / `low` or `medium` | `sol` / `high`                       |
| **`balanced`** _(default)_ | Everyday production dev (best ROI)                 | `sol` / `low`     | `sol` / `high` (`astra` / `high` for critical architecture)  | `sol` / `medium`          | `sol` / `high` (or `astra` / `high`) |
| **`thorough`**             | ChatGPT Pro / high-stakes engineering              | `sol` / `low`     | `astra` / `high`                                             | `sol` / `high`            | `astra` / `high`                     |

> **Need `cospan-flow` programmable workflows too?** Pass `--with-flow` during install:
>
> ```bash
> agy-codex install --with-flow
> ```
>
> By default `agy-codex` mounts only `cospan-codex` and `cospan-jobs` to keep Antigravity's skill context razor-clean.

---

## CLI Reference

| Command                                       | What It Does                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agy-codex install [flags]`                   | Install slim AGY plugin, active profile rule, restricted+silent Codex defaults, optional shortcut mappings, and POSIX CLI shims (`--profile`, `--model-map`, `--with-flow`, `--no-flow`, `--unrestricted`, `--restricted`, `--keep-notify`, `--silent-notify`, `--force`, `--no-bin-link`, `--bin-link`, `--json`) |
| `agy-codex profile [eco\|balanced\|thorough]` | Show or switch the active collaboration profile (rewrites managed `rules/AGENTS.md` atomically)                                                                                                                                                                                                                    |
| `agy-codex doctor [--check] [--ping]`         | Verify Node, `codex` binary/contracts (non-zero exit on failed `--check`/`--ping`), local `~/.codex/models_cache.json` entries, `~/.codex/config.toml` lint, active rule profile, and competing skills/MCP conflicts (read-only)                                                                                   |
| `agy-codex stats [--days N] [--workspace P]`  | Offline zero-token telemetry audit across retained Codex jobs in `~/.cospan/trajectories/`: job counts, audit/build ratio, model×effort breakdown, sandbox compliance, `continue` cache hit rate, and coaching hints                                                                                               |
| `agy-codex upgrade`                           | Fast-forward a clean git checkout (`git pull --ff-only`) and re-apply your saved profile & install flags                                                                                                                                                                                                           |
| `agy-codex uninstall [--purge-config]`        | Safely remove the `agy-codex`-managed AGY plugin bundle and repo-owned shims while preserving upstream-only installs and `~/.cospan/trajectories/`                                                                                                                                                                 |

Runtime dispatch commands (`send`, `ask`, `wait`, `continue`, `observe`, `result`, `cancel`, `restart`, `status`, `config`, `flow`) work via both `cospan` and `agy-codex`.

---

## Verify Activity & Quota Hygiene (`stats`)

Want to see how Codex is being invoked across your workspaces—and whether model/effort tiers stay sensible? Run:

```bash
agy-codex stats --days 7
```

It parses retained Codex job records in `~/.cospan/trajectories/` completely offline (0 tokens; Cospan retains up to 50 recent terminal jobs per workspace) and reports:

- Retained Codex jobs across workspaces (live-reconciled status, read-only audits vs writable builds, `continue` count)
- Model × effort distribution (flagging any `max` / `ultra` usage or `inherit` resolution)
- Sandbox (`restricted`) and silent-notification compliance
- Overall and `continue`-session prompt cache hit rates
- Human-readable duration summary and actionable coaching hints

You can also open the **Cospan** sidebar panel inside Antigravity (`Session | All`) for real-time task progress.

---

## FAQ

- **Does `agy-codex` modify my `~/.codex/config.toml`?**
  Never. All settings live in `~/.cospan/config.json` and `~/.cospan/agy-codex.json`; notification suppression is passed per-invocation via `-c notify=[]`.
- **What if my Codex account uses API keys, a custom `model_provider` (Azure / corporate proxy), or lacks `gpt-6.2-astra`?**
  Run `agy-codex doctor`—it inspects `~/.codex/config.toml` (including `model_provider` and `OPENAI_API_KEY` presence, without reading secrets) and your local `~/.codex/models_cache.json`. Either switch to `agy-codex profile eco` (uses `sol` only) or map shortcuts in one command:

  ```bash
  agy-codex install --model-map sol=your-fast-model,astra=your-deep-model
  ```

  Mappings are merged safely into `mappings.codex` in `~/.cospan/config.json`.

- **What if I already use upstream `cospan` with Claude Code or DeepSeek Harness?**
  `agy-codex install` detects unmanaged upstream Cospan plugins and stops safely without removing your other harness skills. Pass `--force` only if you want to switch to the slim Codex-only bundle, or use `cospan install --host agy --with-agy-rule` to keep your other harness skills.

- **What if I already have older Codex skills or a `codex-mcp` server installed?**
  `agy-codex install` and `agy-codex doctor` perform a read-only conflict check and warn you if competing routers (such as Orca `orchestration` or `codex-mcp`) are present, without deleting your files.
- **How do I uninstall cleanly?**
  Run `agy-codex uninstall` (add `--purge-config` to also remove `~/.cospan/config.json` and `targets.json`), then reload Antigravity. Uninstall refuses to touch upstream-only Cospan plugins or foreign CLI symlinks, and always preserves `~/.cospan/trajectories/`.

---

## Credits & License

- Built on **[keli-wen/cospan](https://github.com/keli-wen/cospan)** by Keli Wen — all core orchestration, CLI drivers, flow runtime, and sidebar UI come from upstream Cospan.
- Released under the [MIT License](LICENSE). See [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md) for the exact minimal-diff architecture and upstream rebase workflow.

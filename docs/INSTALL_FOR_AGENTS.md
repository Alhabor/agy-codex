# Installing & Upgrading `agy-codex` — A Guide for Antigravity Agents

You are an **Antigravity (`agy`)** agent asked to install, upgrade, configure, or verify **`agy-codex`** (the opinionated **Antigravity → OpenAI Codex** distribution built on [keli-wen/cospan](https://github.com/keli-wen/cospan)).

Follow this guide top to bottom. Report the final outcome **in the user's language**.

> [!IMPORTANT]
> Read the **raw** text of this guide—never rely on a web-summarized HTML page:
>
> - macOS / Linux: `curl -fsSL https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md`
> - Windows PowerShell: `curl.exe -fsSL https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md` (do **not** use bare `curl -fsSL` in PowerShell 5.1, where `curl` aliases `Invoke-WebRequest`)
> - If `raw.githubusercontent.com` is unreachable on the user's network, clone `https://github.com/Alhabor/agy-codex.git` into the checkout directory below and read its local `docs/INSTALL_FOR_AGENTS.md`.

---

## 0. Check Prerequisites (Read-Only)

1. **Node.js `>= 20.6` and `git`**:
   - macOS / Linux: `node --version && git --version`
   - Windows PowerShell: `node --version; git --version`
2. **OpenAI Codex CLI (`codex`)**:
   - Do **not** abort early just because `command -v codex` fails—on macOS/Linux/Windows, `agy-codex` also discovers Codex in Homebrew, Linuxbrew, Volta, Bun, pnpm, `~/.npm-global/bin`, `Codex.app`, `ChatGPT.app`, and `%APPDATA%\npm`.
   - You may still check `command -v codex` (or `Get-Command codex`) and `codex login status` if available, or let Step 2's `install` command probe all supported locations automatically.
   - **Never install or authenticate `codex` yourself.** If Step 2 reports that `codex` is missing (or Step 4 reports unauthenticated), instruct the user to install it (e.g. `npm install -g @openai/codex` or `brew install --cask codex`) and run `codex login` (or configure `OPENAI_API_KEY` / `~/.codex/config.toml`), then stop and wait.

---

## 1. Choose a Profile (Default: `auto`)

On a **first-time install**, if the user did not already state their Codex subscription tier or profile preference, briefly ask which tier fits their quota before installing:

- `auto` _(default)_ — Route by risk, judgment and complexity, with no file or line threshold. AGY handles visuals, layout, copy, docs, trivial edits under two minutes, unclear requirements and routine changes that follow known patterns, even across files. Delegate tricky self-contained logic or fixes with unknown causes even in one file to `flagship/medium` (`workhorse` in `conserve` or `tight`). Follow `autopilot.balance`. Honor quota pauses first, then let `codex_only` override local preferences for eligible work. Only offload substantial routine nonvisual modules or worktree tasks when `autopilot.offload_routine` is true.
- `eco`: **ChatGPT Plus / strict quota conservation / accounts without `astra`** (`sol` only — avoids burning tight quotas quickly on flagship models).
- `balanced`: static `sol`-first daily ROI (`sol/medium` builds, `sol/high` or `astra/high` audits).
- `thorough` — Use `astra/medium` for routine builds and unknown causes, `sol/medium` for known fixes and as the unpinned `send` fallback, and `astra/high` for high-stakes reviews. Escalate to `xhigh` for conflicting evidence and then to `max` for a critical blocker with a new hypothesis, only where supported.
- `astra`: all delegated tasks on Astra.

Optional flags the user may request:

- `--model-map sol=<slug>,astra=<slug>`: override Codex shortcut mappings and default model (useful for API key, Azure, or custom `model_provider` setups)
- `--with-flow`: also mount `cospan-flow` programmable workflows (omitted by default to keep skills slim)
- `--unrestricted`: opt Codex out of default OS sandboxing (scoped to `defaults.codex.permissions`, only if explicitly requested)
- `--keep-notify`: keep Codex desktop notification hooks enabled (suppressed by default)
- `--force`: required only if replacing an existing unmanaged upstream Cospan plugin (ask the user first before passing `--force`, since it prunes non-Codex harness skills)

---

## 2. Clone / Update & Install (Idempotent)

Choose `<REPO>`: if the user provided a local checkout path, use that exact path everywhere below; otherwise default to `~/.agy-codex/repo` (macOS/Linux) or `"$HOME\.agy-codex\repo"` (Windows PowerShell). Always chain commands so a failed `git` step never runs a stale installer.

- **macOS / Linux (bash / zsh):**

  ```bash
  REPO="${AGY_CODEX_REPO:-$HOME/.agy-codex/repo}"
  if [ -d "$REPO/.git" ]; then
    git -C "$REPO" pull --ff-only
  else
    git clone https://github.com/Alhabor/agy-codex.git "$REPO"
  fi && node "$REPO/bin/agy-codex.mjs" install --profile auto
  ```

- **Windows (PowerShell):**

  ```powershell
  $Repo = if ($env:AGY_CODEX_REPO) { $env:AGY_CODEX_REPO } else { "$HOME\.agy-codex\repo" }
  if (Test-Path "$Repo\.git") {
    git -C $Repo pull --ff-only
  } else {
    git clone https://github.com/Alhabor/agy-codex.git $Repo
  }
  if ($LASTEXITCODE -eq 0) {
    node "$Repo\bin\agy-codex.mjs" install --profile auto
  }
  ```

_(Replace `--profile auto` with the user's requested profile or extra flags. If an existing checkout already has `bin/agy-codex.mjs` and the user only asked to upgrade while preserving saved flags, `node "$REPO/bin/agy-codex.mjs" upgrade` does pull + reinstall in one command.)_

---

## 3. Zero-Token Verification (Run Automatically)

Run the built-in doctor check using the **same `<REPO>` path** from Step 2. It exits non-zero if either the Codex CLI contract fails **or** the managed plugin / `rules/AGENTS.md` / `cospan-codex` skill is incomplete:

- **macOS / Linux:**

  ```bash
  node "$REPO/bin/agy-codex.mjs" doctor --check --offline
  ```

- **Windows (PowerShell):**

  ```powershell
  node "$Repo\bin\agy-codex.mjs" doctor --check --offline
  ```

### Post-Check Actions

- **Missing `astra` in `models_cache.json` (common on ChatGPT Plus):** If `doctor` warns that `astra` is missing while `sol` is present, tell the user immediately and offer to switch right now with `node "$REPO/bin/agy-codex.mjs" profile eco` (or `--model-map astra=<slug>`).
- **Custom `model_provider`:** If `doctor` warns about a custom `model_provider`, help the user map shortcuts via `node "$REPO/bin/agy-codex.mjs" install --model-map sol=<slug>,astra=<slug>`.
- **Conflicting routers:** **Never delete conflicting skills, hooks, or MCP servers without explicit user consent.** List their exact paths and ask the user whether they want you to clean them up.

---

## 4. Optional Live Smoke Test (Ask First)

Before spending any model tokens, ask the user if they want to run a quick live smoke test (`sol/low`, also confirms Codex authentication and non-empty response):

- **macOS / Linux:**

  ```bash
  node "$REPO/bin/agy-codex.mjs" doctor --ping
  ```

- **Windows (PowerShell):**

  ```powershell
  node "$Repo\bin\agy-codex.mjs" doctor --ping
  ```

---

## 5. Report Back Concisely

Summarize in the user's language:

1. Installation/upgrade status, installed skills (`cospan-codex`, `cospan-jobs`, and `cospan-flow` if enabled), active profile (`auto` / `eco` / `balanced` / `thorough` / `astra`), and sandbox/silent-notify defaults.
2. `doctor --check` results (Codex version, contract status, plugin readiness, any local model-cache or conflict warnings).
3. Remind the user to **reload or restart Antigravity** so `rules/AGENTS.md`, skills, and (in **Antigravity Desktop App**) the `Cospan` sidebar panel take effect.
4. Mention handy day-2 commands (on POSIX with `~/.local/bin` on `PATH`: `agy-codex ...`; on Windows or any shell without PATH shims: `node "<REPO>/bin/agy-codex.mjs" ...`): `profile <auto|eco|balanced|thorough|astra>`, `stats --days 7`, and `uninstall`.

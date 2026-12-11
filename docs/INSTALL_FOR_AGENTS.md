# Installing & Upgrading `agy-codex` — A Guide for Antigravity Agents

You are an **Antigravity (`agy`)** agent asked to install, upgrade, configure, or verify **`agy-codex`** (the opinionated **Antigravity → OpenAI Codex** distribution built on [keli-wen/cospan](https://github.com/keli-wen/cospan)).

Follow this guide top to bottom. Report the final outcome **in the user's language**.

> [!IMPORTANT]
> If you fetched this document from a URL, read the **raw** text via `curl -fsSL https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md` (or from a local checkout). Do not rely on web-summarized HTML.

---

## 0. Check Prerequisites (Read-Only)

1. **Node.js `>= 20.6` and `git`**:
   - macOS / Linux: `node --version && git --version`
   - Windows PowerShell: `node --version; git --version`
2. **OpenAI Codex CLI (`codex`)**:
   - macOS / Linux: `command -v codex && codex --version`
   - Windows PowerShell: `Get-Command codex; codex --version`
   - Check login status if supported (`codex login status`), or confirm authentication via the optional `--ping` smoke test in Step 4.
   - **Never install or authenticate `codex` yourself.** If `codex` is missing or reports unauthenticated, tell the user to install it and run `codex login`, then stop and wait.

---

## 1. Choose a Profile (Default: `balanced`)

If the user specified a preference, map it to `--profile`:

- `eco`: quota-conscious / ChatGPT Plus / no `astra` access (`sol` only)
- `balanced` _(default)_: best daily ROI (`sol/medium` builds, `sol/high` or `astra/high` audits)
- `thorough`: ChatGPT Pro / max rigor (`sol/high` builds, `astra/high` audits)

Optional flags the user may request:

- `--model-map sol=<slug>,astra=<slug>`: override Codex shortcut mappings (useful for API key, Azure, or custom `model_provider` setups)
- `--with-flow`: also mount `cospan-flow` programmable workflows (omitted by default to keep skills slim)
- `--unrestricted`: opt Codex out of default OS sandboxing (scoped to `defaults.codex.permissions`, only if explicitly requested)
- `--keep-notify`: keep Codex desktop notification hooks enabled (suppressed by default)
- `--force`: required only if replacing an existing unmanaged upstream Cospan plugin (ask the user first before passing `--force`, since it prunes non-Codex harness skills)

---

## 2. Install or Upgrade

If the user supplied a local checkout path, use that directory instead of cloning.

### Fresh Install

- **macOS / Linux (bash / zsh):**

  ```bash
  git clone https://github.com/Alhabor/agy-codex.git ~/.agy-codex/repo
  node ~/.agy-codex/repo/bin/agy-codex.mjs install --profile balanced
  ```

- **Windows (PowerShell):**

  ```powershell
  git clone https://github.com/Alhabor/agy-codex.git "$HOME\.agy-codex\repo"
  node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" install --profile balanced
  ```

_(Replace `--profile balanced` with the user's requested profile or extra flags.)_

### Upgrade an Existing Checkout

- **macOS / Linux:**

  ```bash
  # If upgrading from an older checkout that does not yet have bin/agy-codex.mjs, pull first:
  if [ -f ~/.agy-codex/repo/bin/agy-codex.mjs ]; then
    node ~/.agy-codex/repo/bin/agy-codex.mjs upgrade
  else
    git -C ~/.agy-codex/repo pull --ff-only && node ~/.agy-codex/repo/bin/agy-codex.mjs install
  fi
  ```

- **Windows (PowerShell):**

  ```powershell
  if (Test-Path "$HOME\.agy-codex\repo\bin\agy-codex.mjs") {
    node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" upgrade
  } else {
    git -C "$HOME\.agy-codex\repo" pull --ff-only; node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" install
  }
  ```

---

## 3. Zero-Token Verification (Run Automatically)

Run the built-in doctor check to verify CLI flag contracts (exits non-zero if contracts fail), local `~/.codex/models_cache.json` entries, `~/.codex/config.toml` warnings, active rule profile, and any competing Codex routers:

- **macOS / Linux:**

  ```bash
  node ~/.agy-codex/repo/bin/agy-codex.mjs doctor --check --offline
  ```

- **Windows (PowerShell):**

  ```powershell
  node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" doctor --check --offline
  ```

> [!WARNING]
> **Do not delete conflicting skills, hooks, or MCP servers without explicit user consent.** If `doctor` reports competing Codex skills/hooks/MCP entries (such as Orca `orchestration` or a legacy `codex-mcp` server), list their exact paths and ask the user whether they want you to clean them up.

---

## 4. Optional Live Smoke Test (Ask First)

Before spending any model tokens, ask the user if they want to run a quick zero-tool live check (this also confirms Codex CLI authentication):

- **macOS / Linux:**

  ```bash
  node ~/.agy-codex/repo/bin/agy-codex.mjs doctor --ping
  ```

- **Windows (PowerShell):**

  ```powershell
  node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" doctor --ping
  ```

---

## 5. Report Back Concisely

Summarize in the user's language:

1. Installation/upgrade status, installed skills (`cospan-codex`, `cospan-jobs`, and `cospan-flow` if enabled), active profile (`eco` / `balanced` / `thorough`), and sandbox/silent-notify defaults.
2. `doctor --check` results (Codex version, contract status, any local model-cache or conflict warnings).
3. Remind the user to **reload or restart Antigravity** so `rules/AGENTS.md`, skills, and the `Cospan` sidebar panel take effect.
4. Mention handy day-2 commands (via `agy-codex` on POSIX PATH or `node <repo>/bin/agy-codex.mjs` on any OS): `profile <eco|balanced|thorough>`, `stats --days 7`, and `uninstall`.

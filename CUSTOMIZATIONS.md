# AGY -> Codex Customizations (`Alhabor/agy-codex`)

This repository is a personal fork of [keli-wen/cospan](https://github.com/keli-wen/cospan) tailored for **single-direction Antigravity (AGY) -> OpenAI Codex (GPT)** workflows where the human interacts exclusively with Antigravity while Codex operates invisibly in the background.

## What Is Customized vs. Upstream

1. **Slim Antigravity Installation Flags (`cospan install --host agy`)**
   - `--targets <csv>`: Mount only specified targets (e.g., `--targets codex`) and tailor `plugin.json` `suggestedPrompts` + bundle `README.md` accordingly, keeping Antigravity's skill list clean.
   - `--no-flow`: Optionally omit `cospan-flow` when only point-to-point delegation is needed.
   - `--restricted`: Atomically merges `"permissions": "restricted"` and `"defaults.codex.disableNotify": true` into `~/.cospan/config.json` without clobbering existing user `defaults` or `mappings`.
   - `--with-agy-rule`: Bundles [`assets/agy-codex-rule.md`](./assets/agy-codex-rule.md) into `~/.gemini/config/plugins/cospan/rules/AGENTS.md` so every Antigravity session inherits the single-translator UX, explicit model/effort tiering, frontend protection, and bounded rework rules.

2. **Headless Codex Notification Suppression (`defaults.codex.disableNotify`)**
   - When enabled (default `false` in built-ins for upstream compatibility; enabled automatically by `--restricted`), `cospan` passes `-c notify=[]` on headless `codex exec` / `codex exec resume` / `ask` / `doctor --ping` invocations so background agent turns do not spam desktop notification hooks configured in `~/.codex/config.toml`.

3. **One-Command Personal Installer (`scripts/install-my-agy.sh`)**
   - Installs the slim Codex-only Antigravity plugin (`cospan-codex`, `cospan-jobs`, `cospan-flow`, `cospan_board` sidebar, and `rules/AGENTS.md`), enables restricted defaults in `~/.cospan/config.json`, and links `~/.local/bin/cospan`.

## Usage

### Install / Reinstall on macOS
```bash
bash /Users/alhabor/Projects/agy-codex/scripts/install-my-agy.sh
# Optional: omit cospan-flow
bash /Users/alhabor/Projects/agy-codex/scripts/install-my-agy.sh --no-flow
```

Reload or restart Antigravity after installing so the plugin, rule (`rules/AGENTS.md`), and `Cospan` sidebar panel activate.

### Sync Upstream Cospan Updates
```bash
cd /Users/alhabor/Projects/agy-codex
git fetch upstream
git rebase upstream/master
node tests/run.mjs tests/hosts/agy-codex-install.test.mjs tests/drivers/ tests/runtime/
bash scripts/install-my-agy.sh
```

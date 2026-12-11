# AGY → Codex Architecture & Upstream Sync (`Alhabor/agy-codex`)

This repository is a minimal-diff distribution built on top of [keli-wen/cospan](https://github.com/keli-wen/cospan) (MIT), tailored for **single-direction Antigravity (AGY) → OpenAI Codex (GPT)** workflows where the human interacts exclusively with Antigravity while Codex works invisibly in the background.

## Design Goal: Zero-Conflict Upstream Rebaseability

All distribution-specific logic lives in isolated directories (`bin/agy-codex.mjs`, `src/agy-codex/`, `tests/agy-codex/`) so upstream `cospan` updates (`codex-cli` flag updates, driver fixes, sidebar improvements, runtime bug fixes) rebase cleanly with minimal touch points.

### Isolated New Modules (Zero Upstream Overlap)

- `bin/agy-codex.mjs` — Public cross-platform CLI entrypoint (`install`, `profile`, `doctor`, `stats`, `upgrade`, `uninstall`, plus passthrough to `cospan` runtime commands).
- `src/agy-codex/rule-profiles.mjs` — De-personalized, platform-aware collaboration rule generator with 3 profiles (`eco`, `balanced`, `thorough`) and machine-readable header metadata.
- `src/agy-codex/diagnostics.mjs` — Read-only checks for `~/.codex/models_cache.json` cached slugs, `~/.codex/config.toml` settings (`[agents]` & top-level), and competing Codex routers (skills/hooks/MCP).
- `src/agy-codex/stats.mjs` — Zero-token local telemetry aggregator over retained Codex jobs in `~/.cospan/trajectories/` with live status reconciliation, repo-root grouping, cache-hit metrics, human-readable durations, and coaching hints.
- `src/agy-codex/lifecycle.mjs` — Cross-platform install, profile switch, upgrade, doctor, ownership-checked uninstall, and foreign-link-safe CLI shims (`~/.cospan/agy-codex.json`).
- `src/agy-codex/cli.mjs` — Argument parsing, formatted output, exit-code propagation, and `cospan` passthrough router.
- `tests/agy-codex/*.test.mjs` — Isolated temp-directory unit tests for all modules above.

### Minimal Hooks in Upstream `cospan` Files

1. **`package.json` & `package-lock.json`**: Publishes as `@alhabor/agy-codex`, adds `"agy-codex": "./bin/agy-codex.mjs"` to `"bin"`, points repository/homepage/bugs to `Alhabor/agy-codex`, and keeps `"version"` synced with upstream manifests.
2. **`.github/workflows/ci.yml` & `src/cli/update-check.mjs`**: Enables Ubuntu (Node 20/22), macOS (Node 22), and Windows (Node 22) CI on `main` and points update checks to `Alhabor/agy-codex`.
3. **`eslint.config.mjs`**: Adds `src/agy-codex/cli.mjs` and `src/agy-codex/lifecycle.mjs` to `ENTRY_LAYERS` so runtime and host modules cannot accidentally import entry-layer code.
4. **`src/runtime/targets/config.mjs` & `src/runtime/targets/registry.mjs`**: Adds `defaults.codex.disableNotify`, `applyRestrictedGlobalDefaults()`, `updateGlobalCodexSettings()` (scoped to `defaults.codex.permissions`), `updateGlobalCodexMappings()` (for `--model-map`), symlink-preserving atomic writes with Windows NTFS retry, and expanded POSIX package-manager fallbacks for `codex` discovery (Homebrew, Linuxbrew, Volta, Bun, pnpm, npm-global).
5. **`src/runtime/drivers/codex.mjs`, `src/runtime/jobs/worker.mjs`, `src/cli/dispatch.mjs`, `src/cli/admin.mjs`**: Propagates `disableNotify` (`-c notify=[]`) across headless `ask`, `exec`, `resume`, and `doctor --ping` invocations without touching `~/.codex/config.toml`.
6. **`src/hosts/install/installer.mjs`, `src/cli/args.mjs`, `src/cli/admin.mjs`**: Adds `--targets <csv>`, `--no-flow`, `--restricted`, `--with-agy-rule`, `--profile`, symlink-safe plugin destination guards, plus optional `agyRuleContent` and `pluginMeta` hooks on `installForAgyHost` while staying 100% compatible with upstream plugin schema tests.
7. **`assets/agy-codex-rule.md` & `scripts/install-my-agy.sh`**: Default POSIX `balanced`/`restricted` rule snapshot (installed bundles embed the absolute `node "<repo>/bin/cospan.mjs"` command prefix for zero-PATH execution) and legacy wrapper.

## Syncing Upstream `keli-wen/cospan` Updates

```bash
cd /path/to/agy-codex
# One-time setup on a fresh clone:
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/keli-wen/cospan.git
git fetch upstream
git rebase upstream/master
node tests/run.mjs tests/agy-codex/ tests/hosts/agy-codex-install.test.mjs tests/hosts/mcp-install.test.mjs tests/hosts/update-check.test.mjs tests/drivers/ tests/runtime/
node bin/agy-codex.mjs install
```

Reload or restart Antigravity if skills, `rules/AGENTS.md`, or the `Cospan` sidebar changed.

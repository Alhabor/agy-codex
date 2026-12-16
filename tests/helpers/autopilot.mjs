import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FAKE_FILES, rmTree } from './windows.mjs';

// In-process installs discover all binaries and remove managed shims even with noBinLink.
export function tempEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-autopilot-'));
  const codexHome = path.join(dir, 'codex');
  const cospanHome = path.join(dir, 'cospan');
  fs.mkdirSync(codexHome);
  fs.mkdirSync(cospanHome);
  const overrides = {
    COSPAN_HOME: cospanHome,
    COSPAN_CONFIG_DIR: cospanHome,
    AGY_CODEX_BIN_DIR: path.join(dir, 'bin'),
    CODEX_BIN: FAKE_FILES.codex,
    AGY_BIN: FAKE_FILES.agy,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  };
  const previous = Object.keys(overrides).map((key) => [key, process.env[key]]);
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmTree(dir);
  });
  return { dir, codexHome, cospanHome, env: { ...process.env } };
}

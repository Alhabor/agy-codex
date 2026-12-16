import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readAgyQuota } from '../../src/agy-codex/agy-quota.mjs';
import { closeQuotaServer } from '../../src/agy-codex/quota-process.mjs';
import { resolveTargetBinary } from '../../src/runtime/targets/registry.mjs';
import { FAKE_FILES, rmTree, writeNpmCmdShim } from '../helpers/windows.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy lookup '));
  t.after(() => rmTree(dir));
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    COSPAN_HOME: dir,
    COSPAN_CONFIG_DIR: dir,
    PATH: dir,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
    FAKE_AGY_USAGE_LOG: path.join(dir, 'calls'),
  };
  return { dir, env };
}

test('AGY usage resolves default and bare names on the supplied PATH', async (t) => {
  const { dir, env } = fixture(t);
  fs.copyFileSync(FAKE_FILES.agy, path.join(dir, 'fake.mjs'));
  for (const name of ['agy', 'custom-agy']) {
    if (name !== 'agy') env.AGY_BIN = name;
    const binary = path.join(dir, name);
    if (process.platform === 'win32') writeNpmCmdShim(dir, name, 'fake.mjs');
    else fs.writeFileSync(binary, "#!/usr/bin/env node\nimport('./fake.mjs');\n", { mode: 0o755 });
    assert.equal(
      resolveTargetBinary('agy', { env, ignorePinned: true }),
      process.platform === 'win32' ? binary + '.cmd' : binary
    );
    const result = await readAgyQuota({ env, refresh: true });
    assert.equal(result.source, 'live');
  }
  assert.deepEqual(
    fs.readFileSync(env.FAKE_AGY_USAGE_LOG, 'utf8').trim().split('\n'),
    Array(2).fill('["usage","--json"]')
  );
});

test('Windows lookup uses supplied Path, extensions and application data directories', (t) => {
  const { dir, env } = fixture(t);
  const resolve = () => resolveTargetBinary('agy', { env, platform: 'win32', ignorePinned: true });
  delete env.PATH;
  env.Path = path.join(dir, 'missing') + ';"' + dir + '"';
  env.AGY_BIN = 'custom';
  const shim = writeNpmCmdShim(dir, 'custom', 'fake.mjs');
  assert.equal(resolve(), shim);
  env.AGY_BIN = path.join(dir, 'custom');
  assert.equal(resolve(), shim);
  delete env.AGY_BIN;
  env.APPDATA = path.join(dir, 'roaming');
  const npm = path.join(env.APPDATA, 'npm');
  fs.mkdirSync(npm, { recursive: true });
  assert.equal(resolve(), null);
  const fallback = writeNpmCmdShim(npm, 'agy', 'fake.mjs');
  assert.equal(resolve(), fallback);
});

function launcher() {
  const pipe = { destroy() {} };
  return Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    stdout: pipe,
    stderr: pipe,
    unref() {},
  });
}

test('Windows cleanup attempts tree termination after launcher exit', async () => {
  const child = launcher();
  child.exitCode = 0;
  const calls = [];
  await closeQuotaServer(child, {
    windows: true,
    run(cmd, args, opts) {
      calls.push([cmd, ...args, opts.timeout]);
      return { status: 128 };
    },
  });
  assert.deepEqual(calls, [['taskkill', '/PID', '4242', '/T', '/F', 1000]]);
});

test('Windows taskkill errors trigger immediate termination and escalation', async () => {
  for (const result of [{ status: 1 }, { status: null, error: new Error('ETIMEDOUT') }]) {
    const child = launcher();
    const signals = [];
    child.kill = (signal) => {
      signals.push(signal);
      if (signal === 'SIGKILL') child.emit('exit');
    };
    // The production timers are unref'ed. Keep this simulated launcher alive until cleanup.
    const timer = setTimeout(() => {}, 1000);
    try {
      const closed = closeQuotaServer(child, { windows: true, run: () => result });
      assert.deepEqual(signals, ['SIGTERM']);
      await closed;
      assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    } finally {
      clearTimeout(timer);
    }
  }
});

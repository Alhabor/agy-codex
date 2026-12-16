import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readCodexQuota } from '../../src/agy-codex/quota.mjs';
import { PACKAGE_VERSION } from '../../src/runtime/targets/package-bin.mjs';
import { buildChildEnv, FAKE_FILES, rmTree, ROOT_DIR } from './windows.mjs';

const BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
export const NOW = Date.parse('2026-12-12T04:00:00.000Z');
export const FAKE_SERVER = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const file = name => path.join(__dirname, name);
const { mode, result, version } = JSON.parse(fs.readFileSync(file('scenario.json')));
fs.writeFileSync(file('pid'), String(process.pid));
assert.deepEqual(process.argv.slice(2), ['app-server', '--listen', 'stdio://']);
assert.equal(process.env.CODEX_HOME, file('codex home'));
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.TEST_ACCESS_TOKEN, undefined);
if (mode === 'check-env') {
  const { absent, present } = JSON.parse(fs.readFileSync(file('env-check.json')));
  for (const key of absent) assert.equal(process.env[key], undefined);
  for (const [key, value] of Object.entries(present)) assert.equal(process.env[key], value);
}
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
const input = require('node:readline').createInterface({ input: process.stdin });
if (mode === 'timeout') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
}
if (mode === 'launcher') {
  const worker = require('node:child_process').spawn(
    process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }
  );
  fs.writeFileSync(file('worker-pid'), String(worker.pid));
  worker.unref();
}
let step = 0;
input.on('line', line => {
  const msg = JSON.parse(line);
  assert.equal(msg.jsonrpc, '2.0');
  fs.appendFileSync(file('methods'), msg.method + '\n');
  if (step++ === 0) {
    assert.equal(msg.method, 'initialize');
    assert.equal(msg.id, 1);
    assert.deepEqual(msg.params, { clientInfo: { name: 'agy-codex', version }, capabilities: {} });
    if (mode === 'timeout') return;
    if (mode === 'unsupported') process.exit(2);
    if (mode === 'oversize') return process.stdout.write('x'.repeat(3 * 1024 * 1024));
    send({ id: 2, result: { rateLimits: { planType: 'out-of-order' } } });
    send({ method: 'notification', params: { secret: 'private-token' } });
    if (mode === 'initError') return send({ id: 1, error: { message: 'private-token' } });
    return send({ id: 1, result: {} });
  }
  assert.deepEqual(msg.params, {});
  if (step === 2) {
    assert.equal(msg.method, 'initialized');
    assert.equal(msg.id, undefined);
    return;
  }
  assert.equal(step, 3);
  assert.equal(msg.method, 'account/rateLimits/read');
  assert.equal(msg.id, 2);
  process.stderr.write('private-token ' + 'x'.repeat(128 * 1024));
  if (mode === 'rpcError') {
    const message = 'Bearer private-token account-secret eyJraWQ.dGVzdA.signature';
    return send({ id: 2, error: { code: -32601, message } });
  }
  const reply = Buffer.from(JSON.stringify({ id: 2, result }) + '\n');
  const split = reply.indexOf('重') + 1;
  if (!split) return process.stdout.write(reply);
  process.stdout.write(reply.subarray(0, split));
  setTimeout(() => process.stdout.write(reply.subarray(split)), 15);
});
`;

export function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-quota-')));
  t.after(() => rmTree(dir));
  const codexHome = path.join(dir, 'codex home');
  const sessionsDir = path.join(codexHome, 'sessions');
  const codexBinary = path.join(dir, 'fake-codex.cjs');
  fs.writeFileSync(codexBinary, FAKE_SERVER);
  const env = buildChildEnv(
    {
      HOME: dir,
      USERPROFILE: dir,
      CODEX_HOME: codexHome,
      COSPAN_HOME: path.join(dir, 'cospan'),
      COSPAN_CONFIG_DIR: path.join(dir, 'cospan'),
      COSPAN_NO_UPDATE_CHECK: '1',
      CODEX_BIN: codexBinary,
      AGY_BIN: FAKE_FILES.agy,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
      TEST_ACCESS_TOKEN: 'private-token',
      OPENAI_API_KEY: 'sk-test-secret',
    },
    ['COSPAN_CONFIG', 'NODE_OPTIONS']
  );
  const scenario = (result, mode = '') =>
    fs.writeFileSync(
      path.join(dir, 'scenario.json'),
      JSON.stringify({ mode, result, version: PACKAGE_VERSION })
    );
  const read = (opts = {}) => readCodexQuota({ codexHome, codexBinary, env, now: NOW, ...opts });
  const run = (...args) =>
    spawnSync(process.execPath, [BIN, ...args], {
      env,
      cwd: dir,
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
  const cli = (...args) => {
    const res = run(...args);
    assert.equal(res.status, 0, res.error?.message || res.stderr || res.stdout);
    assert.equal(res.stderr, '');
    return res.stdout;
  };
  const pidFile = path.join(dir, 'pid');
  const checkStopped = () => {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  };
  return { dir, codexHome, sessionsDir, env, scenario, read, cli, run, pidFile, checkStopped };
}

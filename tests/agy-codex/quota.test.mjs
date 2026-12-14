import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { closeQuotaServer, formatQuota, readCodexQuota } from '../../src/agy-codex/quota.mjs';
import { PACKAGE_VERSION } from '../../src/runtime/targets/package-bin.mjs';
import {
  buildChildEnv,
  FAKE_FILES,
  rmTree,
  ROOT_DIR,
  writeNpmCmdShim,
} from '../helpers/windows.mjs';

const BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
const NOW = Date.parse('2026-12-12T04:00:00.000Z');
const SECOND = NOW / 1000;
const HOUR = 3600;
const iso = (seconds) => new Date(seconds * 1000).toISOString();

const FAKE_SERVER = String.raw`#!/usr/bin/env node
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

function fixture(t) {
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
  const cli = (...args) => {
    const res = spawnSync(process.execPath, [BIN, ...args], {
      env,
      cwd: dir,
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.error?.message || res.stderr || res.stdout);
    assert.equal(res.stderr, '');
    return res.stdout;
  };
  const pidFile = path.join(dir, 'pid');
  const checkStopped = () => {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  };
  return { dir, codexHome, sessionsDir, env, scenario, read, cli, pidFile, checkStopped };
}

function liveWindow(used, minutes = 10080, reset = SECOND + 7 * 24 * HOUR) {
  return { usedPercent: used, windowDurationMins: minutes, resetsAt: reset };
}

function card(expiresAt, status = 'available') {
  return {
    id: 'RateLimitResetCredit_opaque',
    title: '完整重置',
    description: 'One full reset.',
    resetType: 'codexRateLimits',
    grantedAt: SECOND - HOUR,
    status,
    expiresAt,
  };
}

function livePayload() {
  const limits = {
    limitId: 'codex',
    limitName: 'Codex',
    planType: 'pro',
    primary: liveWindow(6),
    secondary: liveWindow(30, 300, SECOND + 5 * HOUR),
    spendControlReached: false,
    credits: { hasCredits: true, unlimited: false, balance: '7.50', token: 'private-token' },
    individualLimit: { used: 25, limit: 100, unit: 'credits', resetsAt: SECOND + 1 },
  };
  return {
    ordinaryUsageAllowed: true,
    accountId: 'account-secret',
    access_token: 'private-token',
    rateLimits: limits,
    rateLimitsByLimitId: {
      codex: limits,
      premium: { primary: null, secondary: null },
      review: { primary: liveWindow(40, 60, SECOND + HOUR) },
    },
    rateLimitResetCredits: {
      availableCount: 5,
      credits: [
        card(SECOND + 48 * HOUR + 1),
        card(SECOND + 48 * HOUR),
        card(SECOND),
        card(SECOND + HOUR, 'used'),
        card(null),
      ],
    },
  };
}

test('live handshake projects public quota fields and reaps the server', async (t) => {
  const f = fixture(t);
  f.scenario(livePayload());
  const shim = writeNpmCmdShim(f.dir, 'codex', 'fake-codex.cjs');
  const data = await f.read({
    codexBinary: shim,
    env: { ...f.env, CODEX_HOME: path.join(f.dir, 'wrong') },
  });
  assert.equal(data.ok, true, data.live_error);
  assert.equal(data.source, 'live');
  assert.equal(data.live_error, null);
  assert.equal(data.captured_at, iso(SECOND));
  assert.equal(data.plan_type, 'pro');
  assert.equal(data.ordinary_usage_allowed, true);
  assert.equal(data.spend_control_reached, false);
  assert.equal(data.rate_limit_reached_type, null);
  assert.equal(data.advisory.tier, 'abundant');
  assert.deepEqual(
    data.windows.map((w) => [w.bucket, w.slot, w.remaining_percent]),
    [
      ['codex', 'primary', 94],
      ['codex', 'secondary', 70],
      ['review', 'primary', 60],
    ]
  );
  const { pacing: w0Pacing, ...w0 } = data.windows[0];
  assert.deepEqual(w0, {
    bucket: 'codex',
    limit_name: 'Codex',
    slot: 'primary',
    window_minutes: 10080,
    used_percent: 6,
    remaining_percent: 94,
    resets_at: iso(SECOND + 7 * 24 * HOUR),
    resets_at_epoch: SECOND + 7 * 24 * HOUR,
    resets_in_seconds: 7 * 24 * HOUR,
    expired: false,
  });
  assert.equal(w0Pacing.status, 'balanced');
  assert.equal(w0Pacing.remaining_days, 7);
  assert.deepEqual(data.credits, { has_credits: true, unlimited: false, balance: '7.50' });
  assert.deepEqual(data.individual_limit, {
    used: 25,
    limit: 100,
    unit: 'credits',
    remaining_percent: 75,
    resets_at: iso(SECOND + 1),
    resets_at_epoch: SECOND + 1,
    resets_in_seconds: 1,
    expired: false,
  });
  const cards = data.reset_credits;
  assert.equal(cards.available_count, 5);
  assert.equal(cards.expiring_soon_count, 1);
  assert.equal(cards.next_expiring_at, iso(SECOND + 48 * HOUR));
  assert.deepEqual(cards.credits[1], {
    status: 'available',
    reset_type: 'codexRateLimits',
    title: '完整重置',
    description: 'One full reset.',
    granted_at: iso(SECOND - HOUR),
    expires_at: iso(SECOND + 48 * HOUR),
    expires_in_seconds: 48 * HOUR,
    expired: false,
    expiring_soon: true,
  });
  assert.equal(cards.credits[2].expired, true);
  assert.equal(cards.credits[2].expires_in_seconds, 0);
  assert.equal(cards.credits[4].expires_in_seconds, null);
  assert.match(data.advisory.notes.join(' '), /1 reset credit expires within 48h/u);
  assert.match(data.advisory.notes.join(' '), /secondary resets within 24h/u);
  const output = formatQuota(data);
  assert.match(output, /codex 7d: 94% remaining \(6% used\) · resets in 7d/u);
  assert.match(output, /Extra credits: 7\.50/u);
  assert.match(output, /Reset credits: 5 available/u);
  assert.match(output, /完整重置 .*expires in 2d .*\[EXPIRING SOON\]/u);
  assert.match(output, /Advisory: abundant · suggested effort: normal\/high/u);
  assert.doesNotMatch(
    JSON.stringify(data) + output,
    /accountId|account-secret|RateLimitResetCredit_|"id"|private-token|sk-test-secret/u
  );
  assert.equal(
    fs.readFileSync(path.join(f.dir, 'methods'), 'utf8'),
    'initialize\ninitialized\naccount/rateLimits/read\n'
  );
  f.checkStopped();
});

function cachedLimits(used = 65, reset = SECOND + 6 * HOUR) {
  return {
    limit_id: 'codex',
    limit_name: 'Standard',
    plan_type: 'plus',
    primary: { used_percent: used, window_minutes: 300, resets_at: reset },
    secondary: null,
    credits: { has_credits: false, unlimited: false, balance: '0' },
    individual_limit: { used: 2, limit: 4, unit: 'requests', resets_at: reset },
    spend_control_reached: false,
    rate_limit_reached_type: null,
  };
}

function event(rate_limits, timestamp = iso(SECOND - 60)) {
  const payload = { type: 'token_count', rate_limits };
  return JSON.stringify({ type: 'event_msg', timestamp, payload });
}

function rollout(dir, name, lines, modified = SECOND) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.join('\n'));
  fs.utimesSync(file, modified, modified);
  return file;
}

function seedRollouts(dir) {
  const day = path.join(dir, '2026', '12', '12');
  const old = event(cachedLimits(90), iso(SECOND - 120));
  rollout(path.join(dir, '2026', '11', '30'), 'old.jsonl', [old], SECOND + 60);
  rollout(day, 'rollout-a.jsonl', [event(cachedLimits(50))], SECOND - 30);
  rollout(day, 'rollout-b.jsonl', [
    event(cachedLimits(10)),
    event(cachedLimits()),
    event({ ...cachedLimits(), limit_id: 'premium', primary: null, individual_limit: null }),
    event(null),
    event(cachedLimits(1)).replace('event_msg', 'response_item'),
    event(cachedLimits(1)).replace('token_count', 'other'),
    '{"payload":{"type":"token_count"',
  ]);
  rollout(day, 'rollout-c.jsonl', [event(null), event({})], SECOND + 1);
  rollout(day, 'rollout-d.jsonl.zst', [event(cachedLimits(99))], SECOND + 2);
}

for (const [mode, error] of [
  ['missing', /not found/iu],
  ['unsupported', /closed/iu],
  ['initError', /initialize RPC error/u],
  ['rpcError', /RPC error \(-32601\)/u],
  ['empty', /ChatGPT rate limits/u],
  ['timeout', /timed out/u],
  ['oversize', /too large/u],
]) {
  test(`live ${mode} uses the latest snapshot without echoing secrets`, async (t) => {
    const f = fixture(t);
    const sessionsDir = path.join(f.dir, 'alternate');
    seedRollouts(sessionsDir);
    f.scenario({ accountId: 'account-secret', rateLimits: {} }, mode);
    const data = await f.read({
      sessionsDir,
      ...(mode === 'missing' && { codexBinary: path.join(f.dir, 'not-a-binary') }),
      ...(mode === 'timeout' && { timeoutMs: 1200 }),
    });
    assert.equal(data.source, 'offline_cache');
    assert.equal(data.ok, true);
    assert.match(data.live_error, error);
    assert.equal(data.captured_at, iso(SECOND - 60));
    assert.equal(data.reset_credits, null);
    assert.equal(data.windows[0].remaining_percent, 35);
    assert.equal(data.advisory.tier, 'moderate');
    assert.doesNotMatch(
      JSON.stringify(data) + formatQuota(data),
      /private-token|account-secret|eyJ/u
    );
    if (mode !== 'missing') f.checkStopped();
  });
}

test('offline skips the binary and reads snake_case fields from a bounded tail', async (t) => {
  const f = fixture(t);
  const limits = cachedLimits(6);
  limits.secondary = { used_percent: 100, window_minutes: 10080, resets_at: SECOND };
  rollout(f.sessionsDir, 'rollout.jsonl', ['x'.repeat(5 * 1024 * 1024), event(limits)]);
  const data = await f.read({ offline: true, now: NOW + 500 });
  assert.equal(fs.existsSync(f.pidFile), false);
  assert.equal(data.source, 'offline_cache');
  assert.equal(data.live_error, null);
  assert.equal(data.plan_type, 'plus');
  assert.equal(data.ordinary_usage_allowed, null);
  assert.equal(data.spend_control_reached, false);
  assert.equal(data.reset_credits, null);
  assert.deepEqual(data.credits, { has_credits: false, unlimited: false, balance: '0' });
  assert.equal(data.individual_limit.remaining_percent, 50);
  assert.equal(data.individual_limit.resets_in_seconds, 6 * HOUR);
  assert.equal(data.windows[0].limit_name, 'Standard');
  assert.equal(data.windows[0].window_minutes, 300);
  assert.equal(data.windows[0].remaining_percent, 94);
  assert.equal(data.windows[1].expired, true);
  assert.equal(data.windows[1].resets_in_seconds, 0);
  assert.equal(data.advisory.tier, 'abundant');
  assert.match(formatQuota(data), /Reset credits: unavailable offline/u);
  assert.match(data.advisory.notes.join(' '), /without --offline.*reset credits/u);
  assert.doesNotMatch(formatQuota(data), /Extra credits/u);
});

test('an expired cache stays unknown even with unlimited credits', async (t) => {
  const f = fixture(t);
  const limits = cachedLimits(1, SECOND - 1);
  for (const unlimited of [false, true]) {
    limits.credits.unlimited = unlimited;
    rollout(f.sessionsDir, 'rollout.jsonl', [event(limits)]);
    const data = await f.read({ offline: true });
    assert.equal(data.windows[0].expired, true);
    assert.equal(data.advisory.tier, 'unknown');
    assert.match(formatQuota(data), /reset passed .*stale/u);
  }
});

test('offline skips symlinks, compressed files and old or unrelated data', async (t) => {
  const f = fixture(t);
  const read = () => f.read({ offline: true });
  assert.equal((await read()).source, 'unavailable');
  const snapshot = [event(cachedLimits())];
  const nested = path.join(f.sessionsDir, 'other');
  rollout(nested, 'rollout.jsonl', snapshot);
  rollout(f.sessionsDir, 'rollout.jsonl.zst', snapshot);
  const outside = path.join(f.dir, 'outside');
  const file = rollout(outside, 'rollout.jsonl', snapshot);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(outside, path.join(f.sessionsDir, '2027'), type);
  if (process.platform !== 'win32') fs.symlinkSync(file, path.join(f.sessionsDir, 'link.jsonl'));
  const empty = await read();
  assert.equal(empty.ok, false);
  assert.equal(empty.source, 'unavailable');
  assert.equal(empty.captured_at, null);
  assert.equal(empty.advisory.tier, 'unknown');
  assert.deepEqual(empty.windows, []);
  assert.equal(empty.live_error, null);
  rollout(f.sessionsDir, 'older.jsonl', snapshot, SECOND - 1);
  for (let i = 0; i < 25; i++) rollout(f.sessionsDir, `${i}.jsonl`, [event(null)], SECOND + i);
  assert.equal((await read()).source, 'unavailable');
  assert.equal(fs.existsSync(f.pidFile), false);
});

test('advisory uses clamped minimum remaining quota and flags near resets', async (t) => {
  const f = fixture(t);
  for (const [used, left, tier] of [
    [-2, 100, 'abundant'],
    [6, 94, 'abundant'],
    [50, 50, 'moderate'],
    [65, 35, 'moderate'],
    [80, 20, 'tight'],
    [85, 15, 'tight'],
    [100, 0, 'exhausted'],
    [110, 0, 'exhausted'],
  ]) {
    const limits = cachedLimits(used);
    limits.secondary = { used_percent: 0, window_minutes: 10080, resets_at: null };
    rollout(f.sessionsDir, 'rollout.jsonl', [event(limits)]);
    const data = await f.read({ offline: true });
    assert.equal(data.windows[0].used_percent, 100 - left);
    assert.equal(data.windows[0].remaining_percent, left);
    assert.equal(data.advisory.tier, tier);
    if (tier === 'tight') assert.match(data.advisory.notes.join(' '), /within 6h/u);
  }
});

test('explicit limits override unlimited credits and reset cards', async (t) => {
  const f = fixture(t);
  const limits = { primary: liveWindow(85), credits: { unlimited: true } };
  const payload = {
    rateLimits: limits,
    rateLimitsByLimitId: {},
    rateLimitResetCredits: { availableCount: 1, credits: [card(SECOND + 49 * HOUR)] },
  };
  f.scenario(payload);
  assert.equal((await f.read()).advisory.tier, 'abundant');
  const expired = { ...limits, primary: liveWindow(6, 300, SECOND) };
  for (const override of [
    { ordinaryUsageAllowed: false },
    { ordinaryUsageAllowed: false, rateLimits: expired },
    { rateLimits: { ...expired, spendControlReached: true } },
    { rateLimits: { ...expired, rateLimitReachedType: 'workspace' } },
    { rateLimits: { spendControlReached: true } },
    { rateLimits: { ...limits, primary: liveWindow(100) } },
  ]) {
    f.scenario({ ...payload, ...override });
    const data = await f.read();
    assert.equal(data.advisory.tier, 'exhausted');
    assert.match(data.advisory.notes.join(' '), /available.*Read-only.*no credit redeemed/u);
  }
});

test(
  'minimal PATH supports an env-node launcher without a file extension',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const f = fixture(t);
    const codexBinary = path.join(f.dir, 'codex');
    fs.writeFileSync(codexBinary, FAKE_SERVER, { mode: 0o755 });
    f.scenario({ rateLimits: { primary: liveWindow(6) } });
    const data = await f.read({ codexBinary, env: { ...f.env, PATH: f.dir } });
    assert.equal(data.source, 'live', data.live_error);
    assert.equal(data.reset_credits, null);
  }
);

test(
  'POSIX app-server launcher cannot leave a worker in its private process group',
  { skip: process.platform === 'win32' },
  async (t) => {
    const f = fixture(t);
    f.scenario({ rateLimits: { primary: liveWindow(6) } }, 'launcher');
    const data = await f.read();
    const worker = Number(fs.readFileSync(path.join(f.dir, 'worker-pid'), 'utf8'));
    assert.ok(Number.isSafeInteger(worker) && worker > 1);
    try {
      assert.equal(data.source, 'live', data.live_error);
      f.checkStopped();
      for (let i = 0; i < 20; i++) {
        process.kill(worker, 0);
        await delay(50);
      }
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    } finally {
      try {
        process.kill(worker, 'SIGKILL');
      } catch {}
    }
    assert.fail('The app-server worker survived launcher shutdown');
  }
);

test('quota CLI returns clean JSON and allows selecting a different offline session tree', (t) => {
  const f = fixture(t);
  f.scenario(livePayload());
  const output = f.cli('quota', '--json');
  assert.doesNotMatch(output, /account-secret|private-token|RateLimitResetCredit_/u);
  assert.equal(JSON.parse(output).source, 'live');
  f.checkStopped();
  fs.unlinkSync(f.pidFile);
  const sessionsDir = path.join(f.dir, 'synthetic sessions');
  seedRollouts(sessionsDir);
  const text = f.cli('quota', '--offline', '--codex-sessions-dir', sessionsDir);
  assert.match(text, /Codex quota \(offline cache\) · plan: plus/u);
  assert.match(text, /codex 5h: 35% remaining/u);
  assert.match(text, /Reset credits: unavailable offline/u);
  assert.equal(fs.existsSync(f.pidFile), false);
  assert.match(f.cli('--help'), /agy-codex quota \[--offline\] \[--json\] \[--codex-sessions-dir/u);
});

test('known IDs and credentials cannot leak through public fields or advisory notes', async (t) => {
  const f = fixture(t);
  const raw = livePayload();
  const [one, two, three] = raw.rateLimitResetCredits.credits;
  one.id = 'opaque.[42]';
  one.title = `Granted to ${raw.accountId}`;
  two.description = `Use ${one.id} here`;
  three.description = 'eyJraWQ.dGVzdA.signature';
  three.title = 'sk-private-key';
  raw.rateLimits.limitName = 'Bearer private-bearer';
  raw.rateLimitsByLimitId['private-bearer'] = { primary: liveWindow(100) };
  f.scenario(raw);
  const data = await f.read();
  assert.equal(data.source, 'live');
  const output = JSON.stringify(data) + formatQuota(data);
  assert.doesNotMatch(output, /opaque|account-secret|eyJ|sk-private|private-bearer/u);
});

test('offline compares captures across resumed sessions before using file mtimes', async (t) => {
  const f = fixture(t);
  const month = path.join(f.sessionsDir, '2026', '12');
  const resumed = event(cachedLimits(100), iso(SECOND - 1));
  rollout(path.join(month, '11'), 'resumed.jsonl', [resumed], SECOND - 1);
  rollout(path.join(month, '12'), 'new.jsonl', [event(cachedLimits(2))], SECOND);
  const data = await f.read({ offline: true });
  assert.equal(data.captured_at, iso(SECOND - 1));
  assert.equal(data.windows[0].used_percent, 100);
  assert.equal(data.advisory.tier, 'exhausted');
  rollout(f.sessionsDir, 'undated.jsonl', [event(cachedLimits(50), null)], SECOND + 1);
  assert.equal((await f.read({ offline: true })).windows[0].used_percent, 50);
});

test('partial feature maps preserve ordinary limits and separate auxiliary warnings', async (t) => {
  const f = fixture(t);
  const rateLimits = { limitId: 'codex', primary: liveWindow(1) };
  const review = { primary: liveWindow(100) };
  const rateLimitsByLimitId = { codex: rateLimits, review, images: { primary: liveWindow(85) } };
  f.scenario({ ordinaryUsageAllowed: true, rateLimits, rateLimitsByLimitId });
  const data = await f.read();
  assert.equal(data.windows.length, 3);
  assert.equal(data.advisory.tier, 'abundant');
  assert.match(formatQuota(data), /'review' is exhausted \(0% remaining\)/u);
  assert.match(formatQuota(data), /'images' is tight \(15% remaining\)/u);
  rateLimits.primary = liveWindow(100);
  f.scenario({ rateLimits, rateLimitsByLimitId: { review: { primary: liveWindow(0) } } });
  const partial = await f.read();
  assert.equal(partial.windows.find((w) => w.bucket === 'codex').remaining_percent, 0);
  assert.equal(partial.advisory.tier, 'exhausted');
});

test('missing reset credit details differ from a confirmed empty list', async (t) => {
  const f = fixture(t);
  for (const [availableCount, credits, expected] of [
    [3, null, null],
    [0, [], 0],
  ]) {
    f.scenario({ rateLimitResetCredits: { availableCount, credits } });
    const data = await f.read();
    const cards = data.reset_credits;
    assert.equal(cards.details_available, credits !== null);
    assert.equal(cards.expiring_soon_count, expected);
    assert.equal(cards.next_expiring_at, null);
    assert.deepEqual(cards.credits, []);
    const note = '3 available (expiry details unavailable)';
    assert.equal(formatQuota(data).includes(note), credits === null);
  }
});

test('the clock is sampled after the RPC for both live and fallback results', async (t) => {
  const f = fixture(t);
  const methods = path.join(f.dir, 'methods');
  t.mock.method(Date, 'now', () => (fs.existsSync(methods) ? NOW + 2000 : NOW));
  f.scenario({ rateLimits: { primary: liveWindow(6, 300, SECOND + 1) } });
  const live = await f.read({ now: undefined });
  assert.equal(live.captured_at, iso(SECOND + 2));
  assert.equal(live.windows[0].expired, true);
  fs.unlinkSync(methods);
  f.scenario({}, 'rpcError');
  rollout(f.sessionsDir, 'cached.jsonl', [event(cachedLimits(6, SECOND + 1))]);
  assert.equal((await f.read({ now: undefined })).advisory.tier, 'unknown');
});

test('Windows stops the launcher tree before stdin EOF', async () => {
  const calls = [];
  const pipe = { destroy() {} };
  const child = { pid: 123, exitCode: null, signalCode: null, stdout: pipe, stderr: pipe };
  child.stdin = { end: () => calls.push('EOF') };
  child.once = (_, done) => done();
  child.stdin.destroy = child.unref = () => {};
  const run = (cmd, args, opts) => calls.push([cmd, ...args, opts.windowsHide]);
  await closeQuotaServer(child, { windows: true, run });
  assert.deepEqual(calls, [['taskkill', '/PID', '123', '/T', '/F', true], 'EOF']);
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acknowledgeCodexQuotaAlert,
  buildHeartbeatNotice,
  seedCodexModelWatch,
} from '../../src/agy-codex/autopilot.mjs';
import { isSafeWatchToken, readWatchScope } from '../../src/agy-codex/watch.mjs';
import {
  balanceTargets,
  computeWindowPacing,
  bothConstrainedAlert,
} from '../../src/agy-codex/balance.mjs';
import {
  emitPassiveCodexHeartbeat,
  formatQuota,
  readCodexQuota,
} from '../../src/agy-codex/quota.mjs';
import { buildChildEnv, FAKE_FILES, ROOT_DIR, rmTree } from '../helpers/windows.mjs';

const WEEK = 7 * 86400;
function agyWindow(slot, remaining, left) {
  const row = {
    slot,
    window_minutes: slot === '5h' ? 300 : 10080,
    remaining_percent: remaining,
    used_percent: 100 - remaining,
    resets_in_seconds: left,
    expired: false,
  };
  return { ...row, pacing: computeWindowPacing(row, { agy: true }) };
}

test('AGY short windows use their own pressure, near-reset and idle boundaries', () => {
  for (const [left, remaining, status] of [
    [null, 100, 'surplus'],
    [3600, 0, 'exhausted'],
    [1800, 7, 'tight'],
    [1800, 8, 'conserve'],
    [1801, 15, 'tight'],
    [7200, 30, 'conserve'],
    [15000, 50, 'conserve'],
    [3600, 59, 'balanced'],
    [3600, 60, 'surplus'],
  ]) {
    assert.equal(agyWindow('5h', remaining, left).pacing.status, status);
  }
});

test('weekly differences steer work unless urgency overrides the split', () => {
  const windows = [agyWindow('weekly', 53, WEEK / 2)];
  assert.equal(windows[0].pacing.headroom_vs_pace, 3);
  for (const [posture, headroom, remaining, target, bias] of [
    ['balanced', 9, 100, 48, 'codex_lean'],
    ['balanced', -2, 100, 70, 'agy_lean'],
    ['balanced', 3, 100, 60, 'even'],
    ['balanced', 35, 100, 20, 'codex_lean'],
    ['balanced', -20, 100, 90, 'agy_lean'],
    ['balanced', 1, 12, 5, 'codex_lean'],
    ['surplus', 9, 0, 0, 'codex_only'],
    ['surplus', -12, 100, 90, 'agy_lean'],
    ['balanced', 7.9, 100, 50, 'even'],
    ['balanced', 8, 100, 50, 'codex_lean'],
    ['conserve', -7, 0, 0, 'codex_only'],
    ['conserve', -7, 12, 5, 'codex_lean'],
    ['tight', -9, 100, 95, 'agy_lean'],
    ['exhausted', null, 100, 100, 'agy_only'],
    ['tight', -5, 0, null, 'conserve_both'],
    ['exhausted', null, 12, null, 'conserve_both'],
    ['tight', 0, 15, null, 'conserve_both'],
    ['exhausted', null, 0, null, 'conserve_both'],
  ]) {
    const agy = {
      ok: true,
      group: 'gemini',
      windows: [...windows, agyWindow('5h', remaining, 7200)],
    };
    const result = balanceTargets({ posture, headroom_vs_pace: headroom }, agy);
    assert.equal(result.balance.mode, 'dual_side');
    assert.equal(result.balance.bias, bias);
    assert.equal(result.agy_share_target, target);
    assert.equal(result.balance.agy_share_target, target);
    assert.equal(result.offload_routine, ['codex_lean', 'codex_only'].includes(bias));
    if (target === null) assert.equal(result.fanout, 'pause');
  }
  for (const agy of [null, { ok: false }, { ok: true, stale: true, windows }]) {
    const fallback = balanceTargets({ posture: 'surplus' }, agy);
    assert.equal(fallback.balance.mode, 'single_side');
    assert.equal(fallback.agy_share_target, 40);
    assert.equal(fallback.offload_routine, true);
  }
});

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-balance-'));
  t.after(() => rmTree(dir));
  const codexHome = path.join(dir, 'codex');
  const log = path.join(dir, 'usage.log');
  const now = Math.floor(Date.now() / 1000) * 1000;
  const reset = now / 1000 + WEEK / 2;
  const weekly = {
    window: 'weekly',
    remaining_fraction: 0.53,
    reset_time: new Date(reset * 1000).toISOString(),
  };
  const five = {
    window: '5h',
    remaining_fraction: 0,
    reset_time: new Date(now + 7200000).toISOString(),
  };
  const groups = [
    { name: 'Gemini Models', buckets: [weekly, { window: '5h', remaining_fraction: 1 }] },
    { name: 'Claude and GPT models', buckets: [weekly, five] },
  ];
  const env = buildChildEnv(
    {
      HOME: dir,
      USERPROFILE: dir,
      CODEX_HOME: codexHome,
      COSPAN_HOME: dir,
      COSPAN_CONFIG_DIR: dir,
      COSPAN_NO_UPDATE_CHECK: '1',
      COSPAN_AGY_PLUGINS_DIR: path.join(dir, 'plugins'),
      AGY_CODEX_BIN_DIR: path.join(dir, 'bin'),
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: path.join(dir, 'absent'),
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
      FAKE_AGY_USAGE_LOG: log,
      FAKE_AGY_USAGE_JSON: JSON.stringify({
        status: 'SUCCESS',
        command: { name: 'usage', data: { groups } },
      }),
    },
    ['COSPAN_CONFIG', 'COSPAN_HEARTBEAT', 'NODE_OPTIONS']
  );
  const previous = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = previous;
  });
  const sessions = path.join(codexHome, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  function usage(used) {
    const primary = { window_minutes: 10080, used_percent: used, resets_at: reset };
    const payload = { type: 'token_count', rate_limits: { limit_id: 'codex', primary } };
    const event = { type: 'event_msg', timestamp: new Date(now).toISOString(), payload };
    fs.writeFileSync(path.join(sessions, 'rollout-1.jsonl'), JSON.stringify(event) + '\n');
  }
  usage(41);
  const options = { env, now, codexHome, includeAgy: true, codexBinary: env.CODEX_BIN };
  const run = (...args) =>
    spawnSync(process.execPath, [path.join(ROOT_DIR, 'bin', 'agy-codex.mjs'), ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
  return {
    options,
    usage,
    run,
    cli: (...args) => run('quota', ...args),
    calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').length,
  };
}

test('dual reports isolate groups and combine pressure into one alert', async (t) => {
  const { options, usage } = setup(t);
  const report = await readCodexQuota(options);
  assert.equal(report.pacing.headroom_vs_pace, 9);
  assert.equal(report.autopilot.balance.delta, 6);
  assert.equal(report.autopilot.agy_share_target, 48);
  assert.match(formatQuota(report), /AGY quota .*gemini.*weekly 53%/u);
  const third = { ...options, offline: true, agyGroup: '3p' };
  const limited = await readCodexQuota(third);
  assert.equal(limited.autopilot.balance.group, '3p');
  assert.equal(limited.autopilot.balance.bias, 'codex_only');
  assert.equal(limited.autopilot.agy_share, 'none');
  usage(100);
  const both = await readCodexQuota(third);
  const auto = both.autopilot;
  assert.equal(auto.posture, 'exhausted');
  assert.deepEqual(auto.recommended, { quick: null, build: null, complex: null, audit: null });
  assert.equal(auto.ask_user.length, 1);
  const id = auto.ask_user[0].alert_id;
  assert.match(id, /^quota:both_constrained:/u);
  const compact = formatQuota(both, { compact: true });
  assert.match(compact, /Balance: dual_side .*conserve_both/u);
  assert.doesNotMatch(compact, /null%|Keep work in Antigravity/u);
  acknowledgeCodexQuotaAlert({ ...options, id });
  assert.deepEqual((await readCodexQuota(third)).autopilot.ask_user, []);
});

test('passive notices dedupe by group and bias and never launch AGY', async (t) => {
  const { options, calls } = setup(t);
  fs.writeFileSync(
    path.join(options.codexHome, 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] })
  );
  seedCodexModelWatch(options);
  const report = await readCodexQuota(options);
  const scope = { seeded: true };
  const notice = buildHeartbeatNotice(report, scope);
  scope.last_heartbeat = notice;
  assert.equal(buildHeartbeatNotice(report, scope), null);
  report.autopilot.balance.group = '3p';
  assert.notEqual(buildHeartbeatNotice(report, scope).signature, notice.signature);
  report.autopilot.balance.group = 'gemini';
  report.autopilot.balance.bias = 'agy_lean';
  assert.notEqual(buildHeartbeatNotice(report, scope).signature, notice.signature);
  const lines = [];
  const beat = (agyGroup) =>
    emitPassiveCodexHeartbeat(
      { target: 'codex' },
      {
        ...options,
        agyGroup,
        write: (line) => lines.push(line),
      }
    );
  assert.equal(await beat('gemini'), true);
  assert.equal(await beat('gemini'), false);
  assert.equal(await beat('3p'), true);
  assert.match(lines[1], /3p: codex_only/u);
  assert.equal(calls(), 1);
});

test('quota CLI validates selection, refreshes on request and skips AGY when disabled', (t) => {
  const { cli, calls, options } = setup(t);
  const read = (...args) => {
    const result = cli('--json', ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.match(cli('--agy-group', 'all').stderr, /--agy-group must be/u);
  assert.equal(read().agy.source, 'live');
  assert.equal(read('--agy-group', '3p', '--offline').autopilot.balance.bias, 'codex_only');
  assert.equal(read('--refresh').agy.source, 'live');
  assert.equal(read('--codex-only').autopilot.balance.mode, 'single_side');
  assert.equal(calls(), 2);
  options.env.AGY_BIN = path.join(options.env.HOME, 'missing-agy');
  const failed = read('--refresh');
  assert.equal(failed.agy.source, 'unavailable');
  assert.equal(failed.autopilot.balance.mode, 'single_side');
});

test('doctor tolerates missing AGY and uninstall removes the quota cache', (t) => {
  const { run, options, calls } = setup(t);
  const { env } = options;
  env.CODEX_BIN = FAKE_FILES.codex;
  const check = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  };
  check('install', '--no-bin-link');
  check('quota', '--refresh');
  const cache = path.join(env.COSPAN_HOME, 'agy-quota-cache.json');
  assert.ok(fs.existsSync(cache));
  env.AGY_BIN = path.join(env.HOME, 'missing-agy');
  const text = check('doctor', '--offline', '--check', '--quota');
  assert.match(text, /AGY quota .*gemini, cache/u);
  assert.match(text, /Balance: dual_side/u);
  assert.equal(calls(), 1);
  check('uninstall');
  assert.equal(fs.existsSync(cache), false);
  check('install', '--no-bin-link');
  const fallback = check('doctor', '--check', '--quota');
  assert.match(fallback, /AGY quota .*unavailable/u);
  assert.match(fallback, /Balance: single_side/u);
});

test('unknown Codex respects AGY exhaustion and tight pressure at low confidence', async (t) => {
  const { options } = setup(t);
  const missing = { ...options, sessionsDir: path.join(options.codexHome, 'no-sessions') };
  const normal = await readCodexQuota(missing);
  assert.equal(normal.autopilot.posture, 'unknown');
  assert.equal(normal.autopilot.balance.mode, 'single_side');
  assert.equal(normal.autopilot.agy_share_target, 60);
  assert.equal(normal.autopilot.agy_share, 'primary');
  const third = { ...missing, agyGroup: '3p' };
  const { autopilot } = await readCodexQuota({ ...third, offline: true });
  assert.equal(autopilot.confidence, 'low');
  assert.equal(autopilot.balance.bias, 'codex_only');
  assert.equal(autopilot.agy_share_target, 0);
  assert.equal(autopilot.balance.reason, 'AGY quota exhausted (Codex quota unavailable).');
  const weekly = agyWindow('weekly', 10, WEEK / 2);
  const tight = balanceTargets(
    { posture: 'unknown' },
    { ok: true, group: 'gemini', windows: [weekly] }
  );
  assert.equal(tight.agy_share_target, 5);
  assert.equal(tight.balance.bias, 'codex_lean');
  assert.equal(tight.balance.reason, 'AGY quota tight (Codex quota unavailable).');
});

test('stale weekly data never masks short pressure or contributes headroom', () => {
  for (const remaining of [0, 10]) {
    const weekly = { ...agyWindow('weekly', 80, WEEK / 2), expired: true };
    const agy = { ok: true, stale: true, windows: [weekly, agyWindow('5h', remaining, 7200)] };
    const limited = balanceTargets({ posture: 'exhausted', headroom_vs_pace: 2 }, agy);
    assert.equal(limited.balance.bias, 'conserve_both');
    assert.equal(limited.balance.agy_headroom, null);
    assert.equal(limited.balance.delta, null);
  }
});

test('both-constrained keys sort numerically and stay deterministic and ackable', () => {
  const key = (epochs) =>
    bothConstrainedAlert(
      {
        group: '3p',
        windows: epochs.map((epoch) => ({
          pacing: { status: 'tight' },
          resets_at_epoch: epoch,
        })),
      },
      { resets_at_epoch: 100.95 }
    ).alert_id;
  assert.equal(key([11.9, 11.2, 100, 2.1, null]), 'quota:both_constrained:3p-2-11-100');
  const epochs = Array.from({ length: 80 }, (_, i) => i + 1200000000);
  const bounded = key(epochs);
  assert.equal(key(epochs.reverse()), bounded);
  assert.ok(bounded.length <= 120 && isSafeWatchToken(bounded));
});

test('heartbeats persist cleared and silent routes before the same limit returns', async (t) => {
  const { options, usage, calls } = setup(t);
  usage(48);
  fs.writeFileSync(
    path.join(options.codexHome, 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] })
  );
  seedCodexModelWatch(options);
  const lines = [];
  const beat = (agyGroup, now) =>
    emitPassiveCodexHeartbeat(
      { target: 'codex' },
      {
        ...options,
        agyGroup,
        now,
        write: (line) => lines.push(line),
      }
    );
  const signature = () => readWatchScope(options).last_heartbeat.signature;
  let now = options.now;
  await readCodexQuota(options);
  assert.equal(await beat('3p', now), true);
  assert.match(signature(), /^balanced\|dual_side\|3p\|codex_only\|/u);
  now += 600000;
  assert.equal(await beat('3p', now), true);
  assert.match(lines.at(-1), /AGY 3p: cleared -> single_side/u);
  assert.match(signature(), /^balanced\|single_side\|3p\|single_side\|/u);
  assert.equal(await beat('3p', now), false);
  await readCodexQuota({ ...options, now });
  assert.equal(await beat('3p', now), true);
  assert.equal(await beat('gemini', now), true);
  assert.match(lines.at(-1), /AGY 3p: cleared -> even/u);
  usage(41);
  assert.equal(await beat('gemini', now), true);
  assert.match(lines.at(-1), /gemini: codex_lean/u);
  const count = lines.length;
  usage(48);
  assert.equal(await beat('gemini', now), false);
  assert.match(signature(), /\|gemini\|even\|/u);
  assert.equal(lines.length, count);
  usage(41);
  assert.equal(await beat('gemini', now), true);
  now += 600000;
  assert.equal(await beat('gemini', now), false);
  assert.match(signature(), /\|single_side\|gemini\|single_side\|/u);
  await readCodexQuota({ ...options, now });
  assert.equal(await beat('gemini', now), true);
  assert.equal(calls(), 3);
});

test('AGY display rounds to tenths without altering the JSON percentages', async (t) => {
  const { options } = setup(t);
  const raw = JSON.parse(options.env.FAKE_AGY_USAGE_JSON);
  raw.command.data.groups[0].buckets[0].remaining_fraction = 0.60824;
  options.env.FAKE_AGY_USAGE_JSON = JSON.stringify(raw);
  const report = await readCodexQuota(options);
  for (const compact of [false, true]) {
    assert.match(formatQuota(report, { compact }), /weekly 60\.8% left.*5h 100% left/u);
  }
  assert.equal(report.agy.windows[0].remaining_percent, 60.824);
});

test('overpace alert aligns with codex_only when AGY is exhausted', async (t) => {
  const { options } = setup(t);
  const reset = options.now / 1000 + (2 * WEEK) / 3;
  const primary = { window_minutes: 10080, used_percent: 60, resets_at: reset };
  const payload = { type: 'token_count', rate_limits: { limit_id: 'codex', primary } };
  const event = { type: 'event_msg', timestamp: new Date(options.now).toISOString(), payload };
  fs.writeFileSync(
    path.join(options.codexHome, 'sessions', 'rollout-1.jsonl'),
    JSON.stringify(event) + '\n'
  );
  const report = await readCodexQuota({ ...options, agyGroup: '3p' });
  assert.equal(report.autopilot.posture, 'conserve');
  assert.equal(report.autopilot.balance.bias, 'codex_only');
  assert.equal(report.autopilot.offload_routine, true);
  const alert = report.autopilot.ask_user.find((item) => item.kind === 'quota_overpace');
  assert.ok(alert);
  assert.match(alert.reason, /while AGY \(3p\) is exhausted/u);
  assert.doesNotMatch(alert.suggested_action, /reserve Codex for audits and stuck loops/u);
});

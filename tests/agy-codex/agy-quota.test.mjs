import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readAgyQuota, validAtDispatch } from '../../src/agy-codex/agy-quota.mjs';
import { buildChildEnv, FAKE_FILES, rmTree, writeNpmCmdShim } from '../helpers/windows.mjs';

const NOW = Date.parse('2026-12-16T03:00:00Z');
const MINUTE = 60000;
const iso = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();

function usage(reset = iso(90)) {
  const groups = [
    {
      name: 'Gemini Models',
      buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6117, reset_time: reset },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 1 },
      ],
    },
    {
      name: 'Claude and GPT models',
      buckets: [
        { id: '3p-5h', window: '5h', remaining_fraction: 0.25, reset_time: iso(60) },
        { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: iso(600) },
      ],
    },
  ];
  return JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups, account: 'private-account' } },
  });
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy quota '));
  t.after(() => rmTree(dir));
  const home = path.join(dir, 'cospan');
  const agyHome = path.join(dir, 'agy home');
  const log = path.join(dir, 'usage-log');
  fs.mkdirSync(agyHome);
  fs.mkdirSync(home);
  const env = buildChildEnv(
    {
      HOME: dir,
      USERPROFILE: dir,
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
      FAKE_AGY_USAGE_JSON: usage(),
      FAKE_AGY_USAGE_LOG: log,
    },
    ['NODE_OPTIONS', 'COSPAN_CONFIG', 'FAKE_AGY_USAGE_TREE', 'FAKE_AGY_USAGE_FAIL']
  );
  const read = (options = {}) =>
    readAgyQuota({
      agyBinary: env.AGY_BIN,
      agyHome,
      env,
      now: NOW,
      ...options,
    });
  const calls = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [];
  return { dir, env, read, calls, cache: path.join(home, 'agy-quota-cache.json') };
}

function unavailable(result) {
  assert.equal(result.source, 'unavailable');
  assert.equal(result.ok, false);
  assert.deepEqual(result.windows, []);
  assert.doesNotMatch(JSON.stringify(result), /private-usage-error|private-account/u);
}

test('AGY projects both groups and idle buckets without leaking raw data', async (t) => {
  const f = fixture(t);
  const live = await f.read();
  assert.equal(live.ok, true);
  assert.equal(live.source, 'live');
  assert.equal(live.stale, false);
  assert.equal(live.captured_at, iso(0));
  assert.equal(live.group, 'gemini');
  assert.equal(live.groups.length, 2);
  assert.deepEqual(live.windows, live.groups.find((g) => g.group === 'gemini').windows);
  assert.equal(live.windows.length, 2);
  const weekly = live.windows.find((w) => w.slot === 'weekly');
  assert.equal(weekly.bucket, 'gemini');
  assert.equal(weekly.window_minutes, 10080);
  assert.equal(weekly.remaining_percent, 61.17);
  assert.equal(weekly.used_percent, 38.83);
  assert.equal(weekly.resets_at, iso(90));
  assert.equal(weekly.resets_at_epoch, NOW / 1000 + 5400);
  assert.equal(weekly.resets_in_seconds, 5400);
  assert.equal(weekly.expired, false);
  const idle = live.windows.find((w) => w.slot === '5h');
  assert.equal(idle.window_minutes, 300);
  assert.equal(idle.remaining_percent, 100);
  assert.equal(idle.resets_at, null);
  assert.equal(idle.expired, false);
  const cached = await f.read({ agyGroup: '3p', now: NOW + 9 * MINUTE });
  assert.equal(cached.source, 'cache');
  assert.equal(cached.group, '3p');
  assert.equal(cached.captured_at, iso(0));
  const thirdParty = cached.windows.find((w) => w.slot === '5h');
  assert.equal(thirdParty.bucket, '3p');
  assert.equal(thirdParty.remaining_percent, 25);
  assert.equal(thirdParty.resets_in_seconds, 51 * 60);
  assert.deepEqual(f.calls(), [['usage', '--json']]);
  for (const text of [
    JSON.stringify(live),
    JSON.stringify(cached),
    fs.readFileSync(f.cache, 'utf8'),
  ]) {
    assert.doesNotMatch(
      text,
      /"(?:id|raw|command|remaining_fraction)"|private-account|gemini-weekly/u
    );
  }
});

test('AGY refresh bypasses valid data and cache expires after ten minutes', async (t) => {
  const f = fixture(t);
  await f.read();
  const refreshed = await f.read({ refresh: true, now: NOW + MINUTE });
  assert.equal(refreshed.source, 'live');
  assert.equal(refreshed.captured_at, iso(1));
  const now = NOW + 11 * MINUTE;
  const expired = await f.read({ offline: true, now });
  unavailable(expired);
  assert.equal(expired.stale, true);
  assert.equal(f.calls().length, 2);
  assert.equal((await f.read({ now })).source, 'live');
  assert.equal(f.calls().length, 3);
});

test('AGY reset invalidates cached quota before the ten-minute TTL', async (t) => {
  const f = fixture(t);
  f.env.FAKE_AGY_USAGE_JSON = usage(iso(1));
  const initial = await f.read();
  assert.equal(initial.source, 'live');
  unavailable(validAtDispatch(initial, NOW + MINUTE));
  const now = NOW + 2 * MINUTE;
  const expired = await f.read({ now, offline: true });
  unavailable(expired);
  assert.equal(expired.stale, true);
  f.env.FAKE_AGY_USAGE_JSON = usage();
  assert.equal((await f.read({ now })).source, 'live');
  assert.equal(f.calls().length, 2);
});

test('AGY offline never spawns and cache cannot cross AGY homes', async (t) => {
  const f = fixture(t);
  unavailable(await f.read({ offline: true }));
  assert.deepEqual(f.calls(), []);
  await f.read();
  assert.equal((await f.read({ offline: true })).source, 'cache');
  const agyHome = path.join(f.dir, 'other home');
  fs.mkdirSync(agyHome);
  unavailable(await f.read({ offline: true, agyHome }));
  assert.equal(f.calls().length, 1);
});

test('AGY rejects missing, failed and malformed usage probes', async (t) => {
  const f = fixture(t);
  unavailable(await f.read({ agyBinary: path.join(f.dir, 'missing') }));
  f.env.FAKE_AGY_USAGE_FAIL = '1';
  unavailable(await f.read());
  delete f.env.FAKE_AGY_USAGE_FAIL;
  for (const payload of [
    '{private-account',
    usage().replace('SUCCESS', 'ERROR'),
    usage().replace('"usage"', '"other"'),
  ]) {
    f.env.FAKE_AGY_USAGE_JSON = payload;
    unavailable(await f.read());
  }
  assert.equal(f.calls().length, 4);
});

test('AGY preserves corrupt cache contents even after a successful live probe', async (t) => {
  const f = fixture(t);
  for (const contents of ['{truncated', '{"groups":[],"private":"private-account"}']) {
    fs.writeFileSync(f.cache, contents);
    unavailable(await f.read({ offline: true }));
    assert.equal((await f.read()).source, 'live');
    assert.equal(fs.readFileSync(f.cache, 'utf8'), contents);
  }
});

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return false;
  }
}

test(
  'AGY usage timeout stops both launcher and descendant, including Windows cmd shims',
  { timeout: 15000 },
  async (t) => {
    const f = fixture(t);
    const tree = path.join(f.dir, 'pids');
    f.env.FAKE_AGY_USAGE_TREE = tree;
    if (process.platform === 'win32') {
      fs.copyFileSync(FAKE_FILES.agy, path.join(f.dir, 'fake-agy.mjs'));
      f.env.AGY_BIN = writeNpmCmdShim(f.dir, 'agy', 'fake-agy.mjs');
    }
    const result = await f.read({ timeoutMs: 1500 });
    const pids = JSON.parse(fs.readFileSync(tree, 'utf8'));
    assert.equal(pids.length, 2);
    assert.ok(pids.every((pid) => Number.isSafeInteger(pid) && pid > 1));
    try {
      unavailable(result);
      for (let i = 0; i < 40 && pids.some(alive); i++) await delay(50);
      assert.deepEqual(pids.filter(alive), []);
    } finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }
);

function setBuckets(f, buckets) {
  const payload = JSON.parse(usage());
  payload.command.data.groups[0].buckets = buckets;
  f.env.FAKE_AGY_USAGE_JSON = JSON.stringify(payload);
}

function bucket(window, remaining_fraction, minutes) {
  return {
    window,
    remaining_fraction,
    reset_time: minutes === undefined ? undefined : iso(minutes),
  };
}

test('zero without a reset survives malformed siblings and duplicate slots', async (t) => {
  const f = fixture(t);
  setBuckets(f, [
    null,
    {},
    bucket('weekly', 0.2),
    bucket('weekly', -1, 1),
    bucket('5h', 0),
    bucket('5h', 0.25, 3),
  ]);
  const live = await f.read();
  assert.equal(live.ok, true);
  assert.equal(live.windows.length, 1);
  assert.equal(live.windows[0].pacing.status, 'exhausted');
  assert.equal(live.windows[0].resets_at, null);
  assert.equal((await f.read({ offline: true })).windows[0].remaining_percent, 0);
});

test('duplicate slots use lowest fraction and deterministic reset ties', async (t) => {
  const f = fixture(t);
  const rows = [
    bucket('weekly', 0.8, 2),
    bucket('weekly', 0.5, 6),
    bucket('weekly', 0.5, 4),
    bucket('5h', 0, 7),
    bucket('5h', 0, 5),
    bucket('5h', 0.2, 12),
  ];
  for (const order of [rows, [...rows].reverse()]) {
    setBuckets(f, order);
    const { windows } = await f.read({ refresh: true });
    assert.equal(windows.length, 2);
    const weekly = windows.find((w) => w.slot === 'weekly');
    assert.equal(weekly.remaining_percent, 50);
    assert.equal(weekly.resets_at, iso(4));
    assert.equal(windows.find((w) => w.slot === '5h').resets_at, iso(7));
  }
});

test('partial expiry retains pressure offline, on failure and in live data', async (t) => {
  const f = fixture(t);
  setBuckets(f, [bucket('weekly', 0.5, 1), bucket('5h', 0.1, 60)]);
  const live = await f.read();
  const now = NOW + 2 * MINUTE;
  const offline = await f.read({ now, offline: true });
  assert.deepEqual(offline, { ...validAtDispatch(live, now), source: 'cache' });
  assert.equal(offline.ok, true);
  assert.equal(offline.stale, true);
  assert.equal(offline.windows[0].expired, true);
  assert.equal(offline.windows[0].pacing.headroom_vs_pace, null);
  assert.equal(offline.windows[1].pacing.status, 'tight');
  assert.equal(f.calls().length, 1);
  f.env.FAKE_AGY_USAGE_FAIL = '1';
  assert.deepEqual(await f.read({ now }), offline);
  assert.equal(f.calls().length, 2);
  unavailable(await f.read({ now: NOW + 10 * MINUTE, offline: true }));
  delete f.env.FAKE_AGY_USAGE_FAIL;
  setBuckets(f, [bucket('weekly', 0.5, 1), bucket('5h', 0, 45)]);
  const partial = await f.read({ now });
  assert.equal(partial.source, 'live');
  assert.equal(partial.stale, true);
  assert.equal(partial.windows[1].pacing.status, 'exhausted');
  f.env.FAKE_AGY_USAGE_JSON = usage();
  assert.equal((await f.read({ now })).source, 'live');
  assert.equal(f.calls().length, 4);
});

test('dispatch recomputes both groups and observes the short-window reset exception', async (t) => {
  const f = fixture(t);
  setBuckets(f, [bucket('weekly', 0.6, 5040), bucket('5h', 0.1, 31)]);
  const first = await f.read();
  assert.equal(first.windows[1].pacing.status, 'tight');
  const updated = validAtDispatch(first, NOW + MINUTE);
  assert.equal(updated.windows[1].resets_in_seconds, 1800);
  assert.equal(updated.windows[1].pacing.status, 'conserve');
  assert.equal(updated.groups[1].windows[0].resets_in_seconds, 59 * 60);
  const reloaded = await f.read({ offline: true, now: NOW + MINUTE });
  assert.deepEqual({ ...updated, source: 'cache' }, reloaded);
});

test('bad and future cache dates cannot block a live replacement', async (t) => {
  const f = fixture(t);
  await f.read();
  const store = JSON.parse(fs.readFileSync(f.cache, 'utf8'));
  const entry = Object.values(store.scopes)[0];
  for (const bad of ['zzz', iso(60), '2026-12-16T08:00:00+06:00']) {
    entry.captured_at = bad;
    fs.writeFileSync(f.cache, JSON.stringify(store));
    assert.equal((await f.read({ refresh: true })).source, 'live');
    assert.equal((await f.read({ offline: true })).captured_at, iso(0));
  }
});

test('expired duplicate buckets cannot override valid constraints in the same slot', async (t) => {
  const f = fixture(t);
  for (const pair of [
    [bucket('5h', 0, -5), bucket('5h', 0.1, 60)],
    [bucket('5h', 0.1, 60), bucket('5h', 0, -5)],
    [bucket('5h', 0, -5), bucket('5h', 0)],
    [bucket('5h', 0), bucket('5h', 0, -5)],
  ]) {
    setBuckets(f, [bucket('weekly', 0.7, 5040), ...pair]);
    const live = await f.read({ refresh: true });
    assert.equal(live.ok, true);
    assert.equal(live.stale, false);
    const short = live.windows.find((w) => w.slot === '5h');
    assert.equal(short.expired, false);
    assert.ok(['tight', 'exhausted'].includes(short.pacing.status));
  }
});

test('partial refresh keeps unexpired cached limits without blocking recovery', async (t) => {
  const f = fixture(t);
  setBuckets(f, [bucket('weekly', 0.65, 5040), bucket('5h', 0, 120)]);
  assert.equal((await f.read()).windows.find((w) => w.slot === '5h').pacing.status, 'exhausted');
  setBuckets(f, [bucket('weekly', 0.65, 5040)]);
  const partial = await f.read({ refresh: true, now: NOW + 1000 });
  assert.equal(partial.ok, true);
  assert.equal(partial.windows.find((w) => w.slot === '5h').pacing.status, 'exhausted');
  assert.equal(
    (await f.read({ offline: true, now: NOW + 2000 })).windows.find((w) => w.slot === '5h').pacing
      .status,
    'exhausted'
  );
  setBuckets(f, [bucket('weekly', 0.65, 5040), bucket('5h', 1)]);
  const recovered = await f.read({ refresh: true, now: NOW + 3000 });
  assert.equal(recovered.windows.find((w) => w.slot === '5h').pacing.status, 'surplus');
});

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTextRetry, replaceFile, withStateLock } from '../runtime/jobs/state-lock.mjs';
import { cospanHomeDir } from '../runtime/targets/config.mjs';
import { resolveTargetBinary } from '../runtime/targets/registry.mjs';
import { computeWindowPacing, isConstrained } from './balance.mjs';
import { readQuotaOutput, runQuotaProcess } from './quota-process.mjs';

const TTL = 600_000;
const GROUPS = new Map([
  ['Gemini Models', 'gemini'],
  ['Claude and GPT models', '3p'],
]);
const MINUTES = new Map([
  ['weekly', 10080],
  ['5h', 300],
]);

export function agyQuotaCachePath(env = process.env) {
  return path.resolve(
    env.COSPAN_HOME || env.COSPAN_CONFIG_DIR || cospanHomeDir(),
    'agy-quota-cache.json'
  );
}

function scopeKey(agyHome, env) {
  const userHome = env.HOME || env.USERPROFILE || os.homedir();
  let dir = path.resolve(agyHome || env.AGY_HOME || path.join(userHome, '.gemini', 'config'));
  try {
    dir = fs.realpathSync.native(dir);
  } catch {}
  return createHash('sha256').update(dir).digest('hex').slice(0, 24);
}

function readStore(file) {
  try {
    const data = JSON.parse(readTextRetry(file));
    if (
      data?.version !== 1 ||
      !data.scopes ||
      typeof data.scopes !== 'object' ||
      Array.isArray(data.scopes)
    ) {
      throw new Error('Invalid AGY quota cache');
    }
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, scopes: {} };
    throw error;
  }
}

function save(file, key, snapshot, now) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  withStateLock(`${file}.lock`, () => {
    const store = readStore(file);
    const existingMs = Date.parse(store.scopes[key]?.captured_at);
    if (
      Number.isFinite(existingMs) &&
      existingMs <= (now ?? Date.now()) &&
      existingMs > Date.parse(snapshot.captured_at)
    ) {
      return;
    }
    store.scopes[key] = snapshot;
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(store) + '\n', { flag: 'wx', mode: 0o600 });
      replaceFile(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
}

function queryUsage(child, timeoutMs) {
  return new Promise((resolve) => {
    let text = '';
    const timer = setTimeout(fail, timeoutMs);
    function finish(value) {
      clearTimeout(timer);
      resolve(value);
    }
    function fail() {
      finish(null);
    }
    child.once('error', fail);
    child.stdout.once('error', fail);
    readQuotaOutput(
      child,
      (chunk) => {
        text += chunk;
      },
      fail
    );
    child.once('close', (code) => finish(code === 0 ? text : null));
  });
}

// Use the same allowlist for untrusted disk data and live responses.
function projectBucket(raw, cached) {
  if (!raw || typeof raw !== 'object') return null;
  const { window, reset_time: reset } = raw;
  const fraction = cached ? raw.fraction : raw.remaining_fraction;
  if (!MINUTES.has(window) || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    return null;
  }
  if (reset == null && (fraction === 0 || fraction === 1)) return { window, fraction };
  if (typeof reset !== 'string' || !Number.isFinite(Date.parse(reset))) return null;
  return { window, fraction, reset_time: new Date(reset).toISOString() };
}

function isExpiredAt(bucket, now) {
  return bucket.reset_time != null && Number.isFinite(now) && Date.parse(bucket.reset_time) <= now;
}

function governingBucket(current, next, now) {
  if (!current) return next;
  const currentExpired = isExpiredAt(current, now);
  const nextExpired = isExpiredAt(next, now);
  if (currentExpired !== nextExpired) return nextExpired ? current : next;
  if (next.fraction < current.fraction) return next;
  if (next.fraction > current.fraction || !next.reset_time) return current;
  if (!current.reset_time) return next;
  const later = Date.parse(next.reset_time) > Date.parse(current.reset_time);
  return later === (next.fraction === 0) ? next : current;
}

function projectGroups(groups, cached = false, now = null) {
  if (!Array.isArray(groups)) return [];
  const result = new Map();
  for (const entry of groups) {
    if (!GROUPS.has(entry?.name) || !Array.isArray(entry.buckets)) continue;
    const slots = result.get(entry.name) ?? new Map();
    for (const raw of entry.buckets) {
      const row = projectBucket(raw, cached);
      if (row) slots.set(row.window, governingBucket(slots.get(row.window), row, now));
    }
    if (slots.size) result.set(entry.name, slots);
  }
  return Array.from(result, ([name, slots]) => ({ name, buckets: [...slots.values()] }));
}

function windowFields(bucket, raw) {
  const remaining = Number((100 * raw.fraction).toFixed(10));
  return {
    bucket,
    slot: raw.window,
    window_minutes: MINUTES.get(raw.window),
    remaining_percent: remaining,
    used_percent: Number((100 - remaining).toFixed(10)),
    resets_at: raw.reset_time ?? null,
    resets_at_epoch: raw.reset_time ? Date.parse(raw.reset_time) / 1000 : null,
  };
}

function paceWindow(row, now) {
  const ms = row.resets_at ? Date.parse(row.resets_at) : null;
  const fields = {
    ...row,
    resets_in_seconds: ms === null ? null : Math.max(0, Math.ceil((ms - now) / 1000)),
    expired: ms !== null && ms <= now,
  };
  return { ...fields, pacing: computeWindowPacing(fields, { agy: true }) };
}

function unavailable(group, stale = false) {
  return {
    ok: false,
    source: 'unavailable',
    captured_at: null,
    group,
    groups: [],
    windows: [],
    stale,
  };
}

// Age both live and cached windows at the decision time, including after a slow Codex RPC.
export function validAtDispatch(agy, now) {
  if (!agy?.ok) return agy;
  const time = Date.parse(agy.captured_at);
  if (!Number.isFinite(time) || time > now || now - time >= TTL) {
    return unavailable(agy.group, true);
  }
  const groups = agy.groups.map(({ group, windows }) => ({
    group,
    windows: windows.map((row) => paceWindow(row, now)),
  }));
  const windows = groups.find((row) => row.group === agy.group)?.windows;
  if (!windows?.length) return unavailable(agy.group, true);
  const stale = windows.some((row) => row.expired);
  if (stale && !windows.some(isConstrained)) return unavailable(agy.group, true);
  return { ...agy, captured_at: new Date(time).toISOString(), groups, windows, stale };
}

function report(snapshot, group, source, now) {
  if (!snapshot) return unavailable(group);
  const groups = projectGroups(snapshot.groups, true, now).map(({ name, buckets }) => ({
    group: GROUPS.get(name),
    windows: buckets.map((row) => windowFields(GROUPS.get(name), row)),
  }));
  return validAtDispatch(
    { ok: true, source, captured_at: snapshot.captured_at, group, groups },
    now
  );
}

function mergeCachedConstraints(snapshot, rawCached, now) {
  if (!snapshot || !rawCached) return snapshot;
  const cachedMs = Date.parse(rawCached.captured_at);
  if (!Number.isFinite(cachedMs) || cachedMs > now || now - cachedMs >= TTL) return snapshot;
  const byName = new Map(snapshot.groups.map((g) => [g.name, [...g.buckets]]));
  let mergedUntimed = false;
  for (const { name, buckets } of projectGroups(rawCached.groups, true, now)) {
    const id = GROUPS.get(name);
    const liveBuckets = byName.get(name) ?? [];
    for (const row of buckets) {
      if (liveBuckets.some((b) => b.window === row.window)) continue;
      if (!isConstrained(paceWindow(windowFields(id, row), now))) continue;
      liveBuckets.push(row);
      if (!row.reset_time) mergedUntimed = true;
    }
    if (liveBuckets.length) byName.set(name, liveBuckets);
  }
  return {
    captured_at: mergedUntimed ? new Date(cachedMs).toISOString() : snapshot.captured_at,
    groups: Array.from(byName, ([name, buckets]) => ({ name, buckets })),
  };
}

async function fetchSnapshot({ agyBinary, agyHome, env, timeoutMs, now }) {
  const binary =
    agyBinary === undefined
      ? resolveTargetBinary('agy', { env, ignorePinned: env !== process.env })
      : agyBinary;
  if (!binary) return null;
  const text = await runQuotaProcess(
    { binary, args: ['usage', '--json'], env: agyHome ? { ...env, AGY_HOME: agyHome } : env },
    (child) => queryUsage(child, timeoutMs)
  );
  const data = JSON.parse(text);
  if (data?.status !== 'SUCCESS' || data.command?.name !== 'usage') return null;
  const sampled = now ?? Date.now();
  return {
    captured_at: new Date(sampled).toISOString(),
    groups: projectGroups(data.command.data?.groups, false, sampled),
  };
}

function readCachedRaw(file, key) {
  try {
    return readStore(file).scopes[key] ?? null;
  } catch {
    return null;
  }
}

export async function readAgyQuota({
  agyBinary,
  agyHome,
  env = process.env,
  now,
  timeoutMs = 20_000,
  offline = false,
  refresh = false,
  agyGroup = 'gemini',
} = {}) {
  const group = agyGroup === '3p' ? '3p' : 'gemini';
  try {
    const file = agyQuotaCachePath(env);
    const key = scopeKey(agyHome, env);
    const rawCached = readCachedRaw(file, key);
    const cached = report(rawCached, group, 'cache', now ?? Date.now());
    if (offline || (!refresh && cached.ok && !cached.stale)) return cached;
    const fetched = await fetchSnapshot({ agyBinary, agyHome, env, timeoutMs, now }).catch(
      () => null
    );
    const sampled = now ?? Date.now();
    const snapshot = mergeCachedConstraints(fetched, rawCached, sampled);
    const live = report(snapshot, group, 'live', sampled);
    if (live.ok) {
      // A corrupt or read-only cache must not discard a successful live result.
      try {
        save(file, key, snapshot, sampled);
      } catch {}
    } else {
      // A failed refresh cannot clear an independently valid hard limit.
      const fallback = validAtDispatch(cached, sampled);
      if (fallback.windows.some(isConstrained)) return fallback;
    }
    return live;
  } catch {
    return unavailable(group);
  }
}

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCodexHome } from '../runtime/targets/codex-models-cache.mjs';
import { PACKAGE_VERSION } from '../runtime/targets/package-bin.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../runtime/targets/registry.mjs';
import {
  buildAutopilotContext,
  evaluateQuotaPacing,
  formatAutopilotLines,
  runPassiveHeartbeat,
} from './autopilot.mjs';

const HOUR = 3600;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 25;
const MAX_DAYS = 7;
const WINDOWS = process.platform === 'win32';
const TOKEN = /eyJ[\w-]+\.[\w-]+\.[\w-]+|\bBearer\s+([\w.~+/-]+=*)|\bsk-[\w-]+/giu;

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sensitiveValues(raw) {
  if (!raw) return [];
  const values = new Set([raw.accountId]);
  const cards = raw.rateLimitResetCredits?.credits;
  if (Array.isArray(cards)) for (const card of cards) values.add(card?.id);
  // A token introduced as a bearer credential may also appear bare in a public field.
  for (const [token, bearer] of JSON.stringify(raw).matchAll(TOKEN)) values.add(bearer ?? token);
  return [...values].filter((v) => typeof v === 'string' && v.trim());
}

function redactProjected(data, secrets) {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object') redactProjected(value, secrets);
    else if (typeof value === 'string') {
      data[key] =
        secrets.length && secrets.some((s) => value.includes(s))
          ? '[redacted]'
          : value.replace(TOKEN, '[redacted]');
    }
  }
  return data;
}

function cleanText(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (/RateLimitResetCredit_|\b(?:access|refresh|id)_token\b/iu.test(value)) return null;
  return value
    .replace(TOKEN, '[redacted]')
    .replace(/\p{Cc}/gu, ' ')
    .trim();
}

function boolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function numeric(value) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : null;
}

function clamp(percent) {
  return Math.max(0, Math.min(100, percent));
}

function deadline(value, now) {
  const epoch = numeric(value);
  const ms = epoch === null ? NaN : epoch * 1000;
  if (!Number.isFinite(new Date(ms).getTime())) {
    return { at: null, epoch: null, seconds: null, expired: null };
  }
  return {
    at: new Date(ms).toISOString(),
    epoch,
    seconds: Math.max(0, Math.ceil((ms - now) / 1000)),
    expired: ms <= now,
  };
}

function resetFields(raw, now) {
  const reset = deadline(raw.resetsAt ?? raw.resets_at, now);
  return {
    resets_at: reset.at,
    resets_at_epoch: reset.epoch,
    resets_in_seconds: reset.seconds,
    expired: reset.expired,
  };
}

function bucketWindows(bucket, limits, now) {
  const windows = [];
  for (const slot of ['primary', 'secondary']) {
    const raw = limits?.[slot];
    const used = numeric(raw?.usedPercent ?? raw?.used_percent);
    if (used === null) continue;
    windows.push({
      bucket: cleanText(bucket) ?? 'codex',
      limit_name: cleanText(limits.limitName ?? limits.limit_name),
      slot,
      window_minutes: numeric(raw.windowDurationMins ?? raw.window_minutes),
      used_percent: clamp(used),
      remaining_percent: clamp(100 - used),
      ...resetFields(raw, now),
    });
  }
  return windows;
}

function individualLimit(raw, now) {
  if (!record(raw)) return null;
  const used = numeric(raw.used);
  const limit = numeric(raw.limit);
  return {
    used,
    limit,
    unit: cleanText(raw.unit),
    remaining_percent: limit > 0 && used !== null ? clamp(100 - (100 * used) / limit) : null,
    ...resetFields(raw, now),
  };
}

function extraCredits(raw) {
  if (!record(raw)) return null;
  return {
    has_credits: boolean(raw.hasCredits ?? raw.has_credits),
    unlimited: boolean(raw.unlimited),
    balance: typeof raw.balance === 'string' ? cleanText(raw.balance) : numeric(raw.balance),
  };
}

function resetCredits(raw, now) {
  if (!record(raw)) return null;
  const details = Array.isArray(raw.credits);
  const items = details ? raw.credits.filter(record) : [];
  let next = null;
  const credits = items.map((item) => {
    const expiry = deadline(item.expiresAt, now);
    const available = item.status === 'available' && expiry.seconds > 0;
    if (available && (!next || expiry.epoch < next.epoch)) next = expiry;
    return {
      status: cleanText(item.status),
      reset_type: cleanText(item.resetType),
      title: cleanText(item.title),
      description: cleanText(item.description),
      granted_at: deadline(item.grantedAt, now).at,
      expires_at: expiry.at,
      expires_in_seconds: expiry.seconds,
      expired: expiry.expired,
      expiring_soon: available && expiry.seconds <= 48 * HOUR,
    };
  });
  return {
    available_count: Number.isSafeInteger(raw.availableCount) ? Math.max(0, raw.availableCount) : 0,
    details_available: details,
    expiring_soon_count: details ? credits.filter((c) => c.expiring_soon).length : null,
    next_expiring_at: next?.at ?? null,
    credits,
  };
}

// Project only public quota fields. Never copy whole RPC objects, errors or rollout events.
function normalize(result, now) {
  const byId = record(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : {};
  const primary = result.rateLimits ?? {};
  const ordinary = cleanText(primary.limitId ?? primary.limit_id) ?? 'codex';
  const main = { ...byId[ordinary], ...primary };
  for (const slot of ['primary', 'secondary']) main[slot] ??= byId[ordinary]?.[slot];
  const buckets = new Map([[ordinary, main], ...Object.entries(byId)]);
  buckets.set(ordinary, main);
  return {
    ordinary,
    plan_type: cleanText(main.planType ?? main.plan_type),
    ordinary_usage_allowed: boolean(result.ordinaryUsageAllowed),
    rate_limit_reached_type: cleanText(main.rateLimitReachedType ?? main.rate_limit_reached_type),
    spend_control_reached: boolean(main.spendControlReached ?? main.spend_control_reached),
    windows: [...buckets].flatMap(([id, limits]) => bucketWindows(id, limits, now)),
    credits: extraCredits(main.credits),
    individual_limit: individualLimit(main.individualLimit ?? main.individual_limit, now),
    reset_credits: resetCredits(result.rateLimitResetCredits, now),
  };
}

function denied(data) {
  return (
    data.ordinary_usage_allowed === false ||
    data.rate_limit_reached_type !== null ||
    data.spend_control_reached === true
  );
}

function quotaTier(data, windows) {
  if (!data.ok) return 'unknown';
  if (data.source === 'live' && denied(data)) return 'exhausted';
  const active = windows.filter((w) => !w.expired);
  if (windows.length && !active.length) return 'unknown';
  const remaining = active.reduce((min, w) => Math.min(min, w.remaining_percent), Infinity);
  if (denied(data) || remaining === 0) return 'exhausted';
  if (data.credits?.unlimited) return 'abundant';
  if (!active.length) return 'unknown';
  if (remaining > 50) return 'abundant';
  return remaining > 20 ? 'moderate' : 'tight';
}

const EFFORT = {
  abundant: 'normal/high',
  moderate: 'normal',
  tight: 'sol low/medium',
  exhausted: 'pause',
  unknown: 'unknown',
};

function windowNotes(active, dispatch) {
  const notes = [];
  const auxiliary = new Map();
  for (const w of active) {
    if (!dispatch(w) && w.remaining_percent <= 20) {
      auxiliary.set(w.bucket, Math.min(auxiliary.get(w.bucket) ?? 100, w.remaining_percent));
    }
    if (w.resets_in_seconds === null || w.resets_in_seconds > 24 * HOUR) continue;
    const soon = w.remaining_percent <= 20 && w.resets_in_seconds <= 6 * HOUR;
    notes.push(`${w.bucket} ${w.slot} resets within ${soon ? 6 : 24}h (at ${w.resets_at}).`);
  }
  for (const [bucket, left] of auxiliary) {
    const state = left === 0 ? 'exhausted' : 'tight';
    notes.push(`Auxiliary bucket '${bucket}' is ${state} (${left}% remaining).`);
  }
  return notes;
}

function advisory(data, ordinary) {
  const active = data.windows.filter((w) => !w.expired);
  const dispatch = (w) => w.bucket === 'codex' || w.bucket === ordinary;
  const tier = quotaTier(data, data.windows.filter(dispatch));
  const notes = windowNotes(active, dispatch);
  const cards = data.reset_credits;
  if (!data.ok) notes.push('No usable Codex quota snapshot found.');
  if (data.source === 'offline_cache') notes.push('Offline snapshot may be stale.');
  if (data.source !== 'live') {
    notes.push(
      data.live_error
        ? 'Reset credits require a successful live query.'
        : 'Run without --offline to check reset credits live.'
    );
  }
  if (active.length < data.windows.length) {
    notes.push('Expired windows are stale and excluded from the advisory.');
  }
  if (cards?.expiring_soon_count) {
    const count = cards.expiring_soon_count;
    const what = count === 1 ? 'reset credit expires' : 'reset credits expire';
    notes.push(`${count} ${what} within 48h (next at ${cards.next_expiring_at}).`);
  }
  if (tier === 'exhausted' && cards?.available_count) {
    notes.push('Reset credits are available. Read-only, no credit redeemed.');
  }
  return { tier, recommended_effort: EFFORT[tier], notes };
}

function* recentFiles(dir, depth = 0, scan = { days: 0 }) {
  let entries;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return;
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  if (depth === 3) scan.days++;
  else {
    const pattern = depth === 0 ? /^\d{4}$/u : /^\d{2}$/u;
    const folders = entries.filter((e) => e.isDirectory() && pattern.test(e.name));
    for (const folder of folders.sort((a, b) => b.name.localeCompare(a.name))) {
      if (scan.days >= MAX_DAYS) break;
      yield* recentFiles(path.join(dir, folder.name), depth + 1, scan);
    }
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const file = path.join(dir, entry.name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isFile()) yield { file, mtime: stat.mtimeMs };
    } catch {
      // The session may have moved between enumeration and inspection.
    }
  }
}

function readSnapshot({ file, mtime }, now) {
  let fd;
  let latest = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, MAX_TAIL_BYTES));
    const start = stat.size - buffer.length;
    let end = fs.readSync(fd, buffer, 0, buffer.length, start);
    while (end > 0) {
      const index = buffer.lastIndexOf(10, end - 1);
      if (index === -1 && start > 0) break; // Discard a truncated leading line.
      const line = buffer.subarray(index + 1, end);
      end = index;
      if (!line.includes('"token_count"')) continue;
      const snapshot = parseSnapshot(line, now, mtime);
      if (snapshot && (!latest || snapshot.time > latest.time)) latest = snapshot;
    }
  } catch {
    // Missing, unreadable or concurrently rotated rollout.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return latest;
}

function parseSnapshot(line, now, mtime) {
  let event;
  try {
    event = JSON.parse(line.toString('utf8'));
  } catch {
    return null; // A running session may still be writing its final line.
  }
  if (event?.type !== 'event_msg' || event.payload?.type !== 'token_count') return null;
  const raw = event.payload.rate_limits;
  if (!record(raw)) return null;
  const data = normalize({ rateLimits: raw }, now);
  if (!(
    data.windows.length ||
    data.credits?.has_credits ||
    data.credits?.unlimited ||
    denied(data)
  )) {
    return null;
  }
  const time = Date.parse(event.timestamp);
  data.captured_at = Number.isFinite(time) ? new Date(time).toISOString() : null;
  return { data, time: Number.isFinite(time) ? time : mtime };
}

function readCache(dir, now) {
  // The folder reflects creation, not resumption. Modification time bounds I/O only.
  const files = [...recentFiles(dir)].sort((a, b) => b.mtime - a.mtime);
  let latest = null;
  for (const file of files.slice(0, MAX_FILES)) {
    const snapshot = readSnapshot(file, now);
    if (snapshot && (!latest || snapshot.time > latest.time)) latest = snapshot;
  }
  return latest?.data ?? null;
}

function serverEnv(env, codexHome) {
  const childEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.includes('\0')) continue;
    if (
      /TOKEN|SECRET|PASSWORD|API_KEY|AUTHORIZATION|^NODE_(OPTIONS|PATH)$|^CODEX_HOME$/iu.test(key)
    ) {
      continue;
    }
    childEnv[key] = value;
  }
  childEnv.CODEX_HOME = codexHome;
  return childEnv;
}

function stopTree(child, signal) {
  if (!child.pid || child.pid <= 1) return;
  if (!WINDOWS) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {}
  }
  if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

export function closeQuotaServer(child, { windows = WINDOWS, run = spawnSync } = {}) {
  // Windows needs the launcher PID to identify descendants. EOF may retire it immediately.
  if (windows && child.pid > 1 && child.exitCode === null && child.signalCode === null) {
    run('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 1000,
    });
  }
  child.stdin.end();
  child.stdout.destroy();
  child.stderr.destroy();
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  return new Promise((resolve) => {
    // Allow a normal EOF shutdown before terminating the private app-server process group.
    const term = setTimeout(() => stopTree(child, 'SIGTERM'), 50).unref();
    const kill = setTimeout(() => stopTree(child, 'SIGKILL'), 250).unref();
    const limit = setTimeout(done, 500).unref();
    function done() {
      clearTimeout(term);
      clearTimeout(kill);
      clearTimeout(limit);
      child.stdin.destroy();
      child.unref();
      resolve();
    }
    child.once('exit', done);
  });
}

function queryServer(child, timeoutMs) {
  return new Promise((resolve) => {
    let expected = 1;
    let buffer = '';
    let bytes = 0;
    const timer = setTimeout(() => fail('Codex app-server timed out.'), timeoutMs).unref();
    function finish(value) {
      if (!expected) return;
      expected = 0;
      clearTimeout(timer);
      resolve(value);
    }
    function fail(error) {
      finish({ error });
    }
    function send(message) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    }
    function receive(line) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.id !== expected || msg.method) return;
      if (msg.error) {
        const code = Number.isSafeInteger(msg.error.code) ? ` (${msg.error.code})` : '';
        return fail(`Codex ${expected === 1 ? 'initialize' : 'rate limits'} RPC error${code}.`);
      }
      if (!record(msg.result)) return fail('Invalid Codex app-server response.');
      if (expected === 2) return finish({ result: msg.result });
      expected = 2;
      send({ method: 'initialized', params: {} });
      send({ id: 2, method: 'account/rateLimits/read', params: {} });
    }
    child.on('error', (error) => {
      fail(error.code === 'ENOENT' ? 'Codex CLI not found.' : 'Could not launch Codex app-server.');
    });
    child.stdin.on('error', () => fail('Codex app-server input closed.'));
    child.stderr.on('error', () => {}).resume();
    child.stdout.on('error', () => fail('Could not read Codex app-server output.'));
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_RESPONSE_BYTES) return fail('Codex app-server response too large.');
      buffer += chunk;
      let end;
      while (expected && (end = buffer.indexOf('\n')) >= 0) {
        receive(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
    });
    child.once('close', () => {
      if (expected && buffer) receive(buffer);
      fail('Codex app-server closed without returning rate limits.');
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'agy-codex', version: PACKAGE_VERSION }, capabilities: {} },
    });
  });
}

async function readLive(binary, env, timeoutMs) {
  if (!binary) return { error: 'Codex CLI not found.' };
  const args = ['app-server', '--listen', 'stdio://'];
  const command = buildSpawnCommand(binary, args, process.platform, env);
  const child = spawn(command.cmd, command.args, {
    windowsHide: true,
    windowsVerbatimArguments: Boolean(command.windowsVerbatimArguments),
    detached: !WINDOWS,
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
  });
  // A Node launcher can exit on EOF before its native child. The private POSIX group
  // survives its leader, so reap any remaining members at exit even if the pipes closed.
  if (!WINDOWS) child.once('exit', () => stopTree(child, 'SIGKILL'));
  try {
    return await queryServer(child, timeoutMs);
  } finally {
    await closeQuotaServer(child);
  }
}

function report(source, { ordinary, ...data }, liveError, secrets, context = {}) {
  const base = { ok: source !== 'unavailable', source, live_error: liveError, ...data };
  const { windows, pacing } = evaluateQuotaPacing(base, ordinary);
  const quota = { ...base, windows };
  const { models, autopilot } = buildAutopilotContext({ ...context, quota, pacing });
  return redactProjected(
    { ...quota, advisory: advisory(quota, ordinary), pacing, models, autopilot },
    secrets
  );
}

function hasLiveQuotaPayload(data) {
  return Boolean(
    data.windows.length ||
    data.credits ||
    data.plan_type ||
    data.reset_credits ||
    data.individual_limit ||
    denied(data)
  );
}

export async function readCodexQuota({
  offline = false,
  timeoutMs = 5000,
  codexHome,
  sessionsDir,
  env = process.env,
  now,
  codexBinary,
  mappings = null,
  pinnedTiers = null,
} = {}) {
  const home = resolveCodexHome(codexHome, env);
  const context = { codexHome: home, env, mappings, pinnedTiers };
  let liveError = null;
  let secrets = [];
  if (!offline) {
    try {
      const binary = codexBinary ?? resolveTargetBinary('codex');
      const { result, error } = await readLive(binary, serverEnv(env, home), timeoutMs);
      const sampled = now ?? Date.now();
      secrets = sensitiveValues(result);
      const data = normalize(result ?? {}, sampled);
      if (hasLiveQuotaPayload(data)) {
        data.captured_at = new Date(sampled).toISOString();
        return report('live', data, null, secrets, context);
      }
      liveError = error ?? 'Codex did not return ChatGPT rate limits for this account.';
    } catch {
      liveError = 'Could not query Codex app-server.';
    }
  }
  const sampled = now ?? Date.now();
  const data = readCache(path.resolve(sessionsDir || path.join(home, 'sessions')), sampled);
  if (data) return report('offline_cache', data, liveError, secrets, context);
  return report(
    'unavailable',
    { captured_at: null, ...normalize({}, sampled) },
    liveError,
    secrets,
    context
  );
}

export function emitPassiveCodexHeartbeat(job, options = {}) {
  return runPassiveHeartbeat(job, readCodexQuota, options);
}

function duration(seconds) {
  const units = [
    [24 * HOUR, 'd'],
    [HOUR, 'h'],
    [60, 'm'],
    [1, 's'],
  ];
  const parts = [];
  for (const [size, label] of units) {
    if (seconds >= size) parts.push(`${Math.floor(seconds / size)}${label}`);
    seconds %= size;
    if (parts.length === 2) break;
  }
  return parts.join(' ') || '0s';
}

function windowName(w) {
  const minutes = w.window_minutes;
  if (!minutes) return w.slot;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

function formatReset(row) {
  if (!row.resets_at) return 'reset time unknown';
  if (row.expired) return `reset passed (${row.resets_at}, stale)`;
  return `resets in ${duration(row.resets_in_seconds)} (${row.resets_at})`;
}

function formatCards(data, compact) {
  const cards = data.reset_credits;
  const offline = data.source === 'offline_cache' || (!data.ok && !data.live_error);
  if (!cards) return [`Reset credits: unavailable${offline ? ' offline' : ''}`];
  const detail = cards.details_available ? '' : ' (expiry details unavailable)';
  const lines = [`Reset credits: ${cards.available_count} available${detail}`];
  if (compact) return lines;
  for (const card of cards.credits) {
    const name = card.title || card.reset_type || 'Reset credit';
    const tag = card.expiring_soon ? ' [EXPIRING SOON]' : '';
    let expiry = 'expiry unknown';
    if (card.expired) expiry = `expired (${card.expires_at})`;
    else if (card.expires_at) {
      expiry = `expires in ${duration(card.expires_in_seconds)} (${card.expires_at})`;
    }
    lines.push(`  ${name} (${card.status ?? 'unknown'}) · ${expiry}${tag}`);
  }
  return lines;
}

export function formatQuota(data, { compact = false } = {}) {
  const { credits, individual_limit: individual, advisory: advice } = data;
  const offline = data.source === 'offline_cache';
  const source = offline ? 'offline cache' : data.source;
  const stamp = !compact && data.captured_at ? ` · ${data.captured_at}` : '';
  const lines = [`Codex quota (${source}) · plan: ${data.plan_type ?? 'unknown'}${stamp}`];
  if (data.live_error) lines.push(`Live query failed: ${data.live_error}`);
  for (const w of data.windows) {
    const left = `${w.remaining_percent}% remaining`;
    const used = compact ? '' : ` (${w.used_percent}% used)`;
    lines.push(`  ${w.bucket} ${windowName(w)}: ${left}${used} · ${formatReset(w)}`);
  }
  if (individual) {
    const value = `${individual.used ?? '?'}/${individual.limit ?? '?'}`;
    lines.push(`Individual limit: ${value} ${individual.unit ?? ''} · ${formatReset(individual)}`);
  }
  if (credits && (credits.has_credits || credits.unlimited || numeric(credits.balance))) {
    const balance = credits.unlimited ? 'unlimited' : (credits.balance ?? 'available');
    lines.push(`Extra credits: ${balance}`);
  }
  lines.push(
    ...formatCards(data, compact),
    `Advisory: ${advice.tier} · suggested effort: ${advice.recommended_effort}`,
    ...advice.notes.map((note) => `  ${note}`),
    ...formatAutopilotLines(data, { compact })
  );
  return lines.join('\n');
}

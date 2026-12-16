import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readTextRetry, replaceFile, withStateLock } from '../runtime/jobs/state-lock.mjs';
import { resolveCodexHome, usesCodexApiKey } from '../runtime/targets/codex-models-cache.mjs';
import { cospanHomeDir, realpathNative } from '../runtime/targets/config.mjs';

const WATCH_VERSION = 1;
const MAX_ACKED_ITEMS = 200;
export const PRIVATE_PATH = /\/(?:Users|home|var|tmp|private)\/|\b[A-Za-z]:[\\/]/iu;
const SENSITIVE_TEXT = /eyJ[\w-]+\.[\w-]+\.[\w-]+|\bBearer\s+[\w.~+/-]+=*|\bsk-[\w-]+/iu;

export function isSafeWatchToken(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160 || /[\s\p{Cc}\\]/u.test(trimmed)) return false;
  return !trimmed.startsWith('/') && !PRIVATE_PATH.test(trimmed) && !SENSITIVE_TEXT.test(trimmed);
}

function sanitizeSlugs(slugs) {
  return [...new Set((slugs ?? []).filter(isSafeWatchToken).map((s) => s.trim()))].sort();
}

export function watchFilePath() {
  return path.join(cospanHomeDir(), 'watch.json');
}

function canonicalHome(codexHome, env) {
  const resolved = resolveCodexHome(codexHome, env);
  try {
    return realpathNative(resolved);
  } catch {
    return resolved;
  }
}

export function watchScopeKey({ codexHome, apiKeyMode, env = process.env } = {}) {
  const home = canonicalHome(codexHome, env);
  const mode =
    typeof apiKeyMode === 'boolean' ? apiKeyMode : usesCodexApiKey({ codexHome: home, env });
  const digest = createHash('sha256')
    .update(`${home}|${mode ? 'api_key' : 'chatgpt'}`)
    .digest('hex')
    .slice(0, 16);
  return `${mode ? 'api' : 'sub'}-${digest}`;
}

function normalizeScope(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const known = Array.isArray(raw.known_slugs) ? sanitizeSlugs(raw.known_slugs) : [];
  const acked =
    raw.acked && typeof raw.acked === 'object' && !Array.isArray(raw.acked) ? { ...raw.acked } : {};
  const hasHeartbeat =
    raw.last_heartbeat &&
    typeof raw.last_heartbeat === 'object' &&
    !Array.isArray(raw.last_heartbeat);
  const last = hasHeartbeat ? { ...raw.last_heartbeat } : null;
  return {
    managed: Boolean(raw.managed || raw.seeded_at || known.length),
    seeded: Boolean(raw.seeded_at || known.length),
    seeded_at: typeof raw.seeded_at === 'string' ? raw.seeded_at : null,
    known_slugs: known,
    acked,
    last_heartbeat: last,
  };
}

function readWatchFile(file = watchFilePath(), { strict = false } = {}) {
  let rawText;
  try {
    rawText = readTextRetry(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: WATCH_VERSION, scopes: {} };
    if (strict) throw error;
    return { version: WATCH_VERSION, scopes: {} };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const scopes =
        parsed.scopes && typeof parsed.scopes === 'object' && !Array.isArray(parsed.scopes)
          ? parsed.scopes
          : {};
      return { version: WATCH_VERSION, scopes };
    }
    if (strict) throw new Error(`Invalid watch store format in ${file}`);
  } catch (error) {
    if (strict) throw error;
  }
  return { version: WATCH_VERSION, scopes: {} };
}

function writeWatchFileAtomic(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx' });
    replaceFile(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function updateWatchScope(options, mutate) {
  const file = watchFilePath();
  const key = watchScopeKey(options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  return withStateLock(lock, () => {
    const data = readWatchFile(file, { strict: true });
    const current = normalizeScope(data.scopes[key]) ?? {
      managed: false,
      seeded: false,
      seeded_at: null,
      known_slugs: [],
      acked: {},
      last_heartbeat: null,
    };
    const result = mutate(current);
    if (!result?.changed) {
      return { scopeKey: key, scope: normalizeScope(current), changed: false };
    }
    const persisted = {
      managed: Boolean(current.managed || current.seeded_at || current.known_slugs.length),
      seeded_at: current.seeded_at,
      known_slugs: current.known_slugs,
      acked: current.acked,
      last_heartbeat: current.last_heartbeat,
    };
    data.scopes[key] = persisted;
    writeWatchFileAtomic(file, data);
    return { scopeKey: key, scope: normalizeScope(persisted), changed: true };
  });
}

function pruneAcked(acked) {
  const entries = Object.entries(acked);
  if (entries.length <= MAX_ACKED_ITEMS) return acked;
  entries.sort((a, b) => String(a[1]?.acked_at ?? '').localeCompare(String(b[1]?.acked_at ?? '')));
  return Object.fromEntries(entries.slice(entries.length - MAX_ACKED_ITEMS));
}

export function readWatchScope(options = {}) {
  const file = watchFilePath();
  const key = watchScopeKey(options);
  const data = readWatchFile(file);
  const scope = normalizeScope(data.scopes[key]);
  return {
    path: file,
    scopeKey: key,
    exists: Boolean(scope),
    managed: Boolean(scope?.managed),
    seeded: Boolean(scope?.seeded),
    known_slugs: scope?.known_slugs ?? [],
    acked: scope?.acked ?? {},
    last_heartbeat: scope?.last_heartbeat ?? null,
  };
}

export function seedWatchCatalog({
  codexHome,
  apiKeyMode,
  env = process.env,
  slugs = [],
  now = Date.now(),
} = {}) {
  const clean = sanitizeSlugs(slugs);
  return updateWatchScope({ codexHome, apiKeyMode, env }, (scope) => {
    let changed = false;
    if (!scope.managed) {
      scope.managed = true;
      changed = true;
    }
    if (clean.length && !scope.seeded_at && !scope.known_slugs.length) {
      scope.seeded_at = new Date(now).toISOString();
      scope.known_slugs = clean;
      changed = true;
    }
    return { changed };
  });
}

export function ackWatchItem({
  codexHome,
  apiKeyMode,
  env = process.env,
  id,
  choice = null,
  slug = null,
  knownSlugs = [],
  now = Date.now(),
} = {}) {
  const itemId = id;
  if (!isSafeWatchToken(itemId) || itemId !== itemId.trim()) {
    throw new Error(
      'Invalid --ack alert ID. Pass an exact ask_user[].alert_id without whitespace.'
    );
  }
  if (choice !== null && (!isSafeWatchToken(choice) || choice !== choice.trim())) {
    throw new Error('Invalid --choice. Pass a single non-sensitive value without whitespace.');
  }
  const iso = new Date(now).toISOString();
  const safeKnown = sanitizeSlugs(knownSlugs);
  return updateWatchScope({ codexHome, apiKeyMode, env }, (scope) => {
    if (!scope.seeded_at && safeKnown.length) {
      scope.seeded_at = iso;
      scope.known_slugs = safeKnown;
    }
    scope.acked[itemId] = {
      acked_at: iso,
      ...(choice !== null ? { choice } : {}),
    };
    const inferredSlug =
      slug || (itemId.startsWith('model:new:') ? itemId.slice('model:new:'.length) : null);
    if (isSafeWatchToken(inferredSlug) && !scope.known_slugs.includes(inferredSlug)) {
      scope.known_slugs = [...scope.known_slugs, inferredSlug].sort();
      if (!scope.seeded_at) scope.seeded_at = iso;
    }
    scope.acked = pruneAcked(scope.acked);
    return { changed: true };
  });
}

// Older signatures omitted mode. Only use known group labels from persisted state.
export function heartbeatRoute(last, posture, balance) {
  const { mode = 'single_side', group, bias = 'single_side' } = balance ?? {};
  const route = [posture, mode, group ?? 'none', bias].join('|');
  const prior = typeof last?.signature === 'string' ? last.signature : '';
  const fields = prior.split('|');
  const index = ['dual_side', 'single_side'].includes(fields[1]) ? 2 : 1;
  const restricted = ['codex_only', 'agy_only', 'conserve_both'].includes(fields[index + 1]);
  const released = restricted && (mode === 'single_side' || bias === 'even');
  const previousGroup = ['gemini', '3p'].includes(fields[index]) ? fields[index] : group;
  const changed = !prior.startsWith(route + '|');
  return {
    route,
    cleared: released
      ? `AGY ${previousGroup}: cleared -> ${mode === 'single_side' ? mode : bias}`
      : null,
    announce: changed && mode === 'dual_side' && bias !== 'even',
  };
}

export function claimHeartbeatState({
  codexHome,
  apiKeyMode,
  env = process.env,
  signature,
  posture,
  eventIds = [],
  now = Date.now(),
} = {}) {
  const result = updateWatchScope({ codexHome, apiKeyMode, env }, (scope) => {
    if (scope.last_heartbeat?.signature === signature) return { changed: false };
    scope.last_heartbeat = {
      signature,
      posture,
      event_ids: [...eventIds],
      updated_at: new Date(now).toISOString(),
    };
    return { changed: true };
  });
  return { ...result, claimed: result.changed };
}

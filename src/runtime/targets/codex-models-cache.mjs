import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CODEX_TIERS = ['sol', 'terra', 'astra', 'luna'];
const cache = new Map();

export function parseGptGeneration(slug) {
  if (typeof slug !== 'string') return null;
  const match = /^gpt-(\d+)(?:\.(\d+))?(?:\.(\d+))?-([a-z0-9-]+)$/u.exec(slug);
  if (!match) return null;
  const [, major, minor, patch, tier] = match;
  const version = [major, minor, patch].filter((part) => part !== undefined).join('.');
  const numbers = [major, minor ?? 0, patch ?? 0].map(Number);
  if (!numbers.every(Number.isSafeInteger)) return null;
  return { major: numbers[0], minor: numbers[1], patch: numbers[2], version, tier };
}

export function compareGenerations(left, right) {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

export function resolveCodexHome(home, env = process.env) {
  return path.resolve(home || env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

function readAuth(codexHome) {
  try {
    const file = path.join(codexHome, 'auth.json');
    if (fs.statSync(file).isFile()) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return null;
}

// Only the auth mode crosses this boundary. Never cache or report credentials.
export function usesCodexApiKey({ codexHome, env = process.env } = {}) {
  if (env.CODEX_API_KEY?.trim()) return true;
  const auth = readAuth(resolveCodexHome(codexHome, env)) ?? {};
  const mode = String(auth.auth_mode ?? auth.authMode ?? '').toLowerCase();
  if (['apikey', 'api_key', 'api-key'].includes(mode)) return true;
  const tokens = auth.tokens ?? {};
  if (mode === 'chatgpt' || tokens.access_token || tokens.refresh_token || tokens.id_token) {
    return false;
  }
  return Boolean(auth.CODEX_API_KEY || auth.OPENAI_API_KEY || env.OPENAI_API_KEY?.trim());
}

export function isActiveCodexModel(model, apiKeyMode = false) {
  if (model.upgrade != null) return false;
  if (model.visibility !== undefined && model.visibility !== 'list') return false;
  // An API-ineligible slug needs positive evidence of subscription availability.
  return model.supported_in_api !== false || (!apiKeyMode && model.visibility === 'list');
}

function rankedTier(models, tier) {
  const matches = [];
  for (const model of models) {
    const version = parseGptGeneration(model.slug);
    if (version?.tier === tier) matches.push({ model, version });
  }
  return matches.sort(
    (a, b) =>
      compareGenerations(b.version, a.version) ||
      (a.model.priority ?? Number.MAX_VALUE) - (b.model.priority ?? Number.MAX_VALUE)
  );
}

export function latestCodexModel(models, tier, apiKeyMode) {
  return (
    rankedTier(models, tier).find(({ model }) => isActiveCodexModel(model, apiKeyMode))?.model
      .slug ?? null
  );
}

function validSlug(value) {
  return typeof value === 'string' && value.length > 0 && !/[\s\p{Cc}]/u.test(value);
}

function upgradeTarget(entry) {
  const upgrade = entry?.upgrade;
  const target = typeof upgrade === 'string' ? upgrade : upgrade?.model;
  return validSlug(target) ? target : null;
}

// Never suggest an intermediate, hidden, unlisted, or cyclic destination.
export function resolveCodexUpgrade(models, slug, apiKeyMode) {
  const bySlug = new Map(models.map((model) => [model.slug, model]));
  const seen = new Set([slug]);
  let next = upgradeTarget(bySlug.get(slug));
  while (next && !seen.has(next)) {
    seen.add(next);
    const entry = bySlug.get(next);
    if (entry && isActiveCodexModel(entry, apiKeyMode)) return next;
    next = upgradeTarget(entry);
  }
  return null;
}

export function resolveCodexMappings(models, builtinMappings, apiKeyMode) {
  const mappings = { ...builtinMappings };
  if (!models.length) return mappings;
  for (const tier of CODEX_TIERS) {
    const active = latestCodexModel(models, tier, apiKeyMode);
    if (active) {
      mappings[tier] = active;
      continue;
    }
    // A renamed tier may have retired the built-in slug or removed it entirely.
    const candidates = rankedTier(models, tier).filter(({ model }) => upgradeTarget(model));
    for (const { model } of candidates) {
      const terminal = resolveCodexUpgrade(models, model.slug, apiKeyMode);
      if (!terminal) continue;
      mappings[tier] = terminal;
      break;
    }
  }
  return mappings;
}

function supportedEfforts(levels) {
  const efforts = new Set();
  if (!Array.isArray(levels)) return [];
  for (const level of levels) {
    const effort = typeof level === 'string' ? level : level?.effort;
    if (typeof effort === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(effort)) {
      efforts.add(effort);
    }
  }
  return [...efforts];
}

function modelInfo(entry) {
  const slug = entry?.slug || entry?.id;
  if (!validSlug(slug)) return null;
  const info = { slug };
  if (entry.visibility !== undefined) info.visibility = entry.visibility;
  if (Number.isFinite(entry.priority)) info.priority = entry.priority;
  if (typeof entry.supported_in_api === 'boolean') info.supported_in_api = entry.supported_in_api;
  const model = upgradeTarget(entry);
  // Unrecognized retirement metadata is neither an active listing nor a usable redirect.
  if (entry.upgrade != null && !model) return null;
  if (model) {
    const date = entry.upgrade?.retirement_at;
    info.upgrade = { model };
    if (typeof date === 'string' && !/\p{Cc}/u.test(date)) info.upgrade.retirement_at = date;
  }
  const levels = supportedEfforts(entry.supported_reasoning_levels);
  if (levels.length) info.supported_reasoning_levels = levels;
  return info;
}

function parseCache(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.models)) throw new Error('expected a models array');
  const models = data.models.map(modelInfo).filter(Boolean);
  const efforts = new Set(models.flatMap((entry) => entry.supported_reasoning_levels ?? []));
  return { models, efforts: [...efforts] };
}

export function readCodexModelsCache(codexHome) {
  const file = path.join(resolveCodexHome(codexHome), 'models_cache.json');
  const result = {
    path: file,
    exists: true,
    readable: false,
    error: null,
    models: [],
    efforts: [],
  };
  let key;
  let content;
  try {
    const stat = fs.statSync(file, { bigint: true });
    if (!stat.isFile()) throw new Error('expected a regular file');
    key = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const previous = cache.get(file);
    // Coarse timestamps can hide in-place edits. Don't retain a second copy of the catalog.
    const bytes = fs.readFileSync(file);
    content = createHash('sha256').update(bytes).digest('hex');
    if (previous?.key === key && previous.content === content) return previous.result;
    try {
      Object.assign(result, parseCache(bytes.toString('utf8')), { readable: true });
    } catch (error) {
      result.error = `Could not parse ${file}: ${error.message}`;
    }
  } catch (error) {
    cache.delete(file);
    result.exists = error.code !== 'ENOENT';
    if (result.exists) result.error = `Could not read ${file}: ${error.message}`;
    return result;
  }
  cache.set(file, { key, content, result });
  return result;
}

export function checkCodexModelEffort(catalog, model, effort, explicit) {
  if (!catalog || !model || !effort) return;
  const entry = catalog.models.find((item) => item.slug === model);
  const supported = entry?.supported_reasoning_levels;
  if (!supported?.length || supported.includes(effort)) return;
  const message = `invalid --effort "${effort}" for ${model} (expected ${supported.join('|')})`;
  if (explicit) throw new Error(message);
  process.stderr.write(`cospan: warning: ${message}. Check your Codex defaults.\n`);
}

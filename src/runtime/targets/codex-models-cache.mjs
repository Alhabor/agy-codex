import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CODEX_TIERS = ['sol', 'terra', 'astra', 'luna'];
export const CODEX_SEMANTIC_ROLES = ['flagship', 'workhorse', 'light'];
const KNOWN_TIER_SET = new Set(CODEX_TIERS);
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

const SECRET_PATTERN = /eyJ[\w-]+\.[\w-]+\.[\w-]+|\bBearer\s+[\w.~+/-]+=*|\bsk-[\w-]+/giu;
const LOCAL_PATH_PATTERN = /(?:\/(?:Users|home|var|tmp|private)\/[^\s,;)]+|[A-Za-z]:\\[^\s,;)]+)/gu;

function cleanMetadataText(value, maxLen) {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(SECRET_PATTERN, '[redacted]')
    .replace(LOCAL_PATH_PATTERN, '[path]')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function cleanModalities(values) {
  if (!Array.isArray(values)) return [];
  const items = [];
  for (const item of values) {
    if (typeof item === 'string' && /^[a-z0-9_-]{1,32}$/iu.test(item)) {
      const normalized = item.toLowerCase();
      if (!items.includes(normalized)) items.push(normalized);
    }
  }
  return items;
}

function modelInfo(entry) {
  const slug = entry?.slug || entry?.id;
  if (!validSlug(slug)) return null;
  const info = { slug };
  if (entry.visibility !== undefined) info.visibility = entry.visibility;
  if (Number.isFinite(entry.priority)) info.priority = entry.priority;
  if (typeof entry.supported_in_api === 'boolean') info.supported_in_api = entry.supported_in_api;
  const displayName = cleanMetadataText(entry.display_name, 120);
  if (displayName) info.display_name = displayName;
  const description = cleanMetadataText(entry.description, 240);
  if (description) info.description = description;
  if (
    typeof entry.default_reasoning_level === 'string' &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(entry.default_reasoning_level)
  ) {
    info.default_reasoning_level = entry.default_reasoning_level;
  }
  const modalities = cleanModalities(entry.input_modalities);
  if (modalities.length) info.input_modalities = modalities;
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

const FLAGSHIP_DESC = /\b(most capable|flagship|complex|deep|reasoning|professional|frontier)\b/iu;
const WORKHORSE_DESC = /\b(everyday|go-to|coding|balanced|general|fast.*coding)\b/iu;
const LIGHT_DESC = /\b(affordable|easier|simple|simpler|light|mini|cheap|spark|small)\b/iu;

function isLegacyDescription(entry) {
  return /\b(previous generation|legacy|older)\b/iu.test(entry?.description ?? '');
}

function capabilityDepth(entry) {
  const levels = entry?.supported_reasoning_levels ?? [];
  let score = 0;
  if (levels.includes('persistent')) score += 3;
  if (levels.includes('ultra')) score += 2;
  if (levels.includes('max')) score += 1;
  return score;
}

function compareUnknownCandidates(left, right) {
  const leftGen = parseGptGeneration(left.slug);
  const rightGen = parseGptGeneration(right.slug);
  if (leftGen && rightGen) {
    const diff = compareGenerations(rightGen, leftGen);
    if (diff !== 0) return diff;
  } else if (leftGen !== rightGen) {
    return leftGen ? -1 : 1;
  }
  const depthDiff = capabilityDepth(right) - capabilityDepth(left);
  if (depthDiff !== 0) return depthDiff;
  return (left.priority ?? Number.MAX_VALUE) - (right.priority ?? Number.MAX_VALUE);
}

function isNewerGeneration(candidateSlug, baselineSlug) {
  const candidate = parseGptGeneration(candidateSlug);
  const baseline = parseGptGeneration(baselineSlug);
  return Boolean(candidate && baseline && compareGenerations(candidate, baseline) > 0);
}

function isUnknownActiveFamily(entry) {
  const parsed = parseGptGeneration(entry.slug);
  return !parsed || !KNOWN_TIER_SET.has(parsed.tier);
}

function roleSummary(entry, fallbackSlug, { provisional = false, source }) {
  return {
    slug: entry?.slug ?? fallbackSlug,
    provisional,
    source,
    ...(entry?.display_name ? { display_name: entry.display_name } : {}),
    ...(entry?.supported_reasoning_levels
      ? { supported_reasoning_levels: entry.supported_reasoning_levels }
      : {}),
    ...(entry?.default_reasoning_level
      ? { default_reasoning_level: entry.default_reasoning_level }
      : {}),
    ...(entry?.input_modalities ? { input_modalities: entry.input_modalities } : {}),
  };
}

const LIGHT_SLUG = /(?:^|[-_])(mini|nano|light|spark|luna)(?:$|[-_])/iu;

function isLightEntry(entry) {
  return LIGHT_DESC.test(entry?.description ?? '') || LIGHT_SLUG.test(entry?.slug ?? '');
}

function pickUnknownForRole(unknowns, role, usedSlugs, knownSlug) {
  const fresh = unknowns.filter(
    (entry) => !isLegacyDescription(entry) && !usedSlugs.has(entry.slug)
  );
  if (!fresh.length) return null;
  const matcher =
    role === 'flagship' ? FLAGSHIP_DESC : role === 'workhorse' ? WORKHORSE_DESC : LIGHT_DESC;
  const matched = fresh.filter((entry) => {
    const desc = entry.description ?? '';
    if (role === 'flagship' && isLightEntry(entry)) return false;
    if (role === 'workhorse' && isLightEntry(entry) && !WORKHORSE_DESC.test(desc)) return false;
    if (matcher.test(desc)) return true;
    if (role === 'flagship') return capabilityDepth(entry) >= 2 || entry.priority === 1;
    if (role === 'workhorse') return capabilityDepth(entry) >= 1 && (entry.priority ?? 99) <= 5;
    return false;
  });
  const nonLight = fresh.filter((entry) => !isLightEntry(entry));
  const pool = matched.length ? matched : role === 'flagship' && !knownSlug ? nonLight : [];
  pool.sort(compareUnknownCandidates);
  const top = pool[0] ?? null;
  if (!top) return null;
  if (!knownSlug) return top;
  if (isNewerGeneration(top.slug, knownSlug)) return top;
  return null;
}

function directRolePin(mappings, role) {
  if (!mappings || !Object.hasOwn(mappings, role)) return null;
  return mappings[role] && mappings[role] !== 'auto' ? mappings[role] : null;
}

function fallbackActiveModel(active, role) {
  if (!active.length) return null;
  const pool = role === 'flagship' ? active.filter((entry) => !isLightEntry(entry)) : active;
  return [...(pool.length ? pool : active)].sort(compareUnknownCandidates)[0] ?? null;
}

export function classifyCodexModels(
  models = [],
  apiKeyMode = false,
  mappings = null,
  pinned = null
) {
  const active = models.filter((entry) => isActiveCodexModel(entry, apiKeyMode));
  const bySlug = new Map(models.map((entry) => [entry.slug, entry]));
  const latestByTier = Object.fromEntries(
    CODEX_TIERS.map((tier) => [tier, latestCodexModel(models, tier, apiKeyMode)])
  );
  const unknowns = active.filter(isUnknownActiveFamily).sort(compareUnknownCandidates);
  const used = new Set();

  const pickRole = (role, tierOrder, fallback) => {
    const directPin = directRolePin(mappings, role);
    if (directPin) {
      used.add(directPin);
      return roleSummary(bySlug.get(directPin), directPin, {
        provisional: false,
        source: `pin:${role}`,
      });
    }
    const primaryTier = tierOrder[0];
    const pinnedSlug = mappings?.[primaryTier];
    const primaryLatest = latestByTier[primaryTier];
    const latestKnown = tierOrder.map((tier) => latestByTier[tier]).find(Boolean) ?? null;
    const explicitPin =
      pinnedSlug &&
      (pinned?.has?.(primaryTier) ||
        (primaryLatest ? pinnedSlug !== primaryLatest : pinnedSlug !== fallback));
    if (explicitPin) {
      used.add(pinnedSlug);
      return roleSummary(bySlug.get(pinnedSlug), pinnedSlug, {
        provisional: false,
        source: `pin:${primaryTier}`,
      });
    }
    const unknownWinner = pickUnknownForRole(unknowns, role, used, latestKnown);
    if (unknownWinner) {
      used.add(unknownWinner.slug);
      return roleSummary(unknownWinner, unknownWinner.slug, {
        provisional: true,
        source: 'inferred:unknown-family',
      });
    }
    if (latestKnown) {
      const matchedTier = tierOrder.find((tier) => latestByTier[tier] === latestKnown);
      used.add(latestKnown);
      return roleSummary(bySlug.get(latestKnown), latestKnown, {
        provisional: false,
        source: `tier:${matchedTier}`,
      });
    }
    const activeFallback = fallbackActiveModel(active, role);
    if (activeFallback) {
      used.add(activeFallback.slug);
      return roleSummary(activeFallback, activeFallback.slug, {
        provisional: true,
        source: 'fallback:active',
      });
    }
    const fallbackSlug = pinnedSlug ?? fallback;
    used.add(fallbackSlug);
    return roleSummary(bySlug.get(fallbackSlug), fallbackSlug, {
      provisional: !active.length,
      source: 'fallback',
    });
  };

  const flagship = pickRole('flagship', ['astra'], 'gpt-6.3-astra');
  const workhorse = pickRole('workhorse', ['sol', 'terra'], 'gpt-6.2-sol');
  const light = pickRole('light', ['luna', 'sol'], 'gpt-6-luna');

  return {
    active_count: active.length,
    roles: { flagship, workhorse, light },
    latest_by_tier: latestByTier,
    unknown_families: unknowns.map((entry) => ({
      slug: entry.slug,
      ...(entry.display_name ? { display_name: entry.display_name } : {}),
      ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
      ...(entry.supported_reasoning_levels
        ? { supported_reasoning_levels: entry.supported_reasoning_levels }
        : {}),
    })),
  };
}

export function resolveCodexSemanticRole(
  role,
  models = [],
  mappings = null,
  apiKeyMode = false,
  pinned = null
) {
  if (!CODEX_SEMANTIC_ROLES.includes(role)) return null;
  return classifyCodexModels(models, apiKeyMode, mappings, pinned).roles[role]?.slug ?? null;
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

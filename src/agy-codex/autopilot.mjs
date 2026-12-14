import {
  classifyCodexModels,
  CODEX_TIERS,
  compareGenerations,
  isActiveCodexModel,
  parseGptGeneration,
  readCodexModelsCache,
  resolveCodexHome,
  usesCodexApiKey,
} from '../runtime/targets/codex-models-cache.mjs';
import { inspectCodexConfigToml } from './diagnostics.mjs';
import { planAstraEfforts } from './profile-routing.mjs';
import {
  ackWatchItem,
  claimHeartbeatState,
  isSafeWatchToken,
  readWatchScope,
  seedWatchCatalog,
} from './watch.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
const SMOOTHING = 0.05;
const KNOWN_TIER_SET = new Set(CODEX_TIERS);

const SEVERITY = {
  unknown: 0,
  surplus: 1,
  balanced: 2,
  conserve: 3,
  tight: 4,
  exhausted: 5,
};

const POSTURE_TARGETS = {
  surplus: { agy_share: 'low', agy_share_target: 40, offload_routine: true, fanout: 'allowed' },
  balanced: {
    agy_share: 'primary',
    agy_share_target: 60,
    offload_routine: false,
    fanout: 'targeted',
  },
  conserve: { agy_share: 'heavy', agy_share_target: 80, offload_routine: false, fanout: 'trim' },
  tight: { agy_share: 'heavy', agy_share_target: 95, offload_routine: false, fanout: 'pause' },
  exhausted: { agy_share: 'only', agy_share_target: 100, offload_routine: false, fanout: 'pause' },
  unknown: {
    agy_share: 'primary',
    agy_share_target: 60,
    offload_routine: false,
    fanout: 'targeted',
  },
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isHardDenied(quota) {
  return (
    quota.ordinary_usage_allowed === false ||
    quota.rate_limit_reached_type !== null ||
    quota.spend_control_reached === true
  );
}

function windowPosture(window, paceRatio) {
  const { remaining_percent: remaining, used_percent: used, resets_in_seconds: left } = window;
  if (remaining === 0) return 'exhausted';
  const nearFinalReset = left !== null && left <= 6 * HOUR && remaining >= 8;
  if ((remaining <= 15 && !nearFinalReset) || (remaining <= 35 && paceRatio >= 1.6)) {
    return 'tight';
  }
  if (remaining <= 25 || (used >= 15 && paceRatio >= 1.2)) return 'conserve';
  const nearReset = left !== null && left <= 36 * HOUR && remaining >= 20;
  if (nearReset || (remaining >= 50 && paceRatio <= 0.8)) return 'surplus';
  return 'balanced';
}

export function computeWindowPacing(window) {
  if (window && !window.expired && window.remaining_percent === 0) {
    return {
      status: 'exhausted',
      elapsed_percent: null,
      pace_ratio: null,
      remaining_days: null,
      daily_budget_percent: null,
      long_window: Boolean(Number.isFinite(window.window_minutes) && window.window_minutes >= 1440),
    };
  }
  const invalid =
    !window ||
    window.expired ||
    !Number.isFinite(window.window_minutes) ||
    window.window_minutes <= 0 ||
    window.resets_in_seconds === null;
  if (invalid) {
    return {
      status: 'unknown',
      elapsed_percent: null,
      pace_ratio: null,
      remaining_days: null,
      daily_budget_percent: null,
      long_window: false,
    };
  }
  const durationSec = window.window_minutes * 60;
  const left = clamp(window.resets_in_seconds, 0, durationSec);
  const elapsedFraction = clamp(1 - left / durationSec, 0, 1);
  const usedFraction = clamp(window.used_percent / 100, 0, 1);
  const paceRatio = round2((usedFraction + SMOOTHING) / (elapsedFraction + SMOOTHING));
  const longWindow = window.window_minutes >= 1440;
  const remainingDays = longWindow ? round2(left / DAY) : null;
  const dailyBudget =
    longWindow && left > 0 ? round1(Math.min(100, (window.remaining_percent * DAY) / left)) : null;
  return {
    status: windowPosture(window, paceRatio),
    elapsed_percent: round1(elapsedFraction * 100),
    pace_ratio: paceRatio,
    remaining_days: remainingDays,
    daily_budget_percent: dailyBudget,
    long_window: longWindow,
  };
}

function compareWorstWindow(left, right) {
  const sevDiff = SEVERITY[right.pacing.status] - SEVERITY[left.pacing.status];
  if (sevDiff !== 0) return sevDiff;
  // When both windows are exhausted, the longest reset governs true recovery time.
  if (left.pacing.status === 'exhausted') {
    return (right.resets_in_seconds ?? 0) - (left.resets_in_seconds ?? 0);
  }
  const remDiff = left.remaining_percent - right.remaining_percent;
  if (remDiff !== 0) return remDiff;
  return (right.pacing.pace_ratio ?? 0) - (left.pacing.pace_ratio ?? 0);
}

function summarizePacing(posture, governing) {
  const g = governing ?? {};
  const gp = g.pacing ?? {};
  return {
    posture,
    bucket: g.bucket ?? null,
    slot: g.slot ?? null,
    window_minutes: g.window_minutes ?? null,
    used_percent: g.used_percent ?? null,
    remaining_percent: g.remaining_percent ?? null,
    elapsed_percent: gp.elapsed_percent ?? null,
    pace_ratio: gp.pace_ratio ?? null,
    remaining_days: gp.remaining_days ?? null,
    daily_budget_percent: gp.daily_budget_percent ?? null,
    resets_at: g.resets_at ?? null,
    resets_at_epoch: g.resets_at_epoch ?? null,
    resets_in_seconds: g.resets_in_seconds ?? null,
  };
}

export function evaluateQuotaPacing(quota, ordinary = 'codex') {
  const enriched = (quota.windows ?? []).map((w) => ({ ...w, pacing: computeWindowPacing(w) }));
  const isOrdinary = (w) => w.bucket === 'codex' || w.bucket === ordinary;
  const ordinaryWindows = enriched.filter(isOrdinary);
  const freshOrdinary = ordinaryWindows.filter((w) => !w.expired);
  const governing = [...freshOrdinary].sort(compareWorstWindow)[0] ?? null;
  const staleOffline =
    quota.source !== 'live' && ordinaryWindows.length > 0 && freshOrdinary.length === 0;

  let posture = governing?.pacing.status ?? 'unknown';
  if (!quota.ok || staleOffline) {
    posture = 'unknown';
  } else if (isHardDenied(quota) || freshOrdinary.some((w) => w.remaining_percent === 0)) {
    // Hard denials or zero remaining always override unlimited credits.
    posture = 'exhausted';
  } else if (quota.credits?.unlimited) {
    posture = 'surplus';
  } else if (quota.reset_credits?.expiring_soon_count > 0 && posture !== 'tight') {
    posture = 'surplus';
  }

  return { windows: enriched, pacing: summarizePacing(posture, governing) };
}

function pickEffort(roleInfo, desired) {
  const plan = planAstraEfforts(roleInfo?.supported_reasoning_levels);
  return plan?.[desired] ?? desired;
}

function buildRecommendations(posture, roles) {
  const flagship = roles.flagship;
  const workhorse = roles.workhorse;
  const spec = (roleName, roleInfo, level) => ({
    role: roleName,
    model: roleInfo.slug,
    effort: pickEffort(roleInfo, level),
  });
  if (posture === 'exhausted') {
    return { quick: null, build: null, complex: null, audit: null };
  }
  if (posture === 'tight') {
    return {
      quick: spec('workhorse', workhorse, 'low'),
      build: spec('workhorse', workhorse, 'low'),
      complex: spec('workhorse', workhorse, 'medium'),
      audit: spec('workhorse', workhorse, 'medium'),
    };
  }
  if (posture === 'conserve') {
    return {
      quick: spec('workhorse', workhorse, 'low'),
      build: spec('workhorse', workhorse, 'low'),
      complex: spec('flagship', flagship, 'medium'),
      audit: spec('flagship', flagship, 'high'),
    };
  }
  if (posture === 'surplus') {
    return {
      quick: spec('flagship', flagship, 'low'),
      build: spec('flagship', flagship, 'high'),
      complex: spec('flagship', flagship, 'high'),
      audit: spec('flagship', flagship, 'high'),
    };
  }
  return {
    quick: spec('workhorse', workhorse, 'low'),
    build: spec('workhorse', workhorse, 'medium'),
    complex: spec('flagship', flagship, 'high'),
    audit: spec('flagship', flagship, 'high'),
  };
}

function maxKnownGeneration(knownSlugs, tier) {
  let best = null;
  for (const slug of knownSlugs) {
    const parsed = parseGptGeneration(slug);
    if (!parsed || parsed.tier !== tier) continue;
    if (!best || compareGenerations(parsed, best) > 0) best = parsed;
  }
  return best;
}

function isStructuralNewModel(entry, knownSlugs) {
  const parsed = parseGptGeneration(entry.slug);
  if (!parsed || !KNOWN_TIER_SET.has(parsed.tier)) {
    return { structural: true, category: 'new_family' };
  }
  const previous = maxKnownGeneration(knownSlugs, parsed.tier);
  if (!previous) return { structural: true, category: 'new_tier' };
  if (parsed.tier === 'astra') {
    // Minor same-major flagship bumps auto-route silently; major generations warrant a heads-up.
    return parsed.major > previous.major
      ? { structural: true, category: 'major_flagship' }
      : { structural: false };
  }
  return compareGenerations(parsed, previous) > 0
    ? { structural: true, category: `newer_${parsed.tier}` }
    : { structural: false };
}

function roleForSlug(slug, roles) {
  for (const [name, info] of Object.entries(roles)) {
    if (info?.slug === slug) return name;
  }
  return null;
}

function collectModelPrompts({ catalog, apiKeyMode, classification, watchScope, codexHome, env }) {
  const items = [];
  if (watchScope?.seeded && catalog.readable) {
    const known = new Set(watchScope.known_slugs);
    const active = catalog.models.filter((entry) => isActiveCodexModel(entry, apiKeyMode));
    for (const entry of active) {
      if (!isSafeWatchToken(entry.slug) || known.has(entry.slug)) continue;
      const check = isStructuralNewModel(entry, watchScope.known_slugs);
      if (!check.structural) continue;
      const role = roleForSlug(entry.slug, classification.roles);
      const alertId = `model:new:${entry.slug}`;
      const suggestion =
        check.category === 'newer_sol' || role === 'workhorse'
          ? `Adopt ${entry.slug} as your workhorse/subagent tier to save flagship quota.`
          : `Review whether to adopt ${entry.slug}${role ? ` as ${role}` : ''} in your routing.`;
      items.push({
        alert_id: alertId,
        kind: 'new_model',
        slug: entry.slug,
        ...(role ? { role } : {}),
        reason: `New Codex model detected in models_cache.json: ${entry.slug}.`,
        suggested_action: suggestion,
        choices: ['adopt', 'keep'],
        ack_command: `agy-codex quota --ack ${alertId}`,
      });
    }
  }
  const toml = inspectCodexConfigToml({
    codexHome,
    env,
    modelsCache: { ...catalog, apiKeyMode },
  });
  for (const advisory of toml.modelAdvisories ?? []) {
    if (advisory.code !== 'codex-model-retirement') continue;
    const alertId = `model:retiring:${advisory.model}`;
    items.push({
      alert_id: alertId,
      kind: 'retiring_model',
      slug: advisory.model,
      field: advisory.field,
      target: advisory.target,
      ...(advisory.retirement_at ? { retirement_at: advisory.retirement_at } : {}),
      reason: advisory.message,
      suggested_action: advisory.target
        ? `Update ${advisory.field} in ~/.codex/config.toml to "${advisory.target}".`
        : `Review ${advisory.field} in ~/.codex/config.toml before retirement.`,
      choices: ['upgrade', 'defer'],
      ack_command: `agy-codex quota --ack ${alertId}`,
    });
  }
  return items;
}

function collectQuotaPrompts(quota, pacing) {
  const items = [];
  const resetKey = pacing.resets_at_epoch ?? 'unknown';
  if (pacing.posture === 'exhausted') {
    const alertId = `quota:exhausted:${resetKey}`;
    const cards = quota.reset_credits?.available_count ?? 0;
    const creditNote =
      cards > 0
        ? ` You have ${cards} reset credit(s) available (never redeemed automatically).`
        : '';
    const until = pacing.resets_at ? ` until ${pacing.resets_at}` : '';
    items.push({
      alert_id: alertId,
      kind: 'quota_exhausted',
      reason: `Codex quota is exhausted${until}.${creditNote}`,
      suggested_action:
        'Keep work in Antigravity until reset, or confirm if you want to redeem a reset credit.',
      choices:
        cards > 0
          ? ['wait_for_reset', 'continue_agy_only', 'manual_redeem']
          : ['wait_for_reset', 'continue_agy_only'],
      ack_command: `agy-codex quota --ack ${alertId}`,
    });
  } else if (
    pacing.posture === 'tight' ||
    (pacing.posture === 'conserve' && (pacing.pace_ratio ?? 0) >= 1.5)
  ) {
    const alertId = `quota:overpace:${resetKey}`;
    items.push({
      alert_id: alertId,
      kind: 'quota_overpace',
      reason:
        `Codex quota is burning ahead of schedule (${pacing.remaining_percent}% remaining, ` +
        `pace ${pacing.pace_ratio}x).`,
      suggested_action:
        'Autopilot shifted routine work to Antigravity and kept Codex for audits and stuck loops.',
      choices: ['keep_conserving', 'override_for_task'],
      ack_command: `agy-codex quota --ack ${alertId}`,
    });
  }
  if (quota.source === 'live' && quota.reset_credits?.credits?.length) {
    for (const card of quota.reset_credits.credits) {
      if (!card.expiring_soon || !card.expires_at) continue;
      const alertId = `credit:expiring:${card.expires_at}`;
      items.push({
        alert_id: alertId,
        kind: 'expiring_credit',
        expires_at: card.expires_at,
        reason: `A Codex reset credit expires soon (${card.expires_at}).`,
        suggested_action:
          'You can use Codex generously now, or decide whether to redeem the credit before expiry.',
        choices: ['use_generously', 'ignore'],
        ack_command: `agy-codex quota --ack ${alertId}`,
      });
    }
  }
  return items;
}

export function buildAutopilotContext({
  quota,
  pacing,
  codexHome,
  env = process.env,
  mappings = null,
  pinnedTiers = null,
} = {}) {
  const home = resolveCodexHome(codexHome, env);
  const catalog = readCodexModelsCache(home);
  const apiKeyMode = usesCodexApiKey({ codexHome: home, env });
  const classification = classifyCodexModels(catalog.models, apiKeyMode, mappings, pinnedTiers);
  const watchScope = readWatchScope({ codexHome: home, apiKeyMode, env });
  const acked = watchScope.acked ?? {};
  const rawPrompts = [
    ...collectModelPrompts({
      catalog,
      apiKeyMode,
      classification,
      watchScope,
      codexHome: home,
      env,
    }),
    ...collectQuotaPrompts(quota, pacing),
  ];
  const askUser = rawPrompts.filter((item) => !Object.hasOwn(acked, item.alert_id));
  const posture = pacing.posture;
  const targets = POSTURE_TARGETS[posture] ?? POSTURE_TARGETS.balanced;

  return {
    watchScope,
    models: {
      cache_readable: catalog.readable,
      active_count: classification.active_count,
      roles: classification.roles,
      latest_by_tier: classification.latest_by_tier,
      unknown_families: classification.unknown_families,
    },
    autopilot: {
      posture,
      confidence: posture === 'unknown' ? 'low' : quota.source === 'live' ? 'high' : 'offline',
      ...targets,
      // Antigravity has no local quota meter, so agy_share_target is a routing target.
      agy_share_note: 'Target split (no local Antigravity quota meter).',
      recommended: buildRecommendations(posture, classification.roles),
      ask_user: askUser,
    },
  };
}

export function formatAutopilotLines(data, { compact = false } = {}) {
  const { pacing, models, autopilot } = data;
  if (!autopilot || !pacing) return [];
  const lines = [];
  const paceParts = [
    `posture: ${autopilot.posture}`,
    `AGY target: ~${autopilot.agy_share_target}%`,
  ];
  if (pacing.pace_ratio !== null) paceParts.push(`pace: ${pacing.pace_ratio}x`);
  if (pacing.daily_budget_percent !== null) {
    paceParts.push(`daily budget: ${pacing.daily_budget_percent}%/d`);
  }
  lines.push(`Autopilot: ${paceParts.join(' · ')}`);
  if (!compact && models?.roles) {
    const { flagship, workhorse, light } = models.roles;
    lines.push(
      `Models: flagship=${flagship.slug}${flagship.provisional ? ' (provisional)' : ''}, ` +
        `workhorse=${workhorse.slug}${workhorse.provisional ? ' (provisional)' : ''}, ` +
        `light=${light.slug}${light.provisional ? ' (provisional)' : ''}`
    );
  }
  for (const item of autopilot.ask_user ?? []) {
    lines.push(`Action needed [${item.alert_id}]: ${item.reason} ${item.suggested_action}`);
  }
  return lines;
}

export function buildHeartbeatNotice(report, watchScope) {
  if (!watchScope?.seeded || !report?.autopilot) return null;
  const { autopilot, pacing } = report;
  const events = (autopilot.ask_user ?? []).map((item) => item.alert_id);
  const notablePosture = ['conserve', 'tight', 'exhausted', 'surplus'].includes(autopilot.posture);
  const postureChanged = notablePosture && watchScope.last_heartbeat?.posture !== autopilot.posture;
  if (!events.length && !postureChanged) return null;
  const signature = `${autopilot.posture}|${events.join(',')}`;
  if (watchScope.last_heartbeat?.signature === signature) return null;
  const parts = [];
  if (pacing.remaining_percent !== null) {
    const pace = pacing.pace_ratio !== null ? `, pace ${pacing.pace_ratio}x` : '';
    parts.push(`quota ${pacing.remaining_percent}% left${pace} -> ${autopilot.posture}`);
  } else {
    parts.push(`posture -> ${autopilot.posture}`);
  }
  if (events.length) {
    parts.push(`ask user: ${events.join(', ')}`);
  }
  return {
    signature,
    posture: autopilot.posture,
    eventIds: events,
    line: `[agy-codex] ${parts.join(' | ')} (run \`agy-codex quota --json\` for details).`,
  };
}

export function seedCodexModelWatch({ codexHome, env = process.env, now = Date.now() } = {}) {
  const home = resolveCodexHome(codexHome, env);
  const apiKeyMode = usesCodexApiKey({ codexHome: home, env });
  const { readable, models } = readCodexModelsCache(home);
  const slugs = readable
    ? models.filter((m) => isActiveCodexModel(m, apiKeyMode)).map((m) => m.slug)
    : [];
  return seedWatchCatalog({ codexHome: home, apiKeyMode, env, slugs, now });
}

export function acknowledgeCodexQuotaAlert({
  id,
  choice = null,
  codexHome,
  env = process.env,
  now = Date.now(),
} = {}) {
  const home = resolveCodexHome(codexHome, env);
  const apiKeyMode = usesCodexApiKey({ codexHome: home, env });
  const { models } = readCodexModelsCache(home);
  const knownSlugs = models.filter((m) => isActiveCodexModel(m, apiKeyMode)).map((m) => m.slug);
  return ackWatchItem({ codexHome: home, apiKeyMode, env, id, choice, knownSlugs, now });
}

export async function runPassiveHeartbeat(
  job,
  readOfflineQuota,
  {
    codexHome,
    sessionsDir,
    mappings = null,
    env = process.env,
    now = Date.now(),
    write = (s) => process.stderr.write(s),
  } = {}
) {
  if (job?.target !== 'codex' || env.COSPAN_HEARTBEAT === '0') return false;
  try {
    const home = resolveCodexHome(codexHome, env);
    const apiKeyMode = usesCodexApiKey({ codexHome: home, env });
    let watchScope = readWatchScope({ codexHome: home, apiKeyMode, env });
    if (!watchScope.managed) return false;
    if (!watchScope.seeded) {
      const seeded = seedCodexModelWatch({ codexHome: home, env, now });
      if (seeded.scope) watchScope = { ...watchScope, ...seeded.scope };
    }
    const quota = await readOfflineQuota({
      offline: true,
      codexHome: home,
      sessionsDir,
      mappings,
      env,
      now,
    });
    const notice = buildHeartbeatNotice(quota, watchScope);
    if (!notice) return false;
    // Claim atomically under lock before writing so concurrent waiters never duplicate output.
    const { claimed } = claimHeartbeatState({ codexHome: home, apiKeyMode, env, now, ...notice });
    if (!claimed) return false;
    write(`${notice.line}\n`);
    return true;
  } catch {
    return false;
  }
}

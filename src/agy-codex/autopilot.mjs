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
import { computeWindowPacing, balanceTargets, bothConstrainedAlert } from './balance.mjs';
import { inspectCodexConfigToml } from './diagnostics.mjs';
import { planAstraEfforts } from './profile-routing.mjs';
import {
  ackWatchItem,
  claimHeartbeatState,
  heartbeatRoute,
  isSafeWatchToken,
  readWatchScope,
  seedWatchCatalog,
} from './watch.mjs';

export { computeWindowPacing };

const KNOWN_TIER_SET = new Set(CODEX_TIERS);

const SEVERITY = {
  unknown: 0,
  surplus: 1,
  balanced: 2,
  conserve: 3,
  tight: 4,
  exhausted: 5,
};

function isHardDenied(quota) {
  return (
    quota.ordinary_usage_allowed === false ||
    quota.rate_limit_reached_type !== null ||
    quota.spend_control_reached === true
  );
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

  const weekly = freshOrdinary.find((w) => w.window_minutes === 10080);
  const pacing = summarizePacing(posture, governing);
  pacing.headroom_vs_pace = weekly?.pacing.headroom_vs_pace ?? null;
  return { windows: enriched, pacing };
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

function collectQuotaPrompts(quota, pacing, balance) {
  const items = [];
  const resetKey = pacing.resets_at_epoch ?? 'unknown';
  if (balance.bias === 'conserve_both') {
    items.push(bothConstrainedAlert(quota.agy, pacing));
  } else if (pacing.posture === 'exhausted') {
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
    items.push(overpacePrompt(quota, pacing, balance, resetKey));
  }
  if (quota.source === 'live' && balance.bias !== 'conserve_both') {
    const constrained = ['tight', 'exhausted'].includes(pacing.posture);
    for (const card of quota.reset_credits?.credits ?? []) {
      if (card.expiring_soon && card.expires_at) items.push(creditPrompt(card, constrained));
    }
  }
  return items;
}

function overpacePrompt(quota, pacing, balance, resetKey) {
  const alertId = `quota:overpace:${resetKey}`;
  const agyExhausted = balance.bias === 'codex_only';
  const agyTight = balance.bias === 'codex_lean' && balance.agy_share_target <= 5;
  const agyGroup = quota.agy?.group ?? 'active';
  const reason =
    `Codex quota is burning ahead of schedule (${pacing.remaining_percent}% remaining, ` +
    `pace ${pacing.pace_ratio}x)` +
    (agyExhausted ? ` while AGY (${agyGroup}) is exhausted.` : '.');
  let suggested = 'Limit new work and reserve Codex for audits and stuck loops.';
  if (agyExhausted) {
    suggested =
      'Keep Codex on low-effort workhorse runs or narrow scope until a quota window resets.';
  } else if (agyTight) {
    suggested = 'Keep Codex on conservative effort and trim fan-out while AGY is tight.';
  }
  return {
    alert_id: alertId,
    kind: 'quota_overpace',
    reason,
    suggested_action: suggested,
    choices: ['keep_conserving', 'override_for_task'],
    ack_command: `agy-codex quota --ack ${alertId}`,
  };
}

function creditPrompt(card, constrained) {
  const alertId = `credit:expiring:${card.expires_at}`;
  return {
    alert_id: alertId,
    kind: 'expiring_credit',
    expires_at: card.expires_at,
    reason: `A Codex reset credit expires soon (${card.expires_at}).`,
    suggested_action: constrained
      ? 'Decide whether to manually redeem the credit before expiry or wait for reset.'
      : 'You can use Codex generously now, or decide whether to redeem the credit before expiry.',
    choices: [constrained ? 'manual_redeem' : 'use_generously', 'ignore'],
    ack_command: `agy-codex quota --ack ${alertId}`,
  };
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
  const posture = pacing.posture;
  const targets = balanceTargets(pacing, quota.agy);
  const rawPrompts = [
    ...collectModelPrompts({
      catalog,
      apiKeyMode,
      classification,
      watchScope,
      codexHome: home,
      env,
    }),
    ...collectQuotaPrompts(quota, pacing, targets.balance),
  ];
  const askUser = rawPrompts.filter((item) => !Object.hasOwn(acked, item.alert_id));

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
      recommended: buildRecommendations(posture, classification.roles),
      ask_user: askUser,
    },
  };
}

function formatBalance(agy, balance) {
  if (!agy) return [];
  const { source, group, windows, stale } = agy;
  const left = windows
    .map((w) =>
      w.expired ? `${w.slot} expired` : `${w.slot} ${Number(w.remaining_percent.toFixed(1))}% left`
    )
    .join(' · ');
  const summary = left || (stale ? 'stale' : 'unavailable');
  const delta = balance.delta === null ? '' : ` · weekly Δ ${balance.delta} pp`;
  const bias = balance.mode === 'dual_side' ? ' · ' + balance.bias : '';
  return [
    `AGY quota (${group}, ${source}): ${summary}`,
    `Balance: ${balance.mode}${bias}${delta} · ${balance.reason}`,
  ];
}

export function formatAutopilotLines(data, { compact = false } = {}) {
  const { pacing, models, autopilot } = data;
  if (!autopilot || !pacing) return [];
  const lines = formatBalance(data.agy, autopilot.balance);
  const paceParts = [
    `posture: ${autopilot.posture}`,
    autopilot.agy_share_target === null
      ? 'pause fan-out'
      : `AGY target: ~${autopilot.agy_share_target}%`,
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

function heartbeatUpdate(report, watchScope) {
  if (!watchScope?.seeded || !report?.autopilot) return null;
  const { autopilot, pacing } = report;
  const { posture, balance } = autopilot;
  const eventIds = (autopilot.ask_user ?? []).map((item) => item.alert_id);
  const last = watchScope.last_heartbeat;
  const { route, cleared, announce } = heartbeatRoute(last, posture, balance);
  const signature = route + '|' + eventIds.join(',');
  if (last?.signature === signature) return null;
  const state = { signature, posture, eventIds };
  const notable = ['conserve', 'tight', 'exhausted', 'surplus'].includes(posture);
  const postureChanged = notable && last?.posture !== posture;
  if (!eventIds.length && !postureChanged && !announce && !cleared) {
    return { ...state, line: null };
  }
  const line = heartbeatLine({ autopilot, pacing, events: eventIds, cleared });
  return { ...state, line };
}

export function buildHeartbeatNotice(report, watchScope) {
  const notice = heartbeatUpdate(report, watchScope);
  return notice?.line ? notice : null;
}

function heartbeatLine({ autopilot, pacing, events, cleared }) {
  const { group, bias, mode } = autopilot.balance ?? {};
  const parts = [];
  if (pacing.remaining_percent !== null) {
    const pace = pacing.pace_ratio !== null ? `, pace ${pacing.pace_ratio}x` : '';
    parts.push(`quota ${pacing.remaining_percent}% left${pace} -> ${autopilot.posture}`);
  } else {
    parts.push(`posture -> ${autopilot.posture}`);
  }
  if (cleared) parts.push(cleared);
  else if (mode === 'dual_side') parts.push(`AGY ${group}: ${bias}`);
  if (events.length) {
    parts.push(`ask user: ${events.join(', ')}`);
  }
  return `[agy-codex] ${parts.join(' | ')} (run \`agy-codex quota --json\` for details).`;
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
    agyHome,
    agyGroup,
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
      includeAgy: true,
      agyHome,
      agyGroup,
      codexHome: home,
      sessionsDir,
      mappings,
      env,
      now,
    });
    const notice = heartbeatUpdate(quota, watchScope);
    if (!notice) return false;
    // Claim atomically under lock before writing so concurrent waiters never duplicate output.
    const { claimed } = claimHeartbeatState({ codexHome: home, apiKeyMode, env, now, ...notice });
    if (!claimed || !notice.line) return false;
    write(`${notice.line}\n`);
    return true;
  } catch {
    return false;
  }
}

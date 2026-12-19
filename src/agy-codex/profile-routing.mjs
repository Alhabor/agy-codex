import {
  readCodexModelsCache,
  resolveCodexSemanticRole,
} from '../runtime/targets/codex-models-cache.mjs';
import {
  configCodexContext,
  configCodexHome,
  resolveTargetRouting,
} from '../runtime/targets/config.mjs';
import { PROFILE_DETAILS } from './rule-content.mjs';

const legacyAstra = { model: 'astra', askModel: 'astra', effort: 'high', askEffort: 'low' };

// Evaluate a pending --model-map before installing either the rule or the defaults.
export function astraEfforts(config, pending) {
  const codexHome = configCodexHome(config);
  const slug =
    pending === undefined
      ? config.mappings.codex.astra
      : resolveTargetRouting('codex', { mappings: { codex: { astra: pending } } }, { codexHome })
          .mappings.astra;
  const { models } = readCodexModelsCache(codexHome);
  const levels = models.find((entry) => entry.slug === slug)?.supported_reasoning_levels;
  return requireAstraEfforts(slug, levels);
}

function requireAstraEfforts(slug, levels) {
  const efforts = planAstraEfforts(levels);
  if (!efforts) {
    throw new Error(
      `${slug} only advertises ${levels.join(', ')}. Choose a model with a routine effort via ` +
        '`--model-map astra=<slug>`.'
    );
  }
  return efforts;
}

export function autoEfforts(config, pendingMappings = null) {
  const codexHome = configCodexHome(config);
  const context = configCodexContext(config, { codexHome });
  const { models } = readCodexModelsCache(codexHome);
  const merged = { ...config?.mappings?.codex, ...(pendingMappings ?? {}) };
  const baseMappings = pendingMappings
    ? resolveTargetRouting('codex', { mappings: { codex: merged } }, { codexHome }).mappings
    : config?.mappings?.codex;
  const effectivePinned = new Set(context.pinnedTiers ?? []);
  for (const [tier, slug] of Object.entries(pendingMappings ?? {})) {
    if (slug === 'auto') effectivePinned.delete(tier);
    else if (slug) effectivePinned.add(tier);
  }
  const flagshipSlug =
    resolveCodexSemanticRole(
      'flagship',
      models,
      baseMappings,
      context.apiKeyMode,
      effectivePinned
    ) ?? baseMappings?.astra;
  const workhorseSlug =
    resolveCodexSemanticRole(
      'workhorse',
      models,
      baseMappings,
      context.apiKeyMode,
      effectivePinned
    ) ?? baseMappings?.sol;
  const levelsFor = (slug) =>
    models.find((entry) => entry.slug === slug)?.supported_reasoning_levels;
  const flagship = requireAstraEfforts(flagshipSlug, levelsFor(flagshipSlug));
  const workhorse = planAstraEfforts(levelsFor(workhorseSlug)) ?? planAstraEfforts(null);
  return { flagship, workhorse };
}

export function profileEfforts(profile, config, mappings = null) {
  if (profile === 'astra' || profile === 'thorough') return astraEfforts(config, mappings?.astra);
  if (profile === 'auto') return autoEfforts(config, mappings);
  return undefined;
}

export function planAstraEfforts(advertised) {
  // Opt-in tiers must never become fallbacks for an automatic build or audit.
  const levels = advertised?.filter((level) => level !== 'persistent' && level !== 'ultra');
  if (advertised?.length && !levels.length) return null;
  const desired = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const routine = desired.filter((level) => levels?.includes(level));
  const pool = routine.length ? routine : levels;
  return Object.fromEntries(
    desired.map((level, index) => {
      if (!levels?.length || advertised.includes(level)) return [level, level];
      const lower = desired
        .slice(0, index)
        .reverse()
        .find((candidate) => pool.includes(candidate));
      const fallback = pool.includes('medium') ? 'medium' : pool[0];
      return [level, lower ?? fallback];
    })
  );
}

// Older installs recorded only the profile name. Thorough used to write high.
function previousProfileEffort(saved) {
  if (saved?.profileEffort) return saved.profileEffort;
  if (saved?.profile === 'thorough') return 'high';
  return PROFILE_DETAILS[saved?.profile]?.defaultEffort;
}

// Only fields that still match the last write remain under plugin control.
function ownedAstraFields(saved, current) {
  const managed = saved.managedAstraDefaults ?? legacyAstra;
  return Object.keys(legacyAstra).filter(
    (key) => Object.hasOwn(managed, key) && current[key] === managed[key]
  );
}

export function restoreAstraDefaults(saved, current) {
  const restore = {};
  for (const key of ownedAstraFields(saved, current)) {
    const model = key === 'model' || key === 'askModel';
    restore[key] =
      model && saved.astraSolDefault ? saved.astraSolDefault : saved.preAstraDefaults?.[key];
  }
  return restore;
}

function enterAstra(state, saved, current, efforts, mappedSol) {
  delete state.profileEffort;
  const continuing = saved?.profile === 'astra';
  const keys = continuing ? ownedAstraFields(saved, current) : Object.keys(legacyAstra);
  const desired = { ...legacyAstra, effort: efforts.high, askEffort: efforts.low };
  state.managedAstraDefaults = Object.fromEntries(keys.map((key) => [key, desired[key]]));
  state.preAstraDefaults = continuing
    ? { ...saved.preAstraDefaults }
    : Object.fromEntries(
        keys.filter((key) => Object.hasOwn(current, key)).map((key) => [key, current[key]])
      );
  if (
    continuing
      ? saved.preAstraProfileEffort
      : saved && current.effort === previousProfileEffort(saved)
  ) {
    state.preAstraProfileEffort = true;
  }
  const sol = mappedSol ?? (continuing ? saved.astraSolDefault : undefined);
  if (sol) state.astraSolDefault = sol;
  return state.managedAstraDefaults;
}

export function profileRouting(state, saved, current, efforts, mappedSol) {
  if (state.profile === 'astra') return enterAstra(state, saved, current, efforts, mappedSol);
  delete state.preAstraDefaults;
  delete state.astraSolDefault;
  delete state.managedAstraDefaults;
  delete state.preAstraProfileEffort;
  const effort = PROFILE_DETAILS[state.profile].defaultEffort;
  state.profileEffort = effort;
  if (saved?.profile !== 'astra') {
    const managed = current.effort === undefined || current.effort === previousProfileEffort(saved);
    return managed ? { effort } : {};
  }
  const restore = restoreAstraDefaults(saved, current);
  if (
    Object.hasOwn(restore, 'effort') &&
    (restore.effort === undefined || saved.preAstraProfileEffort)
  ) {
    restore.effort = effort;
  }
  return restore;
}

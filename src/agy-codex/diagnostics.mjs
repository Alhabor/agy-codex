import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyCodexModels,
  CODEX_TIERS,
  compareGenerations,
  isActiveCodexModel,
  latestCodexModel,
  parseGptGeneration,
  readCodexModelsCache,
  resolveCodexHome,
  resolveCodexUpgrade,
  usesCodexApiKey,
} from '../runtime/targets/codex-models-cache.mjs';
import {
  configCodexContext,
  getTargetEffortValues,
  resolveCodexDisableNotify,
  resolveEffectivePermissions,
  globalConfigFilePath,
  resolveTargetRouting,
} from '../runtime/targets/config.mjs';
import { readTomlString, scanTomlKeys } from './codex-toml.mjs';
import { planAstraEfforts } from './profile-routing.mjs';
import { DEFAULT_PROFILE, PROFILE_DETAILS, validateProfileName } from './rule-profiles.mjs';

const SUBAGENT_FIELD = '[agents].default_subagent_model';

function readOptionalText(file) {
  try {
    return { text: fs.readFileSync(file, 'utf8'), error: null };
  } catch (error) {
    return { text: null, error: error.code === 'ENOENT' ? null : error.message };
  }
}

function missingModelWarning(shortcut, slug, profile) {
  const fallback = shortcut === 'astra' ? ' or run `agy-codex profile eco`' : '';
  return (
    `${profile} routes to ${shortcut} (${slug}), which is missing from models_cache.json.` +
    ` Run \`agy-codex install --model-map ${shortcut}=<slug>\`${fallback}.`
  );
}

// Report invalid settings too, so doctor can explain them even when dispatch would fail.
export function codexDispatchSettings(config) {
  const { model, askModel, effort, askEffort } = config.defaults.codex;
  const explicit = (value) => (value === 'inherit' ? null : value);
  const normalized = (value, fallback) =>
    explicit(
      String(value ?? '')
        .trim()
        .toLowerCase() || fallback
    );
  return {
    permissions: resolveEffectivePermissions(config, 'codex'),
    disableNotify: resolveCodexDisableNotify(config),
    model: explicit(model),
    effort: normalized(effort, 'high'),
    askModel: explicit(askModel || model),
    askEffort: normalized(askEffort, 'low'),
  };
}

function effortWarnings(routing, catalog, profile) {
  const settings = codexDispatchSettings({ defaults: { codex: routing.defaults } });
  const levelsFor = (slug) =>
    catalog.models.find((model) => model.slug === slug)?.supported_reasoning_levels;
  const warnings = [];
  for (const [modelKey, key] of [
    ['model', 'effort'],
    ['askModel', 'askEffort'],
  ]) {
    const slug = settings[modelKey];
    const effort = settings[key];
    const levels = levelsFor(slug) ?? getTargetEffortValues('codex', undefined, catalog);
    if (!effort || levels.includes(effort)) continue;
    warnings.push(
      `defaults.codex.${key} "${effort}" is unsupported for ${slug}. ` +
        `Set defaults.codex.${key} to one of ${levels.join(', ')} in your Cospan config.`
    );
  }
  if (profile === 'astra' || profile === 'thorough') {
    const slug = routing.mappings.astra;
    const levels = levelsFor(slug);
    const plan = planAstraEfforts(levels);
    if (!plan) {
      warnings.push(
        `${slug} only advertises ${levels.join(', ')}. Remap Astra with --model-map astra=<slug>.`
      );
      return warnings;
    }
    const routes = PROFILE_DETAILS[profile].routing;
    const changes = Object.entries(plan).filter(
      ([level, replacement]) =>
        level !== replacement && routes.some((row) => row.model === 'astra' && row.effort === level)
    );
    if (changes.length) {
      const substitutions = changes.map(([from, to]) => `${from} → ${to}`).join(', ');
      warnings.push(
        `Astra (${slug}) lacks some profile effort tiers. Use ${substitutions}. ` +
          `Run \`agy-codex profile ${profile}\` to refresh an outdated rule.`
      );
    }
  }
  return warnings;
}

function requiredProfileTiers(profile) {
  const required = new Set();
  const roleTier = { flagship: 'astra', workhorse: 'sol', light: 'luna' };
  for (const { model, alternative } of PROFILE_DETAILS[profile].routing) {
    required.add(roleTier[model] ?? model);
    if (
      typeof alternative === 'string' &&
      (alternative.includes('`astra`') || alternative.includes('`flagship`'))
    ) {
      required.add('astra');
    }
  }
  return required;
}

export function inspectCodexModelsCache({
  config,
  codexHome,
  env,
  profile = DEFAULT_PROFILE,
} = {}) {
  profile = validateProfileName(profile);
  const context = configCodexContext(config, { codexHome, env });
  const catalog = readCodexModelsCache(context.codexHome);
  const { path: file, exists, readable, models, error } = catalog;
  const warnings = error ? [error] : [];
  const routing = resolveTargetRouting('codex', config, { codexHome: context.codexHome, env });

  const required = requiredProfileTiers(profile);
  const classification = classifyCodexModels(
    models,
    context.apiKeyMode,
    routing.mappings,
    context.pinnedTiers
  );
  const slugs = new Set(models.map(({ slug }) => slug));
  const eligibleSlugs = new Set(
    models
      .filter((entry) => !context.apiKeyMode || entry.supported_in_api !== false)
      .map(({ slug }) => slug)
  );
  const roleForTier = { astra: 'flagship', sol: 'workhorse', luna: 'light' };
  const mappings = {};
  for (const shortcut of CODEX_TIERS) {
    const slug = routing.mappings[shortcut];
    const available = readable ? eligibleSlugs.has(slug) : null;
    mappings[shortcut] = { slug, available, required: required.has(shortcut) };
    const roleSlug = profile === 'auto' ? classification.roles[roleForTier[shortcut]]?.slug : null;
    const roleAvailable = roleSlug ? eligibleSlugs.has(roleSlug) : false;
    if (available === false && required.has(shortcut) && !roleAvailable) {
      warnings.push(
        slugs.has(slug)
          ? `${profile} routes to ${shortcut} (${slug}), which is ineligible for API-key auth.`
          : missingModelWarning(shortcut, slug, profile)
      );
    }
  }
  warnings.push(...effortWarnings(routing, catalog, profile));
  return {
    path: file,
    exists,
    readable,
    apiKeyMode: context.apiKeyMode,
    models,
    mappings,
    roles: classification.roles,
    warnings,
  };
}

function driftRecommendation(drift) {
  const { same_tier_target: target, same_tier_available: available, available_models } = drift;
  if (available) return `Set ${SUBAGENT_FIELD} to "${target}".`;
  const notice =
    available === false
      ? `${target} is not yet available in models_cache.json.`
      : `Could not verify whether ${target} is available because models_cache.json is unavailable.`;
  const alternatives = available_models.length
    ? ` Try a same-generation cached model (${available_models.join(', ')}) ` +
      'at low or medium effort where supported.'
    : '';
  const keep = `You can keep ${drift.default_subagent_model} until ${target} is available.`;
  return `${notice}${alternatives} ${keep}`;
}

function inspectSubagentModelDrift(settings, cache, apiKeyMode) {
  const { model, default_subagent_model } = settings;
  if (!settings.agentsEnabled) return null;
  const main = parseGptGeneration(model);
  const subagent = parseGptGeneration(default_subagent_model);
  if (!main || !subagent || compareGenerations(main, subagent) <= 0) return null;

  const availableModels = new Set();
  const sameTier = [];
  for (const entry of cache.models) {
    const { slug } = entry;
    const cached = parseGptGeneration(slug);
    if (!cached || compareGenerations(main, cached) !== 0) continue;
    if (!isActiveCodexModel(entry, apiKeyMode)) continue;
    availableModels.add(slug);
    if (cached.tier === subagent.tier) sameTier.push(slug);
  }
  const target = `gpt-${main.version}-${subagent.tier}`;
  return {
    code: 'subagent-model-version-drift',
    model,
    default_subagent_model,
    same_tier_target: sameTier.includes(target) ? target : (sameTier.sort()[0] ?? target),
    same_tier_available: cache.readable ? sameTier.length > 0 : null,
    available_models: [...availableModels].sort(),
  };
}

function inspectModelAdvisory(field, slug, models, apiKeyMode) {
  if (!slug) return null;
  const upgrade = models.find((entry) => entry.slug === slug)?.upgrade;
  if (upgrade?.model) {
    const date = upgrade.retirement_at ? ` on ${upgrade.retirement_at}` : '';
    const target = resolveCodexUpgrade(models, slug, apiKeyMode);
    const advice = target
      ? `Set ${field} to "${target}".`
      : `The upgrade via "${upgrade.model}" has no active destination in this cache.`;
    return {
      code: 'codex-model-retirement',
      field,
      model: slug,
      target,
      ...(upgrade.retirement_at && { retirement_at: upgrade.retirement_at }),
      message: `${field} (${slug}) is retiring${date} according to models_cache.json. ${advice}`,
    };
  }
  const configured = parseGptGeneration(slug);
  if (!configured) return null;
  const target = latestCodexModel(models, configured.tier, apiKeyMode);
  const latest = parseGptGeneration(target);
  if (!latest || compareGenerations(latest, configured) <= 0) return null;
  return {
    code: 'codex-model-newer-version',
    field,
    model: slug,
    target,
    message:
      `models_cache.json lists a newer active ${configured.tier} model (${target}). ` +
      `Set ${field} to "${target}" to upgrade from ${slug}.`,
  };
}

function addModelWarnings(report, modelsCache, codexHome, env) {
  if (report.model_provider && report.model_provider.toLowerCase() !== 'openai') return;
  if (!report.model && !(report.agentsEnabled && report.default_subagent_model)) return;
  const cache = modelsCache ?? readCodexModelsCache(codexHome);
  const apiKeyMode = cache.apiKeyMode ?? usesCodexApiKey({ codexHome, env });
  const main = inspectModelAdvisory('model', report.model, cache.models, apiKeyMode);
  const subagent = report.agentsEnabled
    ? inspectModelAdvisory(SUBAGENT_FIELD, report.default_subagent_model, cache.models, apiKeyMode)
    : null;
  const drift = inspectSubagentModelDrift(report, cache, apiKeyMode);
  if (drift) {
    const context =
      `Codex subagent model version drift. The main model (${report.model}) is newer than ` +
      `${SUBAGENT_FIELD} (${report.default_subagent_model}).`;
    if (subagent) subagent.message = `${context} ${subagent.message}`;
    drift.message = subagent?.message ?? `${context} ${driftRecommendation(drift)}`;
    const informational = !subagent && drift.same_tier_available === false;
    drift.severity = informational ? 'info' : 'warning';
    drift.actionable = !informational;
    report.subagentModelDrift = drift;
  }

  const advisories = [main, subagent].filter(Boolean);
  if (advisories.length) {
    report.modelAdvisories = advisories;
    report.warnings.push(...advisories.map(({ message }) => message));
  }
  if (drift && !subagent) {
    if (drift.severity === 'info') report.notes.push(drift.message);
    else report.warnings.push(drift.message);
  }
}

function readSubagentSettings(top, agents) {
  const read = (key) => readTomlString(agents.get(key)) ?? readTomlString(top.get(key));
  return {
    default_subagent_model: read('default_subagent_model'),
    default_subagent_reasoning_effort: read('default_subagent_reasoning_effort'),
    agentsEnabled: agents.get('enabled') !== 'false',
  };
}

export function inspectCodexConfigToml({
  modelsCache,
  env = process.env,
  codexHome = modelsCache?.path ? path.dirname(modelsCache.path) : resolveCodexHome(null, env),
} = {}) {
  const file = path.join(codexHome, 'config.toml');
  const { text, error } = readOptionalText(file);
  const warnings = [];
  if (error) warnings.push(`Could not read ${file}: ${error}`);
  const { top, agents } = scanTomlKeys(text ?? '');
  const modelProvider = readTomlString(top.get('model_provider') ?? '');
  if (modelProvider && modelProvider.toLowerCase() !== 'openai') {
    warnings.push(
      `Custom model_provider "${modelProvider}" detected in ${file}. Verify Codex shortcut ` +
        'mappings with `agy-codex install --model-map sol=<slug>,astra=<slug>` or ' +
        `${globalConfigFilePath()}.`
    );
  }
  const deprecatedDisableResponseStorage = top.has('disable_response_storage');
  if (deprecatedDisableResponseStorage) {
    warnings.push(
      `Deprecated top-level disable_response_storage in ${file}. Review and remove it.`
    );
  }
  const report = {
    path: file,
    exists: text !== null || error !== null,
    model: readTomlString(top.get('model') ?? ''),
    model_provider: modelProvider,
    openaiApiKeySet: Boolean(process.env.OPENAI_API_KEY),
    model_reasoning_effort: readTomlString(top.get('model_reasoning_effort') ?? ''),
    ...readSubagentSettings(top, agents),
    notifyConfigured: top.has('notify'),
    deprecatedDisableResponseStorage,
    notes: [],
    warnings,
  };
  addModelWarnings(report, modelsCache, codexHome, env);
  return report;
}

function hasCodexMcpServer(file) {
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    return [config?.mcpServers, config?.mcp_servers].some((servers) =>
      Object.keys(servers ?? {}).some((name) => /codex/i.test(name))
    );
  } catch {
    return false;
  }
}

export function scanAgyConflicts({ homeDir = os.homedir() } = {}) {
  const geminiConfig = path.join(homeDir, '.gemini', 'config');
  const warnings = [];
  for (const skills of [
    path.join(geminiConfig, 'skills'),
    path.join(homeDir, '.agents', 'skills'),
  ]) {
    const file = path.join(skills, 'orchestration');
    if (fs.existsSync(file) && fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) {
      warnings.push({
        code: 'orchestration-skill',
        path: file,
        message: 'An orchestration skill may compete with cospan-codex routing.',
      });
    }
  }
  const hooks = path.join(geminiConfig, 'hooks.json');
  if (readOptionalText(hooks).text?.includes('orca-status')) {
    warnings.push({
      code: 'orca-status-hook',
      path: hooks,
      message: 'An orca-status hook may duplicate Cospan job notifications.',
    });
  }
  const mcp = path.join(geminiConfig, 'mcp_config.json');
  if (hasCodexMcpServer(mcp)) {
    warnings.push({
      code: 'codex-mcp-server',
      path: mcp,
      message: 'A Codex MCP server may compete with cospan-codex routing.',
    });
  }
  return warnings;
}

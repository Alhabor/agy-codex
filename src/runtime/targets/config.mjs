import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  CODEX_SEMANTIC_ROLES,
  CODEX_TIERS,
  checkCodexModelEffort,
  readCodexModelsCache,
  resolveCodexHome,
  resolveCodexMappings,
  resolveCodexSemanticRole,
  usesCodexApiKey,
} from './codex-models-cache.mjs';

// Capture the effective catalog and auth mode without retaining keys or serializing metadata.
const codexContexts = new WeakMap();
export function configCodexHome(config) {
  return codexContexts.get(config)?.codexHome;
}
export function configCodexPinned(config) {
  return codexContexts.get(config)?.pinnedTiers ?? null;
}
export function configCodexContext(config, { codexHome, env } = {}) {
  const saved = codexContexts.get(config);
  const home = resolveCodexHome(codexHome ?? saved?.codexHome, env);
  if (!env && home === saved?.codexHome) return saved;
  return {
    codexHome: home,
    apiKeyMode: usesCodexApiKey({ codexHome: home, env }),
    pinnedTiers: saved?.pinnedTiers ?? null,
  };
}

export const TARGET_MODEL_SHORTCUTS = {
  agy: ['neon', 'carbon', 'hydrogen', 'opus', 'sonnet'],
  codex: CODEX_TIERS,
  claude: ['sonnet', 'opus', 'haiku', 'fable'],
  dsh: ['flash', 'pro', 'v4.1-flash', 'v4-pro'],
  grok: ['build', 'fast'],
};

export const TARGET_EFFORTS = {
  agy: { values: ['low', 'medium', 'high', 'xhigh'], qualifier: '`xhigh` on `neon`, `hydrogen`' },
  codex: {
    values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
    qualifier: 'use `persistent` only with a model that supports it, such as `astra`',
  },
  claude: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
  dsh: { values: ['off', 'low', 'high', 'max'] },
  grok: { values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
};

export function getTargetEffortValues(targetId, codexHome, catalog) {
  const baseline = TARGET_EFFORTS[targetId]?.values ?? [];
  if (targetId !== 'codex') return [...baseline];
  const { efforts } = catalog ?? readCodexModelsCache(codexHome);
  return [...new Set([...baseline, ...efforts])];
}

export const KNOWN_LEGACY_DEFAULTS = {
  'mappings.codex.astra': ['gpt-6-astra', 'gpt-6.1-astra', 'gpt-6.2-astra'],
  'mappings.codex.sol': ['gpt-6.1-sol'],
  'defaults.codex.model': ['gpt-6.1-sol'],
  'defaults.codex.askModel': ['gpt-6.1-sol'],
};

export function isLegacyDefault(key, entry) {
  return (
    (entry?.scope === 'global' || entry?.scope === 'legacy_global') &&
    !entry.pinned &&
    KNOWN_LEGACY_DEFAULTS[key]?.includes(entry.value)
  );
}

export const BUILTIN_CONFIG = {
  permissions: 'unrestricted',
  updateCheck: true,
  defaults: {
    agy: {
      model: 'gemini-4-hydrogen-medium',
      askModel: 'gemini-4-hydrogen-medium',
      effort: 'medium',
    },
    codex: {
      model: 'gpt-6.2-sol',
      effort: 'high',
      askModel: 'gpt-6.2-sol',
      askEffort: 'low',
      disableNotify: false,
    },
    claude: {
      model: 'sonnet',
      effort: 'high',
      askModel: 'sonnet',
      askEffort: 'low',
    },
    dsh: {
      model: 'inherit',
      effort: 'inherit',
      askModel: 'inherit',
      askEffort: 'inherit',
      provider: 'deepseek-official',
    },
    grok: {
      model: 'inherit',
      effort: 'high',
      askModel: 'inherit',
      askEffort: 'low',
    },
  },
  mappings: {
    agy: {
      'gemini-4-neon': 'gemini-4-neon-medium',
      neon: 'gemini-4-neon-medium',
      'gemini-4-carbon': 'gemini-4-carbon-medium',
      carbon: 'gemini-4-carbon-medium',
      'gemini-4-hydrogen': 'gemini-4-hydrogen-medium',
      hydrogen: 'gemini-4-hydrogen-medium',
      'claude-opus-5-5': 'claude-opus-5-5-medium',
      opus: 'claude-opus-5-5-medium',
      'claude-sonnet-5-5': 'claude-sonnet-5-5-medium',
      sonnet: 'claude-sonnet-5-5-medium',
    },
    codex: {
      sol: 'gpt-6.2-sol',
      terra: 'gpt-6.1-terra',
      astra: 'gpt-6.3-astra',
      luna: 'gpt-6-luna',
      spark: 'gpt-5.3-codex-spark',
    },
    claude: {
      sonnet: 'sonnet',
      'sonnet5.5': 'sonnet',
      'sonnet-5.5': 'sonnet',
      opus: 'opus',
      'opus5.5': 'opus',
      'opus-5.5': 'opus',
      haiku: 'haiku',
      fable: 'fable',
    },
    dsh: {
      flash: 'deepseek-flash',
      'v4.1-flash': 'deepseek-flash',
      'deepseek-v4.1-flash': 'deepseek-flash',
      pro: 'deepseek-v4-pro',
      'v4-pro': 'deepseek-v4-pro',
    },
    grok: {
      build: 'grok-4.7',
      fast: 'grok-4.7-build-fast',
    },
  },
};

export function cospanHomeDir() {
  return (
    process.env.COSPAN_HOME || process.env.COSPAN_CONFIG_DIR || path.join(os.homedir(), '.cospan')
  );
}

export const configDir = cospanHomeDir;

export const targetsFilePath = () => path.join(cospanHomeDir(), 'targets.json');
export const globalConfigFilePath = () => path.join(cospanHomeDir(), 'config.json');
export const realpathNative = (targetPath) =>
  (fs.realpathSync.native || fs.realpathSync)(targetPath);

export function workspaceTrajectoryDir(workspaceRoot) {
  let canonical = workspaceRoot || process.cwd();
  try {
    canonical = realpathNative(canonical);
  } catch {}
  const baseSlug =
    (path.basename(canonical) || 'workspace')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'workspace';
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  return path.join(cospanHomeDir(), 'trajectories', `${baseSlug}-${hash}`);
}

export const trajectoryConfigFilePath = (workspaceRoot) =>
  path.join(workspaceTrajectoryDir(workspaceRoot), 'config.json');

export function workspaceConfigCandidates(workspaceRoot) {
  if (!workspaceRoot) return [];
  return [
    path.join(workspaceRoot, '.cospan', 'config.json'),
    path.join(workspaceRoot, 'cospan.config.json'),
  ];
}

function isPermissionMode(value) {
  return value === 'restricted' || value === 'unrestricted';
}

function validatePermissions(value, key, filePath) {
  if (value === undefined || isPermissionMode(value)) return;
  const location = filePath ? ` in ${filePath}` : '';
  throw new Error(`Invalid ${key}${location}: expected "restricted" or "unrestricted"`);
}

function isConfigObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePermissionConfig(config, filePath) {
  validatePermissions(config?.permissions, 'permissions', filePath);
  const defaults = config?.defaults;
  if (defaults === undefined) return;
  const location = filePath ? ` in ${filePath}` : '';
  if (!isConfigObject(defaults)) throw new Error(`defaults${location} must be an object`);
  for (const [target, settings] of Object.entries(defaults)) {
    if (!isConfigObject(settings)) {
      throw new Error(`defaults.${target}${location} must be an object`);
    }
    validatePermissions(settings.permissions, `defaults.${target}.permissions`, filePath);
  }
}

function parseConfigJson(content, label) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(`invalid JSON in ${label}`, { cause: error });
  }
  if (!isConfigObject(parsed)) throw new Error(`${label} must contain a JSON object`);
  return parsed;
}

function readJsonIfExists(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`cannot read config file ${filePath}: ${error.message}`, { cause: error });
  }
  return parseConfigJson(content, `config file ${filePath}`);
}

function mergeGroupWithProvenance({
  targetGroup,
  incomingGroup,
  prefix,
  filePath,
  scope,
  overrides,
  keys,
}) {
  if (!incomingGroup || typeof incomingGroup !== 'object') return;
  for (const [targetId, vals] of Object.entries(incomingGroup)) {
    if (!isConfigObject(vals)) continue;
    targetGroup[targetId] = { ...(targetGroup[targetId] || {}), ...vals };
    for (const [k, v] of Object.entries(vals)) {
      const dotted = `${prefix}.${targetId}.${k}`;
      overrides[dotted] = { value: v, source: filePath, scope };
      keys.push(dotted);
    }
  }
}

function mergeConfigLayer(base, layer, { filePath, scope, overrides }) {
  validatePermissionConfig(layer, filePath);
  const out = structuredClone(base);
  const keys = [];
  if (layer.permissions !== undefined) {
    out.permissions = layer.permissions;
    overrides.permissions = { value: layer.permissions, source: filePath, scope };
    keys.push('permissions');
  }
  if (typeof layer.updateCheck === 'boolean') {
    out.updateCheck = layer.updateCheck;
    overrides.updateCheck = { value: layer.updateCheck, source: filePath, scope };
    keys.push('updateCheck');
  }
  mergeGroupWithProvenance({
    targetGroup: out.defaults,
    incomingGroup: layer.defaults,
    prefix: 'defaults',
    filePath,
    scope,
    overrides,
    keys,
  });
  mergeGroupWithProvenance({
    targetGroup: out.mappings,
    incomingGroup: layer.mappings,
    prefix: 'mappings',
    filePath,
    scope,
    overrides,
    keys,
  });
  // A marker belongs only to its own layer and exact saved value. A later override
  // gets fresh provenance, even if its slug matches a prior global default.
  if (isConfigObject(layer.codexModelPins)) {
    for (const key of keys) {
      const tier = key.startsWith('defaults.codex.') ? 'sol' : key.split('.')[2];
      const entry = overrides[key];
      if (isLegacyDefault(key, entry) && layer.codexModelPins[tier] === entry.value) {
        entry.pinned = true;
      }
    }
  }
  return { merged: out, keys };
}

function nonWorkspaceConfigCandidates(workspaceRoot) {
  const useLegacy = !process.env.COSPAN_HOME && !process.env.COSPAN_CONFIG_DIR;
  const legacyXdgPath = useLegacy
    ? path.join(os.homedir(), '.config', 'cospan', 'config.json')
    : null;
  const trajPath = workspaceRoot ? trajectoryConfigFilePath(workspaceRoot) : null;
  return [
    legacyXdgPath ? { scope: 'legacy_global', path: legacyXdgPath } : null,
    { scope: 'global', path: globalConfigFilePath() },
    trajPath ? { scope: 'trajectory', path: trajPath } : null,
  ].filter(Boolean);
}

// Layered configs include built-ins, so use provenance to distinguish explicit pins.
// Drivers can also receive sparse configs directly, in which case every supplied key is a pin.
export function resolveTargetRouting(targetId, config, { overrides, codexHome, env } = {}) {
  const defaults = { ...BUILTIN_CONFIG.defaults[targetId], ...config?.defaults?.[targetId] };
  const mappings = { ...BUILTIN_CONFIG.mappings[targetId], ...config?.mappings?.[targetId] };
  // A loaded config already contains resolved slugs. A slug may itself be a mapping key.
  if (targetId !== 'codex' || (!overrides && codexContexts.has(config))) {
    return { defaults, mappings };
  }

  let state;
  const loadBaseline = () => {
    if (!state) {
      const ctx = configCodexContext(config, { codexHome, env });
      const catalog = readCodexModelsCache(ctx.codexHome);
      const base = resolveCodexMappings(
        catalog.models,
        BUILTIN_CONFIG.mappings.codex,
        ctx.apiKeyMode
      );
      state = { ctx, catalog, base };
    }
    return state;
  };
  function resolve(group, field, tier) {
    const key = `${group}.codex.${field}`;
    const pin = overrides?.[key];
    const value = overrides ? pin?.value : config?.[group]?.codex?.[field];
    if (value !== undefined && value !== 'auto' && !isLegacyDefault(key, pin)) {
      if (group === 'defaults' && value !== 'inherit') {
        if (Object.hasOwn(mappings, value)) return mappings[value];
        if (CODEX_SEMANTIC_ROLES.includes(value)) {
          const { catalog, ctx } = loadBaseline();
          return resolveCodexSemanticRole(
            value,
            catalog.models,
            mappings,
            ctx.apiKeyMode,
            ctx.pinnedTiers
          );
        }
      }
      return value;
    }
    if (value === undefined && group === 'defaults') return mappings.sol;
    const resolved = loadBaseline().base[tier];
    if (pin) pin.effective_value = resolved;
    return resolved;
  }
  for (const tier of CODEX_TIERS) mappings[tier] = resolve('mappings', tier, tier);
  for (const field of ['model', 'askModel']) defaults[field] = resolve('defaults', field, 'sol');
  return { defaults, mappings };
}

/**
 * Load effective configuration across:
 * built-in -> legacy global -> global -> trajectory -> workspace -> explicit `--config`.
 */
export function loadEffectiveConfig({
  workspaceRoot = process.cwd(),
  explicitConfigPath = null,
  includeExplicitEnv = true,
  codexHome,
  env = process.env,
} = {}) {
  let merged = structuredClone(BUILTIN_CONFIG);
  const loadedFiles = [];
  const sources = [];
  const overrides = {};

  const applyLayer = (scope, filePath, data) => {
    const res = mergeConfigLayer(merged, data, { filePath, scope, overrides });
    merged = res.merged;
    loadedFiles.push(filePath);
    sources.push({ scope, path: filePath, keys: res.keys });
  };

  for (const candidate of nonWorkspaceConfigCandidates(workspaceRoot)) {
    const data = readJsonIfExists(candidate.path);
    if (data) applyLayer(candidate.scope, candidate.path, data);
  }

  for (const wsCandidate of workspaceConfigCandidates(workspaceRoot)) {
    const data = readJsonIfExists(wsCandidate);
    if (data) {
      applyLayer('workspace', wsCandidate, data);
      break;
    }
  }

  const explicit = explicitConfigPath || (includeExplicitEnv && process.env.COSPAN_CONFIG);
  if (explicit) {
    const resolved = path.resolve(explicit);
    const data = readJsonIfExists(resolved);
    if (!data) throw new Error(`cannot read or parse config file: ${resolved}`);
    applyLayer('explicit', resolved, data);
  }

  const pinnedTiers = new Set(
    CODEX_TIERS.filter((tier) => {
      const key = `mappings.codex.${tier}`;
      const pin = overrides[key];
      return pin?.value && pin.value !== 'auto' && !isLegacyDefault(key, pin);
    })
  );
  codexContexts.set(merged, { ...configCodexContext(merged, { codexHome, env }), pinnedTiers });
  const routing = resolveTargetRouting('codex', merged, { overrides });
  merged.mappings.codex = routing.mappings;
  merged.defaults.codex = routing.defaults;
  return { config: merged, loadedFiles, sources, overrides };
}

export function resolveEffectivePermissions(
  config,
  targetId,
  { restricted = false, unrestricted = false } = {}
) {
  validatePermissionConfig(config);
  const targetPerm = targetId ? config?.defaults?.[targetId]?.permissions : undefined;
  if (restricted) return 'restricted';
  if (unrestricted) return 'unrestricted';
  return targetPerm ?? config?.permissions ?? BUILTIN_CONFIG.permissions;
}

export const resolveCodexDisableNotify = (config) =>
  Boolean(config?.defaults?.codex?.disableNotify);

export function ensureDefaultGlobalConfig() {
  const file = globalConfigFilePath();
  if (fs.existsSync(file)) return { path: file, created: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, '{}\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { path: file, created: false };
  }
  return { path: file, created: true };
}

export function validateGlobalCodexConfig({ includeMappings = false } = {}) {
  const file = globalConfigFilePath();
  const { config } = readGlobalConfigForUpdate(file);
  const { mappings = {} } = config;
  if (includeMappings) {
    if (!isConfigObject(mappings)) {
      throw new Error(`mappings in global config ${file} must be an object`);
    }
    if (!isConfigObject(mappings.codex ?? {})) {
      throw new Error(`mappings.codex in global config ${file} must be an object`);
    }
  }
  return config.defaults?.codex ?? {};
}

export function updateGlobalCodexSettings({ permissions, disableNotify, effort }, routing = {}) {
  if (!isPermissionMode(permissions) || typeof disableNotify !== 'boolean') {
    throw new Error('Expected restricted or unrestricted permissions and a boolean disableNotify');
  }
  const settings = { ...routing, permissions, disableNotify };
  if (typeof effort === 'string' && effort.trim()) settings.effort = effort.trim();
  return writeGlobalCodexSettings(settings);
}

export function updateGlobalCodexRouting(routing) {
  return writeGlobalCodexSettings(routing);
}

// A --model-map value identical to an old global default needs explicit provenance on reload.
function updateModelPins(config, entries) {
  const pins = { ...config.codexModelPins };
  let changed = false;
  for (const [tier, slug] of entries) {
    const legacy = KNOWN_LEGACY_DEFAULTS[`mappings.codex.${tier}`]?.includes(slug);
    if (legacy ? pins[tier] === slug : !Object.hasOwn(pins, tier)) continue;
    if (legacy) pins[tier] = slug;
    else delete pins[tier];
    changed = true;
  }
  if (!changed) return false;
  if (Object.keys(pins).length) config.codexModelPins = pins;
  else delete config.codexModelPins;
  return true;
}

function updateSolDefaults(config, sol) {
  if (!sol) return false;
  const { defaults = {} } = config;
  const { codex = {} } = defaults;
  if (codex.model === sol && codex.askModel === sol) return false;
  config.defaults = { ...defaults, codex: { ...codex, model: sol, askModel: sol } };
  return true;
}

export function updateGlobalCodexMappings(codexMappings, { setSolDefaults = true } = {}) {
  if (
    !isConfigObject(codexMappings) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(codexMappings))
  ) {
    throw new Error('Expected a plain object of Codex mappings');
  }
  const entries = Reflect.ownKeys(codexMappings).map((key) => [key, codexMappings[key]]);
  const invalid = ([key, value]) =>
    typeof key !== 'string' || !key.trim() || typeof value !== 'string' || !value.trim();
  if (entries.some(invalid)) {
    throw new Error('Expected non-empty string keys and values for Codex mappings');
  }
  if (entries.length === 0) return { updated: false };

  const file = globalConfigFilePath();
  const { config, target, mode } = readGlobalConfigForUpdate(file);
  const { mappings = {} } = config;
  if (!isConfigObject(mappings)) {
    throw new Error(`mappings in global config ${file} must be an object`);
  }
  const { codex = {} } = mappings;
  if (!isConfigObject(codex)) {
    throw new Error(`mappings.codex in global config ${file} must be an object`);
  }
  const overrides = Object.fromEntries(entries);
  const mappingsChanged = entries.some(([key, value]) => codex[key] !== value);
  const defaultsChanged = setSolDefaults && updateSolDefaults(config, overrides.sol);
  const pinsChanged = updateModelPins(config, entries);
  if (!mappingsChanged && !defaultsChanged && !pinsChanged) return { updated: false };
  if (mappingsChanged) config.mappings = { ...mappings, codex: { ...codex, ...overrides } };
  return writeGlobalConfig(config, target, mode);
}

export function applyRestrictedGlobalDefaults() {
  return writeGlobalCodexSettings({ disableNotify: true }, 'restricted');
}

const renameWait = new Int32Array(new SharedArrayBuffer(4));

function replaceGlobalConfig(tmp, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (error) {
      if (attempt >= 50 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(renameWait, 0, 0, 10);
    }
  }
}

function writeGlobalConfig(config, target, mode) {
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode, flag: 'wx' });
    replaceGlobalConfig(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { updated: true };
}

function readGlobalConfigForUpdate(file) {
  const target = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()
    ? realpathNative(file)
    : file;
  let content = '{}';
  let mode = 0o666;
  try {
    content = fs.readFileSync(target, 'utf8');
    mode = fs.statSync(target).mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const config = parseConfigJson(content, `global config ${file}`);
  validatePermissionConfig(config, `global config ${file}`);
  return { config, target, mode };
}

function writeGlobalCodexSettings(settings, globalPermissions) {
  const file = globalConfigFilePath();
  const { config, target, mode } = readGlobalConfigForUpdate(file);
  const { defaults = {} } = config;
  const { codex = {} } = defaults;
  const changeGlobal = globalPermissions !== undefined && config.permissions !== globalPermissions;
  const changeDefaults = Object.entries(settings).some(([key, value]) => codex[key] !== value);
  if (!changeGlobal && !changeDefaults) return { updated: false };

  if (changeGlobal) config.permissions = globalPermissions;
  config.defaults = { ...defaults, codex: { ...codex, ...settings } };
  return writeGlobalConfig(config, target, mode);
}

export function writeConfigTemplate(targetFile) {
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, '{}\n');
  return targetFile;
}

function resolvePriorEffortInput(driver, prior) {
  const priorEffortInherit = prior.effort_inherit ?? (driver.id !== 'agy' && prior.effort == null);
  if (priorEffortInherit) return 'inherit';
  return prior.effort || undefined;
}

export function resolveJobModelAndEffort({
  driver,
  model,
  effort,
  config,
  prior = null,
  codexHome,
}) {
  const options = { kind: 'send', config, codexHome };
  if (!prior) return driver.resolveConfig({ ...options, model, effort });
  const hasModel = model !== undefined;
  const hasEffort = effort !== undefined;
  if (hasModel && hasEffort) return driver.resolveConfig({ ...options, model, effort });
  if (!hasModel && !hasEffort) {
    return { model: prior.model ?? null, effort: prior.effort ?? null };
  }
  if (hasModel) {
    return driver.resolveConfig({
      ...options,
      model,
      effort: resolvePriorEffortInput(driver, prior),
    });
  }
  const priorModelInherit = prior.model_inherit ?? prior.model == null;
  if (priorModelInherit) {
    const modelInput = driver.id === 'agy' ? undefined : 'inherit';
    return driver.resolveConfig({ ...options, model: modelInput, effort });
  }
  if (driver.id === 'agy') {
    return driver.resolveConfig({ ...options, model: prior.model, effort });
  }
  const effortOnly = driver.resolveConfig({ ...options, model: 'inherit', effort });
  if (driver.id === 'codex') {
    // The prior model is a resolved slug. A later shortcut must not redirect a resume.
    const catalog = readCodexModelsCache(codexHome ?? configCodexHome(config));
    checkCodexModelEffort(catalog, prior.model, effortOnly.effort, true);
  }
  return { model: prior.model, effort: effortOnly.effort };
}

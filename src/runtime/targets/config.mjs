import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const TARGET_MODEL_SHORTCUTS = {
  agy: ['neon', 'carbon', 'hydrogen', 'opus', 'sonnet'],
  codex: ['sol', 'terra', 'astra', 'luna'],
  claude: ['sonnet', 'opus', 'haiku', 'fable'],
  dsh: ['flash', 'pro', 'v4.1-flash', 'v4-pro'],
  grok: ['build', 'fast'],
};

export const TARGET_EFFORTS = {
  agy: {
    values: ['low', 'medium', 'high', 'xhigh'],
    qualifier: '`xhigh` on `neon`, `hydrogen`',
  },
  codex: {
    values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  claude: {
    values: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  dsh: {
    values: ['off', 'low', 'high', 'max'],
  },
  grok: {
    values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
};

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
      astra: 'gpt-6.2-astra',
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

export function targetsFilePath() {
  return path.join(cospanHomeDir(), 'targets.json');
}

export function globalConfigFilePath() {
  return path.join(cospanHomeDir(), 'config.json');
}

export function realpathNative(targetPath) {
  return (fs.realpathSync.native || fs.realpathSync)(targetPath);
}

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

export function trajectoryConfigFilePath(workspaceRoot) {
  return path.join(workspaceTrajectoryDir(workspaceRoot), 'config.json');
}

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

function isConfigObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return isConfigObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
    if (!vals || typeof vals !== 'object' || Array.isArray(vals)) continue;
    targetGroup[targetId] = { ...(targetGroup[targetId] || {}), ...vals };
    for (const [k, v] of Object.entries(vals)) {
      const dotted = `${prefix}.${targetId}.${k}`;
      overrides[dotted] = { value: v, source: filePath, scope };
      keys.push(dotted);
    }
  }
}

function mergeConfigLayer(base, layer, { filePath, scope, overrides }) {
  if (!layer || typeof layer !== 'object') return { merged: base, keys: [] };
  const out = structuredClone(base);
  const keys = [];
  if (isPermissionMode(layer.permissions)) {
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

/**
 * Load effective configuration across:
 * built-in -> legacy global -> global -> trajectory -> workspace -> explicit `--config`.
 */
export function loadEffectiveConfig({
  workspaceRoot = process.cwd(),
  explicitConfigPath = null,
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

  const explicit = explicitConfigPath || process.env.COSPAN_CONFIG || null;
  if (explicit) {
    const resolved = path.resolve(explicit);
    const data = readJsonIfExists(resolved);
    if (!data) throw new Error(`cannot read or parse config file: ${resolved}`);
    applyLayer('explicit', resolved, data);
  }

  return { config: merged, loadedFiles, sources, overrides };
}

export function resolveEffectivePermissions(
  config,
  targetId,
  { restricted = false, unrestricted = false } = {}
) {
  if (restricted) return 'restricted';
  if (unrestricted) return 'unrestricted';
  const targetPerm = targetId ? config?.defaults?.[targetId]?.permissions : null;
  if (isPermissionMode(targetPerm)) return targetPerm;
  if (isPermissionMode(config?.permissions)) return config.permissions;
  return 'unrestricted';
}

export function resolveCodexDisableNotify(config) {
  return Boolean(config?.defaults?.codex?.disableNotify);
}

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
  readCodexDefaults(config, file);
  if (includeMappings) {
    if (!isConfigObject(mappings)) {
      throw new Error(`mappings in global config ${file} must be an object`);
    }
    if (!isConfigObject(mappings.codex ?? {})) {
      throw new Error(`mappings.codex in global config ${file} must be an object`);
    }
  }
}

export function updateGlobalCodexSettings({ permissions, disableNotify, effort }) {
  return writeGlobalCodexSettings({ permissions, disableNotify, effort, codexOnly: true });
}

export function updateGlobalCodexMappings(codexMappings) {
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
  let defaultsChanged = false;
  if (overrides.sol) {
    const { defaults, codex } = readCodexDefaults(config, file);
    defaultsChanged = codex.model !== overrides.sol || codex.askModel !== overrides.sol;
    if (defaultsChanged) {
      config.defaults = {
        ...defaults,
        codex: { ...codex, model: overrides.sol, askModel: overrides.sol },
      };
    }
  }
  if (!mappingsChanged && !defaultsChanged) return { updated: false };
  if (mappingsChanged) config.mappings = { ...mappings, codex: { ...codex, ...overrides } };
  return writeGlobalConfig(config, target, mode);
}

export function applyRestrictedGlobalDefaults() {
  return writeGlobalCodexSettings({ permissions: 'restricted', disableNotify: true });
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
  let config;
  try {
    config = JSON.parse(content);
  } catch (error) {
    throw new Error(`invalid JSON in global config ${file}: ${error.message}`, { cause: error });
  }
  if (!isConfigObject(config)) throw new Error(`global config ${file} must contain a JSON object`);
  return { config, target, mode };
}

function readCodexDefaults(config, file) {
  const { defaults = {} } = config;
  if (!isConfigObject(defaults)) {
    throw new Error(`defaults in global config ${file} must be an object`);
  }
  const { codex = {} } = defaults;
  if (!isConfigObject(codex)) {
    throw new Error(`defaults.codex in global config ${file} must be an object`);
  }
  return { defaults, codex };
}

function writeGlobalCodexSettings({ permissions, disableNotify, effort, codexOnly = false }) {
  if (!isPermissionMode(permissions) || typeof disableNotify !== 'boolean') {
    throw new Error('Expected restricted or unrestricted permissions and a boolean disableNotify');
  }
  const file = globalConfigFilePath();
  const { config, target, mode } = readGlobalConfigForUpdate(file);
  const { defaults, codex } = readCodexDefaults(config, file);
  const changeGlobal = !codexOnly && config.permissions !== permissions;
  const settings = codexOnly ? { permissions, disableNotify } : { disableNotify };
  if (codexOnly && typeof effort === 'string' && effort.trim()) settings.effort = effort.trim();
  const changeDefaults = Object.entries(settings).some(([key, value]) => codex[key] !== value);
  if (!changeGlobal && !changeDefaults) return { updated: false };

  if (changeGlobal) config.permissions = permissions;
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

export function resolveJobModelAndEffort({ driver, model, effort, config, prior = null }) {
  if (!prior) return driver.resolveConfig({ kind: 'send', model, effort, config });
  const hasModel = model !== undefined;
  const hasEffort = effort !== undefined;
  if (hasModel && hasEffort) return driver.resolveConfig({ kind: 'send', model, effort, config });
  if (!hasModel && !hasEffort) {
    return { model: prior.model ?? null, effort: prior.effort ?? null };
  }
  if (hasModel) {
    return driver.resolveConfig({
      kind: 'send',
      model,
      effort: resolvePriorEffortInput(driver, prior),
      config,
    });
  }
  const priorModelInherit = prior.model_inherit ?? prior.model == null;
  if (priorModelInherit) {
    const modelInput = driver.id === 'agy' ? undefined : 'inherit';
    return driver.resolveConfig({ kind: 'send', model: modelInput, effort, config });
  }
  if (driver.id === 'agy') {
    return driver.resolveConfig({ kind: 'send', model: prior.model, effort, config });
  }
  const effortOnly = driver.resolveConfig({ kind: 'send', model: 'inherit', effort, config });
  return { model: prior.model, effort: effortOnly.effort };
}

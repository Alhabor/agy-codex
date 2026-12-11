import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_CONFIG, globalConfigFilePath } from '../runtime/targets/config.mjs';
import { DEFAULT_PROFILE, PROFILE_DETAILS, validateProfileName } from './rule-profiles.mjs';

function defaultCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function readOptionalText(file) {
  try {
    return { text: fs.readFileSync(file, 'utf8'), error: null };
  } catch (error) {
    return { text: null, error: error.code === 'ENOENT' ? null : error.message };
  }
}

function parseModels(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.models)) throw new Error('expected a models array');
  return data.models
    .map((model) => ({ slug: model?.slug || model?.id, visibility: model?.visibility ?? null }))
    .filter(({ slug }) => typeof slug === 'string' && slug.length > 0);
}

function missingModelWarning(shortcut, slug, profile) {
  const fallback =
    shortcut === 'astra' && profile !== 'eco'
      ? ' Run `agy-codex profile eco` or override'
      : ' Override';
  return (
    `${profile} routes to ${shortcut} (${slug}), which is missing from models_cache.json.` +
    `${fallback} mappings.codex.${shortcut} in ${globalConfigFilePath()}.`
  );
}

export function inspectCodexModelsCache({
  codexHome = defaultCodexHome(),
  config = BUILTIN_CONFIG,
  profile = DEFAULT_PROFILE,
} = {}) {
  profile = validateProfileName(profile);
  const file = path.join(codexHome, 'models_cache.json');
  const { text, error } = readOptionalText(file);
  const warnings = [];
  let models = [];
  let readable = false;
  if (error) warnings.push(`Could not read ${file}: ${error}`);
  if (text !== null) {
    try {
      models = parseModels(text);
      readable = true;
    } catch (cause) {
      warnings.push(`Could not parse ${file}: ${cause.message}`);
    }
  }

  const required = new Set(['sol']);
  for (const { model, alternative } of PROFILE_DETAILS[profile].routing) {
    required.add(model);
    if (alternative?.includes('`astra`')) required.add('astra');
  }
  const slugs = new Set(models.map(({ slug }) => slug));
  const mappings = {};
  for (const shortcut of ['sol', 'astra', 'terra', 'luna']) {
    const slug = config.mappings?.codex?.[shortcut] ?? BUILTIN_CONFIG.mappings.codex[shortcut];
    const available = readable ? slugs.has(slug) : null;
    mappings[shortcut] = { slug, available, required: required.has(shortcut) };
    if (available === false && required.has(shortcut)) {
      warnings.push(missingModelWarning(shortcut, slug, profile));
    }
  }
  return {
    path: file,
    exists: text !== null || error !== null,
    readable,
    models,
    mappings,
    warnings,
  };
}

function readTomlString(value) {
  const multi = value.match(/^(?:"""((?:[^"\\]|\\.|"(?!""))*)"""|'''([^']*(?:'(?!'')[^']*)*)''')/u);
  if (multi) {
    if (multi[2] !== undefined) return multi[2];
    try {
      return JSON.parse(`"${multi[1].replaceAll('"', '\\"')}"`);
    } catch {
      return multi[1];
    }
  }
  const match = value.match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/u);
  if (!match) return null;
  if (match[2] !== undefined) return match[2];
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1];
  }
}

function closesMultilineToml(value, delimiter) {
  const content = delimiter === '"""' ? value.replace(/\\./gu, ' ') : value;
  return content.includes(delimiter);
}

function scanTomlKeys(text) {
  const top = new Map();
  const agents = new Map();
  let keys = top;
  let multiline = null;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (multiline) {
      if (closesMultilineToml(trimmed, multiline)) multiline = null;
      continue;
    }
    if (/^\[{1,2}[^\]]+\]{1,2}(?:\s*#.*)?$/u.test(trimmed)) {
      keys = /^\[\s*(?:agents|"agents"|'agents')\s*\](?:\s*#.*)?$/u.test(trimmed) ? agents : null;
      continue;
    }
    const assignment = trimmed.match(/^(?:"(\w+)"|'(\w+)'|(\w+))\s*=\s*(.*)$/u);
    if (assignment) {
      const value = assignment[4];
      keys?.set(assignment[1] ?? assignment[2] ?? assignment[3], value);
      const opener = value.slice(0, 3);
      if ((opener === '"""' || opener === "'''") && !closesMultilineToml(value.slice(3), opener)) {
        multiline = opener;
      }
    }
  }
  return { top, agents };
}

export function inspectCodexConfigToml({ codexHome = defaultCodexHome() } = {}) {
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
  return {
    path: file,
    exists: text !== null || error !== null,
    model: readTomlString(top.get('model') ?? ''),
    model_provider: modelProvider,
    openaiApiKeySet: Boolean(process.env.OPENAI_API_KEY),
    model_reasoning_effort: readTomlString(top.get('model_reasoning_effort') ?? ''),
    default_subagent_model:
      readTomlString(agents.get('default_subagent_model') ?? '') ??
      readTomlString(top.get('default_subagent_model') ?? ''),
    notifyConfigured: top.has('notify'),
    deprecatedDisableResponseStorage,
    warnings,
  };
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

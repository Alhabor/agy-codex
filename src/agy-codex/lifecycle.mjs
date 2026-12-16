import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pingTarget } from '../cli/admin.mjs';
import { assertSafeAgyPluginDestination, runInstall } from '../hosts/install/installer.mjs';
import { checkTargetCliContract } from '../runtime/drivers/contract-check.mjs';
import { replaceFile } from '../runtime/jobs/state-lock.mjs';
import { repoRoot } from '../runtime/jobs/store.mjs';
import {
  configCodexPinned,
  cospanHomeDir,
  globalConfigFilePath,
  loadEffectiveConfig,
  realpathNative,
  resolveCodexDisableNotify,
  resolveEffectivePermissions,
  TARGET_MODEL_SHORTCUTS,
  targetsFilePath,
  updateGlobalCodexRouting,
  updateGlobalCodexMappings,
  updateGlobalCodexSettings,
  validateGlobalCodexConfig,
} from '../runtime/targets/config.mjs';
import { COSPAN_BIN_PATH, PACKAGE_ROOT } from '../runtime/targets/package-bin.mjs';
import {
  buildSpawnCommand,
  probeTargetVersion,
  resolveTargetBinary,
} from '../runtime/targets/registry.mjs';
import { agyQuotaCachePath } from './agy-quota.mjs';
import { seedCodexModelWatch } from './autopilot.mjs';
import {
  codexDispatchSettings,
  inspectCodexConfigToml,
  inspectCodexModelsCache,
  scanAgyConflicts,
} from './diagnostics.mjs';
import {
  astraEfforts,
  profileEfforts,
  profileRouting,
  restoreAstraDefaults,
} from './profile-routing.mjs';
import { inspectPluginUpdate } from './plugin-update.mjs';
import { readCodexQuota } from './quota.mjs';
import {
  DEFAULT_PROFILE,
  parseRuleHeader,
  renderCollaborationRule,
  RULE_PROFILES,
  validateProfileName,
} from './rule-profiles.mjs';
import { watchFilePath } from './watch.mjs';

const PLUGIN_META = {
  displayName: 'AGY → Codex (Cospan)',
  description:
    'Invisible OpenAI Codex worker & adversarial reviewer for Antigravity, powered by Cospan.',
  author: 'Alhabor (built on Cospan by Keli Wen)',
  repository: 'https://github.com/Alhabor/agy-codex',
};
const CLI_NAMES = ['agy-codex', 'cospan'];

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readRecord(file) {
  try {
    const value = JSON.parse(readText(file));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function writeTextAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx' });
    replaceFile(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export const installStateFilePath = () => path.join(cospanHomeDir(), 'agy-codex.json');
export const readInstallState = () => readRecord(installStateFilePath());
export const writeInstallState = (state) =>
  writeTextAtomic(installStateFilePath(), JSON.stringify(state, null, 2) + '\n');
const cliBinDir = () => process.env.AGY_CODEX_BIN_DIR || path.join(os.homedir(), '.local', 'bin');
const pluginsDir = (pluginsRoot, homeDir = os.homedir()) =>
  pluginsRoot ||
  process.env.COSPAN_AGY_PLUGINS_DIR ||
  path.join(homeDir, '.gemini', 'config', 'plugins');

function canonicalPath(input) {
  // Resolve existing ancestors even if the symlink's target has already been removed.
  try {
    return realpathNative(input);
  } catch {
    if (localFileInfo(input)?.isSymbolicLink()) return null;
    const parent = path.dirname(input);
    if (parent === input) return input;
    const resolvedParent = canonicalPath(parent);
    return resolvedParent && path.join(resolvedParent, path.basename(input));
  }
}

function localFileInfo(file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code !== 'ENOTDIR') throw error;
    return undefined;
  }
}

function symlinkTarget(file) {
  return path.resolve(path.dirname(file), fs.readlinkSync(file));
}

function insideDirectory(dir, target) {
  const relative = path.relative(dir, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function setCliShim(link, target, repoRoot) {
  const current = localFileInfo(link);
  if (current && !current.isSymbolicLink()) return false;
  const existingTarget = current ? canonicalPath(symlinkTarget(link)) : null;
  const expected = canonicalPath(target);
  if (current && existingTarget !== expected) {
    const root = canonicalPath(path.resolve(repoRoot));
    if (!root || !existingTarget || !insideDirectory(root, existingTarget)) return false;
  }
  const mode = fs.statSync(target).mode;
  if (!(mode & 0o100)) fs.chmodSync(target, mode | 0o111);
  if (current) {
    if (existingTarget === expected) return true;
    fs.unlinkSync(link);
  }
  try {
    fs.symlinkSync(target, link);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

export function linkCliShims({
  binDir = cliBinDir(),
  skip = false,
  platform = process.platform,
  repoRoot = PACKAGE_ROOT,
} = {}) {
  if (skip) return { skipped: true, reason: 'disabled' };
  if (platform === 'win32') {
    return {
      skipped: true,
      reason: 'windows',
      hint: 'Run agy-codex through npm or use node bin/agy-codex.mjs.',
    };
  }
  const dir = path.resolve(binDir);
  fs.mkdirSync(dir, { recursive: true });
  const links = [];
  const warnings = [];
  for (const name of CLI_NAMES) {
    const link = path.join(dir, name);
    const target = path.resolve(repoRoot, 'bin', `${name}.mjs`);
    if (setCliShim(link, target, repoRoot)) links.push(link);
    else warnings.push(`Keeping the existing entry at ${link}.`);
  }
  const canonicalDir = canonicalPath(dir);
  const onPath = (process.env.PATH || '')
    .split(path.delimiter)
    .some((entry) => canonicalPath(path.resolve(entry)) === canonicalDir);
  if (!onPath) warnings.push(`Add ${dir} to PATH to use the CLI shims.`);
  return { skipped: false, binDir: dir, links, onPath, warnings };
}

export function unlinkCliShims({ binDir = cliBinDir(), repoRoot = PACKAGE_ROOT } = {}) {
  const removed = [];
  for (const name of CLI_NAMES) {
    const link = path.join(binDir, name);
    if (!localFileInfo(link)?.isSymbolicLink()) continue;
    const target = canonicalPath(symlinkTarget(link));
    const expected = canonicalPath(path.resolve(repoRoot, 'bin', `${name}.mjs`));
    if (!target || target !== expected) continue;
    fs.unlinkSync(link);
    removed.push(link);
  }
  return removed;
}

export function isAgyCodexManagedPlugin(plugin, savedState) {
  // Upstream installs can include the same collaboration rule as the slim bundle.
  const repository = plugin.manifest?.repository;
  if (repository) return repository === PLUGIN_META.repository;
  if (plugin.header != null) return true;
  if (typeof savedState?.pluginDir !== 'string' || !savedState.pluginDir) return false;
  const savedPath = canonicalPath(path.resolve(savedState.pluginDir));
  return savedPath !== null && savedPath === canonicalPath(path.resolve(plugin.pluginDir));
}

function readPluginRule(rulePath) {
  if (!localFileInfo(path.dirname(rulePath))?.isDirectory()) return null;
  return localFileInfo(rulePath)?.isFile() ? readText(rulePath) : null;
}

function readPlugin(pluginDir, saved) {
  const rulePath = path.join(pluginDir, 'rules', 'AGENTS.md');
  const manifestPath = path.join(pluginDir, 'plugin.json');
  const exists = Boolean(localFileInfo(pluginDir)?.isDirectory());
  const ruleText = exists ? readPluginRule(rulePath) : null;
  const header = parseRuleHeader(ruleText);
  const manifest =
    exists && localFileInfo(manifestPath)?.isFile() ? readRecord(manifestPath) : null;
  const installed = manifest?.name === 'cospan';
  const version = installed && typeof manifest.version === 'string' ? manifest.version.trim() : '';
  const managed = isAgyCodexManagedPlugin({ pluginDir, header, manifest }, saved);
  const ruleInstalled = Boolean(ruleText?.trim());
  const codexSkillInstalled = Boolean(
    exists && localFileInfo(path.join(pluginDir, 'skills', 'cospan-codex', 'SKILL.md'))?.isFile()
  );
  return {
    pluginDir,
    rulePath,
    ruleInstalled,
    codexSkillInstalled,
    header,
    exists,
    installed,
    version: version || null,
    managed,
    ready: Boolean(installed && managed && ruleInstalled && header !== null && codexSkillInstalled),
  };
}

function globalSettings(codexHome) {
  const { config } = loadEffectiveConfig({
    workspaceRoot: null,
    explicitConfigPath: null,
    includeExplicitEnv: false,
    codexHome,
  });
  return {
    config,
    permissions: resolveEffectivePermissions(config, 'codex'),
    disableNotify: resolveCodexDisableNotify(config),
  };
}

export function readInstalledRuleHeader({ pluginsRoot, homeDir } = {}) {
  return readPlugin(path.resolve(pluginsDir(pluginsRoot, homeDir), 'cospan'), null).header;
}

export function readAgyCodexProfile({ pluginsRoot, homeDir, codexHome } = {}) {
  const saved = readInstallState();
  const pluginDir = path.resolve(pluginsDir(pluginsRoot, homeDir), 'cospan');
  const { header, ...plugin } = readPlugin(pluginDir, saved);
  return {
    ...plugin,
    managed: Boolean(plugin.managed),
    noBinLink: Boolean(plugin.managed && saved?.noBinLink),
    profile: header?.profile ?? (plugin.managed ? (saved?.profile ?? null) : null),
    permissions:
      header?.permissions ??
      (plugin.managed ? saved?.permissions : null) ??
      (plugin.installed ? globalSettings(codexHome).permissions : 'restricted'),
    withFlow:
      (plugin.managed ? saved?.withFlow : null) ??
      (plugin.exists && fs.existsSync(path.join(plugin.pluginDir, 'skills', 'cospan-flow'))),
  };
}

function inspectEnvironment({ codexHome, homeDir, config, profile }) {
  const modelsCache = inspectCodexModelsCache({ codexHome, config, profile });
  return {
    modelsCache,
    codexConfig: inspectCodexConfigToml({ codexHome, modelsCache }),
    conflicts: scanAgyConflicts({ homeDir }),
  };
}

function mountedSkills(pluginDir) {
  const skillsDir = path.join(pluginDir, 'skills');
  try {
    if (!localFileInfo(skillsDir)?.isDirectory()) return [];
    return fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function hasDirectoryEntries(dir) {
  try {
    return localFileInfo(dir)?.isDirectory() && fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function assertCanReplacePlugin(pluginDir, saved, force) {
  const plugin = readPlugin(pluginDir, saved);
  const occupied = plugin.installed || hasDirectoryEntries(plugin.pluginDir);
  if (!occupied || plugin.managed || force) return;
  const skills = mountedSkills(plugin.pluginDir);
  const skillList = skills.length ? ` Mounted skills: ${skills.join(', ')}.` : '';
  throw new Error(
    `Found an existing non-agy-codex Cospan plugin at ${plugin.pluginDir}.${skillList} ` +
      'Pass --force to replace it with the slim Codex-only agy-codex bundle, or run ' +
      `\`node "${COSPAN_BIN_PATH}" install --host agy --restricted --with-agy-rule\` ` +
      'to preserve other harness skills.'
  );
}

function parseModelMap(csv) {
  const shortcuts = TARGET_MODEL_SHORTCUTS.codex;
  return Object.fromEntries(
    csv.split(',').map((entry) => {
      const [key, slug, extra] = entry.split('=').map((value) => value.trim());
      if (!shortcuts.includes(key)) {
        throw new Error(`Invalid --model-map key. Choose ${shortcuts.join(', ')}.`);
      }
      if (!slug || extra !== undefined || /[\s\p{Cc}]/u.test(slug)) {
        throw new Error(
          `Invalid --model-map slug for ${key}. Use ${key}=<slug> without whitespace.`
        );
      }
      return [key, slug];
    })
  );
}

function resolveInstallState(opts, saved, pluginDir) {
  return {
    profile: validateProfileName(opts.profile ?? saved?.profile ?? DEFAULT_PROFILE),
    withFlow: opts.withFlow ?? saved?.withFlow ?? false,
    permissions: installPermissions(opts.unrestricted, saved?.permissions),
    disableNotify:
      opts.keepNotify === undefined ? (saved?.disableNotify ?? true) : !opts.keepNotify,
    noBinLink: opts.noBinLink ?? saved?.noBinLink ?? false,
    force: opts.force ?? saved?.force ?? false,
    pluginDir,
  };
}

export function installAgyCodex(opts = {}) {
  const saved = readInstallState();
  const pluginsRoot = path.resolve(pluginsDir(opts.pluginsRoot, opts.homeDir));
  const platform = opts.platform ?? process.platform;
  const cospanBin = opts.cospanBin ?? COSPAN_BIN_PATH;
  const state = resolveInstallState(opts, saved, path.join(pluginsRoot, 'cospan'));
  assertCanReplacePlugin(state.pluginDir, saved, opts.force);
  const binary = resolveTargetBinary('codex', { ignorePinned: true });
  if (!probeTargetVersion(binary) && !opts.force) {
    throw new Error(
      'OpenAI Codex CLI (codex) was not found. Install it (e.g. `npm install -g @openai/codex`) ' +
        'and run `codex login`, then rerun `agy-codex install` ' +
        '(or pass --force to install before setting up Codex).'
    );
  }
  const mappings = opts.modelMap === undefined ? null : parseModelMap(opts.modelMap);
  const current = validateGlobalCodexConfig({ includeMappings: Boolean(mappings) });
  const efforts = profileEfforts(state.profile, globalSettings(opts.codexHome).config, mappings);
  const routing = profileRouting(state, saved, current, efforts, mappings?.sol);
  const content = renderCollaborationRule({ ...state, platform, cospanBin, efforts });
  const outcome = runInstall({
    host: 'agy',
    force: state.force,
    targets: ['codex'],
    defaultPermissions: state.permissions,
    includeFlow: state.withFlow,
    withAgyRule: true,
    agyRuleContent: content,
    pluginMeta: PLUGIN_META,
    pluginsRoot,
    platform,
    syncDsh: false,
  });
  const { updated } = updateGlobalCodexSettings(state, routing);
  const mappingsUpdated = mappings
    ? updateGlobalCodexMappings(mappings, { setSolDefaults: state.profile !== 'astra' }).updated
    : false;
  writeInstallState(state);
  seedCodexModelWatch({ codexHome: opts.codexHome });
  const shims = linkCliShims({
    binDir: opts.binDir,
    skip: state.noBinLink,
    platform,
  });
  const removed = opts.noBinLink ? unlinkCliShims({ binDir: opts.binDir }) : [];
  if (removed.length) shims.removed = removed;
  const { config } = globalSettings(opts.codexHome);
  const diagnostics = inspectEnvironment({ ...opts, config, profile: state.profile });
  return {
    ...outcome,
    configFile: { ...outcome.configFile, updated: updated || mappingsUpdated },
    state,
    statePath: installStateFilePath(),
    shims,
    diagnostics,
  };
}

function installPermissions(unrestricted, saved) {
  if (unrestricted === undefined) return saved ?? 'restricted';
  return unrestricted ? 'unrestricted' : 'restricted';
}

export function switchAgyCodexProfile({
  profile,
  pluginsRoot,
  codexHome,
  platform = process.platform,
  cospanBin = COSPAN_BIN_PATH,
} = {}) {
  profile = validateProfileName(profile);
  const pluginDir = path.resolve(pluginsDir(pluginsRoot), 'cospan');
  assertSafeAgyPluginDestination(pluginDir);
  const saved = readInstallState();
  const plugin = readPlugin(pluginDir, saved);
  if (!plugin.exists || !plugin.managed) {
    throw new Error('Antigravity plugin is missing or unmanaged. Run `agy-codex install` first.');
  }
  const { config, permissions, disableNotify } = globalSettings(codexHome);
  const state = {
    ...saved,
    profile,
    pluginDir,
    permissions,
    disableNotify,
    withFlow:
      saved?.withFlow ?? fs.existsSync(path.join(plugin.pluginDir, 'skills', 'cospan-flow')),
  };
  const current = validateGlobalCodexConfig();
  const efforts = profileEfforts(profile, config);
  const routing = profileRouting(state, saved, current, efforts);
  writeTextAtomic(
    plugin.rulePath,
    renderCollaborationRule({ ...state, platform, cospanBin, efforts })
  );
  updateGlobalCodexRouting(routing);
  writeInstallState(state);
  seedCodexModelWatch({ codexHome });
  return {
    ...state,
    rulePath: plugin.rulePath,
    modelsCache: inspectCodexModelsCache({
      codexHome,
      config: globalSettings(codexHome).config,
      profile,
    }),
  };
}

export function uninstallAgyCodex({ purgeConfig = false, pluginsRoot, binDir, repoRoot } = {}) {
  const pluginDir = path.resolve(pluginsDir(pluginsRoot), 'cospan');
  const saved = readInstallState();
  const plugin = readPlugin(pluginDir, saved);
  const otherCospanHost = hasDirectoryEntries(path.join(cospanHomeDir(), 'codex-marketplace'));
  const preserveShared =
    otherCospanHost ||
    (!plugin.managed && (plugin.installed || hasDirectoryEntries(plugin.pluginDir)));
  const purged = purgeConfig && !preserveShared ? [globalConfigFilePath(), targetsFilePath()] : [];
  if (!purged.length && saved?.profile === 'astra') {
    updateGlobalCodexRouting(restoreAstraDefaults(saved, validateGlobalCodexConfig()));
  }
  const pluginRemoved = plugin.exists && plugin.managed;
  if (pluginRemoved) fs.rmSync(pluginDir, { recursive: true });
  const shimsRemoved = unlinkCliShims({ binDir, repoRoot });
  const statePath = installStateFilePath();
  for (const file of [statePath, watchFilePath(), agyQuotaCachePath(), ...purged]) {
    fs.rmSync(file, { force: true });
  }
  return {
    pluginDir,
    pluginRemoved,
    ...(pluginRemoved ? {} : { pluginSkipReason: pluginSkipReason(plugin) }),
    shimsRemoved,
    statePath,
    purged,
    ...(purgeConfig && preserveShared
      ? {
          purgeSkippedReason:
            'Preserved shared Cospan config because a non-agy-codex plugin is installed.',
        }
      : {}),
    trajectoriesPath: path.join(cospanHomeDir(), 'trajectories'),
  };
}

function pluginSkipReason(plugin) {
  if (plugin.exists) return 'Plugin is unmanaged by agy-codex.';
  if (localFileInfo(plugin.pluginDir)?.isSymbolicLink()) return 'Plugin directory is a symlink.';
  return 'Plugin directory is missing or is not a directory.';
}

function runUpgradeCommand(binary, args, options) {
  const command = buildSpawnCommand(binary, args);
  const result = spawnSync(command.cmd, command.args, {
    ...options,
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: Boolean(command.windowsVerbatimArguments),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const output = (result.stderr || result.stdout || '').trim();
    throw new Error(output || `${path.basename(binary)} exited with status ${result.status}`);
  }
  return result.stdout;
}

export function upgradeAgyCodex({ repoRoot = PACKAGE_ROOT, ...opts } = {}) {
  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    throw new Error('Upgrade requires a Git checkout. Update using your package manager.');
  }
  const cwd = path.resolve(repoRoot);
  if (runUpgradeCommand('git', ['status', '--porcelain'], { cwd }).trim()) {
    throw new Error('The Git checkout has local changes. Use a clean checkout to upgrade.');
  }

  const saved = readInstallState();
  runUpgradeCommand('git', ['pull', '--ff-only'], { cwd });
  // Load the refreshed implementation and templates after Git updates the checkout.
  const script = [
    "import fs from 'node:fs';",
    "import { installAgyCodex } from './src/agy-codex/lifecycle.mjs';",
    "const options = JSON.parse(fs.readFileSync(0, 'utf8'));",
    'process.stdout.write(JSON.stringify(installAgyCodex(options)));',
  ].join('\n');
  const input = JSON.stringify({
    ...opts,
    profile: saved?.profile ?? opts.profile,
    withFlow: saved?.withFlow ?? opts.withFlow,
    unrestricted: saved?.permissions ? saved.permissions === 'unrestricted' : opts.unrestricted,
    keepNotify: typeof saved?.disableNotify === 'boolean' ? !saved.disableNotify : opts.keepNotify,
    noBinLink: saved?.noBinLink ?? opts.noBinLink,
  });
  return JSON.parse(
    runUpgradeCommand(process.execPath, ['--input-type=module', '--eval', script], { cwd, input })
  );
}

export async function runAgyCodexDoctor({
  check = false,
  ping = false,
  quota = false,
  offline = false,
  pluginsRoot,
  codexHome,
  homeDir,
} = {}) {
  const binary = resolveTargetBinary('codex', { ignorePinned: false });
  const version = probeTargetVersion(binary);
  const plugin = readAgyCodexProfile({ pluginsRoot, homeDir, codexHome });
  const globalConfig = codexDispatchSettings(globalSettings(codexHome).config);
  const { config, sources } = loadEffectiveConfig({ workspaceRoot: repoRoot(), codexHome });
  const effectiveConfig = codexDispatchSettings(config);
  const workspaceConfigOverridden = sources.some(
    ({ scope, keys }) =>
      scope === 'workspace' &&
      keys.some((key) => key === 'permissions' || /^(defaults|mappings)\.codex\./u.test(key))
  );
  const profile = RULE_PROFILES.includes(plugin.profile) ? plugin.profile : DEFAULT_PROFILE;
  const report = {
    nodeVersion: process.version,
    codex: { installed: Boolean(version), binary, version },
    plugin,
    config: { path: globalConfigFilePath(), ...effectiveConfig },
    globalConfig,
    effectiveConfig,
    workspaceConfigOverridden,
    update: await inspectPluginUpdate({ config, offline, plugin }),
    ...inspectEnvironment({ codexHome, homeDir, config, profile }),
  };
  if (check) report.contractCheck = checkTargetCliContract('codex', binary);
  const quotaOpts = {
    includeAgy: true,
    offline,
    codexHome,
    codexBinary: binary,
    mappings: config.mappings.codex,
    pinnedTiers: configCodexPinned(config),
  };
  if (quota) report.quota = await readCodexQuota(quotaOpts);
  if (ping) {
    if (offline) report.ping = { skipped: true, reason: 'offline' };
    else if (!binary) report.ping = { ok: false, error: 'Codex CLI was not found.' };
    else {
      const routing = {
        codexHome,
        model: profile === 'astra' ? 'astra' : 'sol',
        effort: 'low',
        permissions: 'restricted',
      };
      try {
        if (profile === 'astra') routing.effort = astraEfforts(config).low;
        report.ping = {
          ...(await pingTarget('codex', binary, config, routing)),
          effort: routing.effort,
        };
      } catch (error) {
        report.ping = {
          ok: false,
          model: config.mappings.codex[routing.model],
          effort: routing.effort,
          error: error.message,
        };
      }
    }
  }
  return report;
}

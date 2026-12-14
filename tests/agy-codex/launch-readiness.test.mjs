import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { cliCommandPrefix, PACKAGE_VERSION } from '../../src/runtime/targets/package-bin.mjs';
import { renderAgyHostTargetSkill } from '../../src/hosts/install/templates.mjs';
import {
  buildChildEnv,
  FAKE_FILES,
  rmTree,
  ROOT_DIR,
  writeNpmCmdShim,
} from '../helpers/windows.mjs';

const BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
const windows = process.platform === 'win32';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-readiness-'));
  t.after(() => rmTree(dir));
  const home = path.join(dir, 'home');
  const cospanHome = path.join(home, '.cospan');
  const plugin = path.join(home, '.gemini', 'config', 'plugins', 'cospan');
  const env = buildChildEnv(
    {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      CODEX_HOME: path.join(home, '.codex'),
      COSPAN_HOME: cospanHome,
      COSPAN_AGY_PLUGINS_DIR: path.dirname(plugin),
      COSPAN_CONFIG_DIR: cospanHome,
      AGY_CODEX_BIN_DIR: path.join(home, 'bin'),
      COSPAN_NO_UPDATE_CHECK: '1',
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    },
    ['COSPAN_CONFIG']
  );
  const run = (nodeArgs, cwd = dir) =>
    spawnSync(process.execPath, nodeArgs, { cwd, env, encoding: 'utf8', windowsHide: true });
  return {
    dir,
    home,
    cospanHome,
    plugin,
    env,
    cli: (...args) => run([BIN, ...args]),
    node: run,
  };
}

function resultJson(result, status = 0) {
  assert.equal(result.status, status, result.error?.message || result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('install without a discoverable Codex creates no user files unless forced', (t) => {
  const f = fixture(t);
  f.env.PATH = path.join(f.dir, 'empty-path');
  f.env.CODEX_BIN = path.join(f.dir, 'missing-codex');
  // Hide system fallbacks so hosts with Codex installed still exercise the missing-binary path.
  const preload = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    'const stat = fs.statSync;',
    'fs.statSync = (file, ...args) => {',
    '  const isCodex = /^codex(?:\\.(?:exe|cmd|bat))?$/i;',
    '  if (typeof file === "string" && isCodex.test(path.basename(file))) {',
    '    throw Object.assign(new Error("Codex fixture missing"), { code: "ENOENT" });',
    '  }',
    '  return stat(file, ...args);',
    '};',
  ].join('\n');
  const run = (...args) =>
    f.node(['--import', `data:text/javascript,${encodeURIComponent(preload)}`, BIN, ...args]);
  const refused = run('install');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /OpenAI Codex CLI \(codex\) was not found\./u);
  assert.match(refused.stderr, /codex login.*agy-codex install.*--force/u);
  assert.ok(!fs.existsSync(path.join(f.home, '.gemini')) && !fs.existsSync(f.cospanHome));
  const forced = resultJson(run('install', '--force', '--no-bin-link', '--json'));
  assert.equal(forced.discovered.codex.installed, false);
  assert.ok(forced.results[0].skills.includes('cospan-codex'));
  assert.equal(run('install', '--no-bin-link').status, 1);
});

test('doctor --check requires the plugin, rule and Codex skill even with a compatible CLI', (t) => {
  const f = fixture(t);
  const checkMissing = (reason) => {
    const report = resultJson(f.cli('doctor', '--check', '--offline', '--json'), 1);
    assert.equal(report.contractCheck.ok, true);
    assert.equal(report.plugin.ready, false);
    assert.ok(f.cli('doctor', '--check', '--offline').stdout.includes(reason));
  };
  checkMissing('Plugin ready no (missing plugin');
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  assert.match(f.cli('doctor', '--check', '--offline').stdout, /Plugin ready yes/u);

  fs.unlinkSync(path.join(f.plugin, 'skills', 'cospan-codex', 'SKILL.md'));
  checkMissing('Plugin ready no (missing cospan-codex skill)');
  fs.unlinkSync(path.join(f.plugin, 'rules', 'AGENTS.md'));
  checkMissing('Plugin ready no (missing rule, missing cospan-codex skill)');
});

test('doctor quota is opt-in and never changes the readiness check', (t) => {
  const f = fixture(t);
  resultJson(f.cli('install', '--no-bin-link', '--json'));
  const args = ['doctor', '--check', '--offline'];
  assert.equal(Object.hasOwn(resultJson(f.cli(...args, '--json')), 'quota'), false);
  const missing = resultJson(f.cli(...args, '--quota', '--json'));
  assert.equal(missing.quota.source, 'unavailable');
  assert.equal(missing.quota.live_error, null);
  const dir = path.join(f.env.CODEX_HOME, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const limits = { plan_type: 'plus', primary: { window_minutes: 300, used_percent: 100 } };
  fs.writeFileSync(
    path.join(dir, 'rollout-1.jsonl'),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } })
  );
  const report = resultJson(f.cli(...args, '--quota', '--json'));
  assert.equal(report.quota.source, 'offline_cache');
  assert.equal(report.quota.advisory.tier, 'exhausted');
  assert.equal(report.quota.reset_credits, null);
  const text = f.cli(...args, '--quota');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Codex quota \(offline cache\).*plan: plus/u);
  assert.match(text.stdout, /Advisory: exhausted/u);
});

test('doctor distinguishes cached remote updates from a stale installed plugin offline', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  delete f.env.COSPAN_NO_UPDATE_CHECK;
  f.env.COSPAN_UPDATE_URL = 'https://example.invalid/package.json';
  const noFetch = encodeURIComponent('globalThis.fetch = () => process.exit(97);');
  const doctor = (...args) =>
    f.node(['--import', `data:text/javascript,${noFetch}`, BIN, 'doctor', ...args]);

  const offline = resultJson(doctor('--offline', '--json')).update;
  assert.equal(offline.reason, 'offline');
  assert.equal(offline.current_version, PACKAGE_VERSION);
  assert.equal(offline.update_available, false);
  assert.equal(offline.installed_version, PACKAGE_VERSION);
  assert.equal(offline.reinstall_needed, false);

  f.env.CI = '1';
  assert.equal(resultJson(doctor('--json')).update.skipped, true);
  const manifestPath = path.join(f.plugin, 'plugin.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ ...readJson(manifestPath), version: '0.0.1' }));
  const stale = resultJson(doctor('--offline', '--check', '--json'));
  assert.equal(stale.plugin.version, '0.0.1');
  assert.equal(stale.plugin.ready, true);
  assert.equal(stale.update.update_available, false);
  assert.equal(stale.update.reinstall_needed, true);
  assert.equal(stale.update.reinstall_command, `${cliCommandPrefix(BIN)} install`);
  assert.match(
    doctor('--offline').stdout,
    /Installed Antigravity plugin 0\.0\.1 .*Reinstall needed/u
  );
  const file = path.join(f.cospanHome, 'update-check.json');
  const cache = JSON.stringify({
    url: f.env.COSPAN_UPDATE_URL,
    checkedAt: '2000-01-01T00:00:00Z',
    latestVersion: '99.0.0',
  });
  fs.writeFileSync(file, cache);
  const available = resultJson(doctor('--offline', '--json')).update;
  assert.equal(available.cached, true);
  assert.equal(available.latest_version, '99.0.0');
  assert.equal(available.reinstall_needed, true);
  const expected = fs.existsSync(path.join(ROOT_DIR, '.git'))
    ? `${cliCommandPrefix(BIN)} upgrade`
    : 'npm update -g @alhabor/agy-codex';
  assert.equal(available.upgrade_command, expected);
  const output = doctor('--offline');
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Package update — AVAILABLE .* -> 99\.0\.0 \(cached\)/u);
  assert.ok(output.stdout.includes(expected));
  assert.match(output.stdout, /reinstall with your saved settings/u);
  assert.equal(fs.readFileSync(file, 'utf8'), cache);
});

test(
  'doctor recommends a bare Git upgrade only when the checkout shim is on PATH',
  {
    skip: windows || !fs.existsSync(path.join(ROOT_DIR, '.git')),
  },
  (t) => {
    const f = fixture(t);
    const binDir = f.env.AGY_CODEX_BIN_DIR;
    f.env.PATH = binDir + path.delimiter + f.env.PATH;
    const install = resultJson(f.cli('install', '--bin-link', '--json'));
    assert.ok(install.shims.links.includes(path.join(binDir, 'agy-codex')));
    const update = () => resultJson(f.cli('doctor', '--offline', '--json')).update;
    seedRemoteUpdate(f);
    assert.equal(update().upgrade_method, 'git');
    assert.equal(update().upgrade_command, 'agy-codex upgrade');

    const shadow = path.join(f.dir, 'shadow');
    fs.mkdirSync(shadow);
    fs.writeFileSync(path.join(shadow, 'agy-codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    f.env.PATH = shadow + path.delimiter + f.env.PATH;
    assert.equal(update().upgrade_command, `${cliCommandPrefix(BIN)} upgrade`);
  }
);

function seedRemoteUpdate(f) {
  delete f.env.COSPAN_NO_UPDATE_CHECK;
  f.env.COSPAN_UPDATE_URL = 'https://example.invalid/package.json';
  fs.writeFileSync(
    path.join(f.cospanHome, 'update-check.json'),
    JSON.stringify({
      url: f.env.COSPAN_UPDATE_URL,
      checkedAt: '2000-01-01T00:00:00Z',
      latestVersion: '99.0.0',
    })
  );
}

test('doctor recommends package manager updates and reinstalling a non-Git install', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  seedRemoteUpdate(f);
  const packed = path.join(f.dir, 'installed package');
  fs.mkdirSync(packed);
  for (const item of ['bin', 'src', 'package.json']) {
    fs.cpSync(path.join(ROOT_DIR, item), path.join(packed, item), { recursive: true });
  }
  const packedBin = path.join(packed, 'bin', 'agy-codex.mjs');
  const doctor = (...args) => f.node([packedBin, 'doctor', '--offline', ...args]);
  const { update } = resultJson(doctor('--json'));
  const installBin = path.join(fs.realpathSync(packed), 'bin', 'agy-codex.mjs');
  const install = `${cliCommandPrefix(installBin)} install`;
  assert.equal(update.upgrade_method, 'package-manager');
  assert.equal(update.upgrade_command, 'npm update -g @alhabor/agy-codex');
  assert.equal(update.reinstall_command, install);
  const output = doctor();
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Update with your package manager/u);
  assert.ok(output.stdout.includes(`Then run \`${install}\``));
});

test('doctor shows subagent model drift in text and JSON without failing --check', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  const codexHome = f.env.CODEX_HOME;
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(
    path.join(codexHome, 'config.toml'),
    'model = "gpt-6.3-astra"\n[agents]\ndefault_subagent_model = "gpt-6.2-sol"\n'
  );
  const cache = { models: [{ slug: 'gpt-6.3-astra' }, { slug: 'gpt-6.2-sol' }] };
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify(cache));
  const args = ['doctor', '--check', '--offline'];
  const report = resultJson(f.cli(...args, '--json'));
  assert.deepEqual([report.plugin.ready, report.contractCheck.ok], [true, true]);
  const { subagentModelDrift: drift, notes, warnings } = report.codexConfig;
  assert.deepEqual(
    [drift.code, drift.same_tier_available, drift.severity, drift.actionable, warnings.length],
    ['subagent-model-version-drift', false, 'info', false, 0]
  );
  assert.ok(notes.includes(drift.message));
  const output = f.cli(...args);
  assert.equal(output.status, 0, output.stderr);
  assert.ok(output.stdout.includes(`Note — ${drift.message}`));
});

test('doctor reports effective workspace settings from a nested repository directory', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link', '--model-map', 'sol=corp-model').status, 0);
  const repo = path.join(f.dir, 'repo');
  const nested = path.join(repo, 'nested');
  const repoConfigDir = path.join(repo, '.cospan');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(repoConfigDir);
  const init = spawnSync('git', ['init', '--quiet'], {
    cwd: repo,
    env: f.env,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(init.status, 0, init.error?.message || init.stderr);
  const defaults = { codex: { permissions: 'unrestricted', model: 'workspace-model' } };
  fs.writeFileSync(path.join(repoConfigDir, 'config.json'), JSON.stringify({ defaults }));
  const report = resultJson(f.node([BIN, 'doctor', '--offline', '--json'], nested));
  assert.equal(report.workspaceConfigOverridden, true);
  assert.equal(report.globalConfig.permissions, 'restricted');
  assert.equal(report.globalConfig.model, 'corp-model');
  assert.equal(report.effectiveConfig.permissions, 'unrestricted');
  assert.equal(report.effectiveConfig.model, 'workspace-model');
});

test('Astra install, profile switches and doctor agree on send and ask defaults', (t) => {
  const f = fixture(t);
  const file = path.join(f.cospanHome, 'config.json');
  const defaults = () => readJson(file).defaults.codex;
  const install = (...args) => resultJson(f.cli('install', '--no-bin-link', '--json', ...args));
  const profile = (name) => resultJson(f.cli('profile', name, '--json'));
  assert.match(f.cli('--help').stdout, /--profile auto\|eco\|balanced\|thorough\|astra/u);
  fs.mkdirSync(f.env.CODEX_HOME, { recursive: true });
  const cache = path.join(f.env.CODEX_HOME, 'models_cache.json');
  fs.writeFileSync(cache, JSON.stringify({ models: [{ slug: 'gpt-6.3-astra' }] }));
  const installed = install('--profile', 'astra');
  assert.equal(installed.state.profile, 'astra');
  assert.deepEqual(installed.diagnostics.modelsCache.warnings, []);
  const { suggestedPrompts } = readJson(path.join(f.plugin, 'plugin.json'));
  assert.match(suggestedPrompts[1], /active profile/u);
  assert.doesNotMatch(suggestedPrompts[1], /--model sol/u);
  const expected = {
    permissions: 'restricted',
    disableNotify: true,
    model: 'astra',
    askModel: 'astra',
    effort: 'high',
    askEffort: 'low',
  };
  assert.deepEqual(defaults(), expected);
  assert.equal(install().configFile.updated, false);
  assert.equal(resultJson(f.cli('profile', '--show', '--json')).profile, 'astra');
  const doctor = () => f.cli('doctor', '--check', '--offline');
  assert.match(doctor().stdout, /Effective .*send gpt-6\.3-astra\/high · ask gpt-6\.3-astra\/low/u);
  const models = [{ slug: 'gpt-6.4-astra' }, { slug: 'gpt-6.3-sol' }];
  fs.writeFileSync(cache, JSON.stringify({ models }));
  assert.match(doctor().stdout, /Effective .*send gpt-6\.4-astra\/high · ask gpt-6\.4-astra\/low/u);
  for (const name of ['balanced', 'eco', 'thorough']) {
    if (name === 'eco') install('--profile', name);
    else profile(name);
    const effort = name === 'thorough' ? 'high' : 'medium';
    assert.deepEqual(defaults(), { permissions: 'restricted', disableNotify: true, effort });
    assert.ok(doctor().stdout.includes(`send gpt-6.3-sol/${effort} · ask gpt-6.3-sol/low`));
    profile('astra');
    assert.deepEqual(defaults(), expected);
  }
});

test('Astra preserves prior pins and independent manual overrides across reinstalls', (t) => {
  const f = fixture(t);
  const file = path.join(f.cospanHome, 'config.json');
  const run = (...args) => resultJson(f.cli(...args, '--json'));
  fs.mkdirSync(f.cospanHome, { recursive: true });
  const codex = { model: 'corp/send', askModel: 'corp/ask', askEffort: 'medium' };
  fs.writeFileSync(file, JSON.stringify({ defaults: { codex } }));
  run('install', '--no-bin-link', '--profile', 'astra');
  run('install', '--model-map', 'astra=corp/astra');
  const config = readJson(file);
  assert.equal(config.defaults.codex.model, 'astra');
  assert.equal(config.defaults.codex.askModel, 'astra');
  config.defaults.codex.askModel = 'corp/new-ask';
  fs.writeFileSync(file, JSON.stringify(config));
  run('install');
  assert.equal(readJson(file).defaults.codex.askModel, 'corp/new-ask');
  run('profile', 'balanced');
  const restored = readJson(file).defaults.codex;
  assert.equal(restored.model, 'corp/send');
  assert.equal(restored.askModel, 'corp/new-ask');
  assert.equal(restored.askEffort, 'medium');

  const args = ['install', '--profile', 'astra', '--model-map', 'astra=corp/astra,sol=corp/sol'];
  run(...args);
  assert.equal(run(...args).configFile.updated, false);
  const doctor = () => run('doctor', '--offline').effectiveConfig;
  const mapped = doctor();
  assert.equal(mapped.model, 'corp/astra');
  assert.equal(mapped.askModel, 'corp/astra');
  run('profile', 'eco');
  assert.equal(doctor().model, 'corp/sol');
});

test('Astra restores raw pins on switch and uninstall before a balanced reinstall', (t) => {
  const f = fixture(t);
  const file = path.join(f.cospanHome, 'config.json');
  const run = (...args) => resultJson(f.cli(...args, '--json'));
  const install = (codex) => {
    fs.writeFileSync(file, JSON.stringify({ defaults: { codex } }));
    const { state } = run('install', '--no-bin-link', '--profile', 'astra');
    assert.deepEqual(state.preAstraDefaults, codex);
  };
  const check = (codex) => {
    const expected = { ...codex, permissions: 'restricted', disableNotify: true };
    assert.deepEqual(readJson(file).defaults.codex, expected);
  };
  const equal = { model: 'astra', askModel: 'astra', effort: 'high', askEffort: 'low' };
  run('install', '--no-bin-link', '--profile', 'balanced');
  install(equal);
  run('profile', 'balanced');
  check(equal);
  const custom = { model: 'corp/custom', askModel: 'corp/ask', effort: 'max', askEffort: 'high' };
  install(custom);
  run('install');
  run('uninstall');
  check(custom);
  run('install', '--no-bin-link', '--profile', 'balanced');
  check(custom);
});

test('Astra plans rule, defaults and ping against pending custom mappings', (t) => {
  const f = fixture(t);
  const run = (...args) => resultJson(f.cli(...args, '--json'));
  const slug = 'corp/astra';
  const models = [{ slug, supported_reasoning_levels: ['medium', 'high'] }];
  fs.mkdirSync(f.env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(path.join(f.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models }));
  const flags = ['--profile', 'astra', '--model-map', `astra=${slug}`];
  const install = run('install', '--no-bin-link', ...flags);
  assert.match(install.diagnostics.modelsCache.warnings.join(' '), /low → medium.*max → high/u);
  const rule = () => fs.readFileSync(path.join(f.plugin, 'rules', 'AGENTS.md'), 'utf8');
  assert.match(rule(), /Quick sanity check.*--model astra --effort medium/u);
  assert.doesNotMatch(rule(), /--model astra --effort (low|max|ultra)/u);
  const { effectiveConfig, ping } = run('doctor', '--ping');
  assert.equal(effectiveConfig.askModel, slug);
  assert.equal(effectiveConfig.askEffort, 'medium');
  assert.equal(ping.ok, true);
  assert.equal(ping.model, slug);
  assert.equal(ping.effort, 'medium');
  const bin = path.join(ROOT_DIR, 'bin', 'cospan.mjs');
  const { pings } = resultJson(f.node([bin, 'doctor', '--ping', '--offline', '--json']));
  assert.equal(pings.codex.ok, true);
  assert.equal(pings.codex.model, slug);
  const args = ['install', '--host', 'agy', '--targets', 'codex', '--with-agy-rule'];
  resultJson(f.node([bin, ...args, '--profile', 'astra', '--json']));
  assert.match(rule(), /Quick sanity check.*--model astra --effort medium/u);
  models[0].supported_reasoning_levels = ['persistent', 'high'];
  fs.writeFileSync(path.join(f.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models }));
  resultJson(f.node([bin, ...args, '--profile', 'astra', '--json']));
  const { suggestedPrompts } = readJson(path.join(f.plugin, 'plugin.json'));
  assert.match(suggestedPrompts[1], /--model astra --effort high/u);
  assert.match(rule(), /Quick sanity check.*--model astra --effort high/u);
});

test('install upgrades the old Astra shortcut and keeps a later --model-map override', (t) => {
  const f = fixture(t);
  const file = path.join(f.cospanHome, 'config.json');
  fs.mkdirSync(f.cospanHome, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mappings: { codex: { astra: 'gpt-6.2-astra' } } }));
  const install = (...args) => resultJson(f.cli('install', '--no-bin-link', '--json', ...args));
  assert.equal(install().diagnostics.modelsCache.mappings.astra.slug, 'gpt-6.3-astra');
  fs.mkdirSync(f.env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(
    path.join(f.env.CODEX_HOME, 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-6.4-astra' }, { slug: 'gpt-6.3-sol' }] })
  );
  install('--model-map', 'astra=corp/deep');
  assert.equal(install().diagnostics.modelsCache.mappings.astra.slug, 'corp/deep');
  assert.equal(readJson(file).mappings.codex.astra, 'corp/deep');
  const automatic = install('--model-map', 'astra=auto,sol=auto');
  assert.equal(automatic.diagnostics.modelsCache.mappings.astra.slug, 'gpt-6.4-astra');
  assert.equal(automatic.diagnostics.modelsCache.mappings.sol.slug, 'gpt-6.3-sol');
  assert.equal(readJson(file).defaults.codex.model, 'auto');
  const report = resultJson(f.cli('doctor', '--offline', '--json'));
  assert.equal(report.effectiveConfig.model, 'gpt-6.3-sol');
});

test('install --model-map pins the former Astra default with and without a new cache', (t) => {
  const f = fixture(t);
  const slug = 'gpt-6.2-astra';
  const pin = () =>
    resultJson(f.cli('install', '--no-bin-link', '--json', '--model-map', `astra=${slug}`));
  const reload = () => resultJson(f.cli('config', '--json'));
  assert.equal(pin().diagnostics.modelsCache.mappings.astra.slug, slug);
  assert.equal(reload().effective_config.mappings.codex.astra, slug);
  fs.mkdirSync(f.env.CODEX_HOME, { recursive: true });
  const models = [{ slug }, { slug: 'gpt-7-astra' }];
  fs.writeFileSync(path.join(f.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models }));
  assert.equal(reload().effective_config.mappings.codex.astra, slug);
  assert.equal(pin().diagnostics.modelsCache.mappings.astra.slug, slug);
  const config = reload();
  assert.equal(config.overrides['mappings.codex.astra'].pinned, true);
  assert.deepEqual(config.stale_overrides, []);
  resultJson(f.cli('install', '--no-bin-link', '--json', '--model-map', 'astra=auto'));
  assert.equal(reload().effective_config.mappings.codex.astra, 'gpt-7-astra');
});

test('install sets restricted guidance and routes unqualified Codex work to mapped Sol', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link', '--model-map', 'sol=corp-model').status, 0);
  const config = readJson(path.join(f.cospanHome, 'config.json'));
  assert.deepEqual(config.mappings.codex, { sol: 'corp-model' });
  assert.equal(config.defaults.codex.model, 'corp-model');
  assert.equal(config.defaults.codex.askModel, 'corp-model');
  assert.equal(config.permissions, undefined);
  const manifest = readJson(path.join(f.plugin, 'plugin.json'));
  assert.equal(
    manifest.suggestedPrompts[0],
    'Use cospan-codex in --readonly --restricted mode to review our current git diff'
  );
  const skill = fs.readFileSync(path.join(f.plugin, 'skills', 'cospan-codex', 'SKILL.md'), 'utf8');
  assert.match(skill, /Runs `restricted` by default.*`workspace-write` for builds/u);
  assert.match(skill, /Always pass `--readonly --restricted` for audits/u);

  const report = resultJson(f.cli('doctor', '--offline', '--json'));
  assert.equal(report.effectiveConfig.model, 'corp-model');
  assert.equal(report.effectiveConfig.askModel, 'corp-model');
  assert.equal(report.effectiveConfig.effort, 'medium');
  assert.equal(report.workspaceConfigOverridden, false);
});

test('generated Windows skill has a runnable one-line PowerShell launch example', () => {
  const skill = renderAgyHostTargetSkill({
    targetId: 'codex',
    cospanBin: String.raw`C:\Program Files\AGY's Tools\cospan.mjs`,
    platform: 'win32',
    defaultPermissions: 'restricted',
  });
  assert.match(
    skill,
    /```powershell\n {2}node 'C:\/Program Files\/AGY''s Tools\/cospan\.mjs' send --to codex --wait --readonly --restricted --prompt "Review this diff"\n {2}```/u
  );
  assert.match(skill, /In PowerShell, write prompt files with `-Encoding utf8`/u);
  assert.ok(skill.includes("node 'C:/Program Files/AGY''s Tools/cospan.mjs' --help"));
  assert.ok(skill.includes("node 'C:/Program Files/AGY''s Tools/agy-codex.mjs' quota --json"));
  assert.doesNotMatch(skill, /`cospan --help`/u);
});

test('ask reads Chinese prompt files with UTF-16LE and UTF-8 byte order marks', (t) => {
  const f = fixture(t);
  const prompt = '请核对这份中文说明。';
  const file = path.join(f.dir, 'prompt.txt');
  for (const encoding of ['utf16le', 'utf8']) {
    fs.writeFileSync(file, Buffer.from('\ufeff' + prompt, encoding));
    const res = f.cli('ask', '--to', 'codex', '--prompt-file', file);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`prompt_echo=${prompt}`));
    assert.ok(!res.stdout.includes('\ufeff'));
  }
});

test('fresh install replaces a stale pin with the Codex binary on PATH', (t) => {
  const f = fixture(t);
  const bin = path.join(f.dir, 'path-bin');
  fs.mkdirSync(bin);
  const cli = path.join(bin, windows ? 'codex.mjs' : 'codex');
  fs.copyFileSync(FAKE_FILES.codex, cli);
  if (!windows) fs.chmodSync(cli, 0o755);
  const newer = windows ? writeNpmCmdShim(bin, 'codex', 'codex.mjs') : cli;
  const install = () => resultJson(f.cli('install', '--no-bin-link', '--json'));
  assert.equal(install().discovered.codex.binary, FAKE_FILES.codex);
  f.env.PATH = [bin, path.dirname(process.execPath), f.env.PATH].join(path.delimiter);
  delete f.env.CODEX_BIN;
  const doctor = () => resultJson(f.cli('doctor', '--offline', '--json'));
  assert.equal(doctor().codex.binary, FAKE_FILES.codex);
  f.env.CODEX_BIN = 'codex';
  assert.equal(doctor().codex.binary, newer);
  delete f.env.CODEX_BIN;
  assert.equal(install().discovered.codex.binary, newer);
  assert.equal(readJson(path.join(f.cospanHome, 'targets.json')).targets.codex.binary, newer);
});

test('doctor ping fails when Codex completes with an empty reply', (t) => {
  const f = fixture(t);
  const cli = path.join(f.dir, 'empty-reply.mjs');
  fs.writeFileSync(cli, 'console.log(JSON.stringify({ type: "turn.completed" }));\n');
  f.env.CODEX_BIN = cli;
  const report = resultJson(f.cli('doctor', '--ping', '--json'), 1);
  assert.equal(report.ping.ok, false);
  assert.equal(report.ping.error, 'empty response from target');
  assert.equal(report.ping.model, 'gpt-6.2-sol');
  assert.ok(Number.isFinite(report.ping.latency_ms));
});

test('doctor returns a full JSON report if Sol does not support the ping effort', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  const slug = 'gpt-6.2-sol';
  fs.mkdirSync(f.env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(
    path.join(f.env.CODEX_HOME, 'models_cache.json'),
    JSON.stringify({ models: [{ slug, supported_reasoning_levels: ['medium', 'high'] }] })
  );
  const report = resultJson(f.cli('doctor', '--check', '--ping', '--json'), 1);
  assert.equal(report.plugin.ready, true);
  assert.equal(report.contractCheck.ok, true);
  assert.equal(report.modelsCache.mappings.sol.slug, slug);
  assert.equal(report.ping.ok, false);
  assert.equal(report.ping.model, slug);
  assert.equal(report.ping.effort, 'low');
  assert.match(report.ping.error, /invalid --effort "low".*expected medium\|high/u);
});

test('doctor fails when the configured Codex binary cannot launch', (t) => {
  const f = fixture(t);
  f.env.CODEX_BIN = path.join(f.dir, 'missing-codex');
  const report = resultJson(f.cli('doctor', '--check', '--offline', '--json'), 1);
  assert.equal(report.codex.installed, false);
  assert.equal(report.contractCheck.ok, false);
  assert.ok(report.contractCheck.error);
  assert.equal(resultJson(f.cli('doctor', '--ping', '--json'), 1).ping.ok, false);
  assert.equal(resultJson(f.cli('doctor', '--ping', '--offline', '--json')).ping.skipped, true);
});

test('explicitly disabling CLI links removes only repo-owned shims', { skip: windows }, (t) => {
  const f = fixture(t);
  const installed = resultJson(f.cli('install', '--json'));
  const [product, cospan] = installed.shims.links;
  fs.unlinkSync(cospan);
  fs.writeFileSync(cospan, 'other installation');
  const disabled = resultJson(f.cli('install', '--no-bin-link', '--json'));
  assert.deepEqual(disabled.shims.removed, [product]);
  assert.ok(!fs.existsSync(product));
  assert.equal(fs.readFileSync(cospan, 'utf8'), 'other installation');
});

test(
  'existing trajectory directories are repaired to owner-only access',
  { skip: windows },
  (t) => {
    const f = fixture(t);
    const store = pathToFileURL(path.join(ROOT_DIR, 'src', 'runtime', 'jobs', 'store.mjs')).href;
    const script =
      `import { workspaceStateDir } from ${JSON.stringify(store)};\n` +
      'console.log(JSON.stringify(workspaceStateDir()));';
    const run = () => resultJson(f.node(['--input-type=module', '--eval', script]));
    const dir = run();
    const jobs = path.join(dir, 'jobs');
    for (const path of [dir, jobs]) {
      assert.equal(fs.statSync(path).mode & 0o777, 0o700);
      fs.chmodSync(path, 0o755);
    }
    assert.equal(run(), dir);
    for (const path of [dir, jobs]) assert.equal(fs.statSync(path).mode & 0o777, 0o700);
  }
);

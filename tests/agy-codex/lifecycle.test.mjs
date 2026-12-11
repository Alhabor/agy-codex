import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderCollaborationRule } from '../../src/agy-codex/rule-profiles.mjs';
import { buildChildEnv, COSPAN_BIN, FAKE_FILES, rmTree, ROOT_DIR } from '../helpers/windows.mjs';

const BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
const noSymlinks = { skip: process.platform === 'win32' };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-lifecycle-'));
  t.after(() => rmTree(dir));
  const home = path.join(dir, 'home');
  const cospanHome = path.join(dir, 'cospan');
  const binDir = path.join(dir, 'bin');
  const pluginsRoot = path.join(dir, 'plugins');
  const env = buildChildEnv(
    {
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(dir, 'codex'),
      COSPAN_HOME: cospanHome,
      COSPAN_CONFIG_DIR: cospanHome,
      COSPAN_AGY_PLUGINS_DIR: pluginsRoot,
      AGY_CODEX_BIN_DIR: binDir,
      COSPAN_NO_UPDATE_CHECK: '1',
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    },
    ['COSPAN_CONFIG', 'OPENAI_API_KEY']
  );
  const pluginDir = path.join(pluginsRoot, 'cospan');
  const spawnOpts = { cwd: dir, encoding: 'utf8', env, windowsHide: true };
  return {
    dir,
    cospanHome,
    binDir,
    pluginDir,
    env,
    spawnOpts,
    configFile: path.join(cospanHome, 'config.json'),
    stateFile: path.join(cospanHome, 'agy-codex.json'),
    manifest: path.join(pluginDir, 'plugin.json'),
    rule: path.join(pluginDir, 'rules', 'AGENTS.md'),
    run: (...args) => spawnSync(process.execPath, [BIN, ...args], spawnOpts),
    cospan: (...args) => spawnSync(process.execPath, [COSPAN_BIN, ...args], spawnOpts),
    local: (script) =>
      spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        ...spawnOpts,
        cwd: ROOT_DIR,
      }),
  };
}

function json(result) {
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return JSON.parse(result.stdout);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function install(f, ...args) {
  return json(f.run('install', '--json', ...args));
}

test('default install writes a restricted Codex-only bundle and stable default rule', (t) => {
  const f = fixture(t);
  const report = install(f, '--no-bin-link');
  assert.deepEqual(report.results[0].skills, ['cospan-codex', 'cospan-jobs']);
  assert.deepEqual(readJson(f.configFile), {
    permissions: 'restricted',
    defaults: { codex: { permissions: 'restricted', disableNotify: true } },
  });
  assert.equal(fs.existsSync(f.binDir), false);
  assert.deepEqual(readJson(f.stateFile), report.state);
  assert.equal(report.state.profile, 'balanced');
  assert.equal(report.state.withFlow, false);
  assert.equal(report.state.pluginDir, f.pluginDir);
  assert.deepEqual(report.shims, { skipped: true, reason: 'disabled' });
  assert.equal(
    fs.readFileSync(f.rule, 'utf8'),
    renderCollaborationRule({ platform: process.platform, cospanBin: COSPAN_BIN })
  );

  const manifest = readJson(f.manifest);
  assert.equal(manifest.name, 'cospan');
  assert.equal(manifest.displayName, 'AGY → Codex (Cospan)');
  assert.equal(manifest.author, 'Alhabor (built on Cospan by Keli Wen)');
  assert.equal(manifest.repository, 'https://github.com/Alhabor/agy-codex');
  assert.match(manifest.description, /Powered by Cospan/iu);
  assert.equal(install(f, '--no-bin-link').configFile.updated, false);
});

test('profile switch and flow reinstall preserve explicit choices', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.cospanHome);
  const original = {
    permissions: 'restricted',
    defaults: {
      codex: { model: 'custom-model', permissions: 'restricted', disableNotify: true },
      agy: { effort: 'low' },
    },
    mappings: { codex: { sol: 'custom-sol' } },
    extension: { enabled: true },
  };
  fs.writeFileSync(f.configFile, JSON.stringify(original));
  const report = install(
    f,
    '--with-flow',
    '--profile',
    'EcO',
    '--unrestricted',
    '--keep-notify',
    '--no-bin-link',
    '--force'
  );
  assert.deepEqual(report.results[0].skills, ['cospan-codex', 'cospan-flow', 'cospan-jobs']);
  const expected = structuredClone(original);
  expected.defaults.codex.permissions = 'unrestricted';
  expected.defaults.codex.disableNotify = false;
  assert.deepEqual(readJson(f.configFile), expected);
  assert.match(fs.readFileSync(f.rule, 'utf8'), /profile: eco \| permissions: unrestricted/u);

  const switched = json(f.run('profile', 'thorough', '--json'));
  assert.equal(switched.withFlow, true);
  assert.equal(switched.permissions, 'unrestricted');
  assert.equal(switched.disableNotify, false);
  assert.ok(fs.existsSync(path.join(f.pluginDir, 'skills', 'cospan-flow', 'SKILL.md')));
  assert.equal(
    fs.readFileSync(f.rule, 'utf8'),
    renderCollaborationRule({
      ...switched,
      platform: process.platform,
      cospanBin: COSPAN_BIN,
    })
  );
  assert.deepEqual(readJson(f.configFile), expected);
  assert.equal(json(f.run('profile', '--show', '--json')).profile, 'thorough');

  const same = install(f);
  assert.deepEqual(same.state, { ...report.state, profile: 'thorough' });
  assert.equal(same.configFile.updated, false);

  const reinstalled = install(f, '--restricted', '--no-flow', '--silent-notify', '--bin-link');
  assert.deepEqual(reinstalled.results[0].skills, ['cospan-codex', 'cospan-jobs']);
  assert.equal(reinstalled.state.profile, 'thorough');
  assert.equal(reinstalled.state.permissions, 'restricted');
  assert.equal(reinstalled.state.withFlow, false);
  assert.equal(reinstalled.state.noBinLink, false);
  assert.equal(reinstalled.state.force, true);
  assert.equal(readJson(f.configFile).defaults.codex.disableNotify, true);
});

test('offline doctor checks only the Codex CLI and reports the installed settings', (t) => {
  const f = fixture(t);
  install(f, '--profile', 'eco', '--no-bin-link');
  const report = json(f.run('doctor', '--check', '--offline', '--json'));
  assert.equal(report.nodeVersion, process.version);
  assert.equal(report.codex.installed, true);
  assert.match(report.codex.version, /codex/u);
  assert.equal(report.contractCheck.ok, true);
  assert.equal(report.plugin.installed, true);
  assert.equal(report.plugin.profile, 'eco');
  assert.equal(report.plugin.permissions, 'restricted');
  assert.equal(report.config.disableNotify, true);
  assert.equal(report.modelsCache.exists, false);
  assert.equal(report.codexConfig.notifyConfigured, false);
  assert.deepEqual(report.conflicts, []);
  assert.equal(report.ping, undefined);
  assert.deepEqual(json(f.run('doctor', '--offline', '--ping', '--json')).ping, {
    skipped: true,
    reason: 'offline',
  });
  const ping = json(f.run('doctor', '--ping', '--json')).ping;
  assert.equal(ping.ok, true);
  assert.equal(ping.effort, 'low');
});

test('doctor prints failures and exits non-zero for a missing Codex binary', (t) => {
  const f = fixture(t);
  f.env.CODEX_BIN = path.join(f.dir, 'missing-codex');
  const result = f.run('doctor', '--check', '--offline', '--json');
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.codex.installed, false);
  assert.equal(report.contractCheck.ok, false);
  assert.ok(report.contractCheck.error);

  const ping = f.run('doctor', '--ping', '--json');
  assert.equal(ping.status, 1);
  assert.equal(JSON.parse(ping.stdout).ping.ok, false);
  assert.equal(json(f.run('doctor', '--ping', '--offline', '--json')).ping.skipped, true);
});

test('doctor reports a custom provider and API key presence without exposing the key', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.env.CODEX_HOME);
  fs.writeFileSync(path.join(f.env.CODEX_HOME, 'config.toml'), 'model_provider = "my-provider"\n');
  assert.equal(json(f.run('doctor', '--offline', '--json')).codexConfig.openaiApiKeySet, false);

  const key = 'test-only-api-key-value';
  f.env.OPENAI_API_KEY = key;
  const result = f.run('doctor', '--offline', '--json');
  const { codexConfig } = json(result);
  assert.equal(codexConfig.model_provider, 'my-provider');
  assert.equal(codexConfig.openaiApiKeySet, true);
  assert.match(codexConfig.warnings[0], /Custom model_provider "my-provider" detected/u);
  assert.match(codexConfig.warnings[0], /agy-codex install --model-map sol=<slug>,astra=<slug>/u);
  assert.ok(codexConfig.warnings[0].includes(f.configFile));
  assert.ok(!result.stdout.includes(key));
  const human = f.run('doctor', '--offline');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /model_provider = my-provider/u);
  assert.match(human.stdout, /OPENAI_API_KEY set/u);
  assert.ok(!human.stdout.includes(key));
});

test('Windows install skips POSIX shims and retains the plugin', (t) => {
  const f = fixture(t);
  const report = json(
    f.local(
      [
        "import { installAgyCodex } from './src/agy-codex/lifecycle.mjs';",
        "console.log(JSON.stringify(installAgyCodex({ platform: 'win32' })));",
      ].join('\n')
    )
  );
  assert.equal(report.shims.skipped, true);
  assert.equal(report.shims.reason, 'windows');
  assert.match(report.shims.hint, /node bin\/agy-codex.mjs/u);
  assert.ok(fs.existsSync(f.manifest));
  assert.equal(fs.existsSync(f.binDir), false);
  assert.equal(
    fs.readFileSync(f.rule, 'utf8'),
    renderCollaborationRule({ platform: 'win32', cospanBin: COSPAN_BIN })
  );
});

test('POSIX shims preserve regular files and uninstall leaves external links', noSymlinks, (t) => {
  const f = fixture(t);
  const cospan = path.join(f.binDir, 'cospan');
  const product = path.join(f.binDir, 'agy-codex');
  fs.mkdirSync(f.binDir);
  fs.writeFileSync(cospan, 'keep this file');
  const report = install(f);
  assert.deepEqual(report.shims.links, [product]);
  assert.match(report.shims.warnings[0], /Keeping the existing entry/u);
  assert.equal(fs.readFileSync(cospan, 'utf8'), 'keep this file');
  assert.equal(fs.readlinkSync(product), BIN);

  fs.unlinkSync(cospan);
  assert.deepEqual(install(f).shims.links, [product, cospan]);
  assert.equal(fs.readlinkSync(cospan), COSPAN_BIN);
  fs.unlinkSync(cospan);
  const foreign = path.join(f.dir, 'external-cospan.mjs');
  fs.writeFileSync(foreign, '// another installation');
  fs.symlinkSync(foreign, cospan);
  assert.match(install(f).shims.warnings[0], /Keeping the existing entry/u);
  const removed = json(f.run('uninstall', '--json'));
  assert.deepEqual(removed.shimsRemoved, [product]);
  assert.equal(fs.readlinkSync(cospan), foreign);

  fs.unlinkSync(cospan);
  fs.symlinkSync(BIN, cospan);
  assert.deepEqual(json(f.run('uninstall', '--json')).shimsRemoved, []);
  assert.equal(fs.readlinkSync(cospan), BIN);
});

test('uninstall preserves trajectories and only purges config on request', (t) => {
  const f = fixture(t);
  install(f, '--no-bin-link');
  const trajectories = path.join(f.cospanHome, 'trajectories');
  const targets = path.join(f.cospanHome, 'targets.json');
  fs.mkdirSync(trajectories);
  fs.writeFileSync(path.join(trajectories, 'keep'), 'job history');

  const result = json(f.run('uninstall', '--json'));
  assert.equal(result.pluginRemoved, true);
  assert.equal(result.trajectoriesPath, trajectories);
  assert.ok(!fs.existsSync(f.pluginDir) && !fs.existsSync(f.stateFile));
  assert.ok(fs.existsSync(f.configFile) && fs.existsSync(targets));

  fs.mkdirSync(f.pluginDir);
  fs.writeFileSync(f.manifest, '{"name":"someone-elses-plugin"}');
  const purged = json(f.run('uninstall', '--purge-config', '--json'));
  assert.equal(purged.pluginRemoved, false);
  assert.deepEqual(purged.purged, [f.configFile, targets]);
  assert.ok(!fs.existsSync(f.configFile) && !fs.existsSync(targets));
  assert.ok(fs.existsSync(f.manifest));
  assert.equal(fs.readFileSync(path.join(trajectories, 'keep'), 'utf8'), 'job history');
});

test('upstream-only Cospan plugins cannot be switched or uninstalled', (t) => {
  const f = fixture(t);
  json(f.cospan('install', '--host', 'agy', '--targets', 'codex', '--json'));
  const manifest = fs.readFileSync(f.manifest, 'utf8');
  fs.mkdirSync(path.dirname(f.rule));
  fs.writeFileSync(f.rule, '# Existing Cospan rule\n');

  const shown = json(f.run('profile', '--show', '--json'));
  assert.equal(shown.installed, true);
  assert.equal(shown.ruleInstalled, true);
  assert.equal(shown.managed, false);
  assert.equal(shown.profile, null);
  assert.match(f.run('doctor', '--offline').stdout, /Rule profile unmanaged/u);
  const switched = f.run('profile', 'eco', '--json');
  assert.equal(switched.status, 1);
  assert.match(switched.stderr, /Run `agy-codex install` first/u);
  const removed = json(f.run('uninstall', '--json'));
  assert.equal(removed.pluginRemoved, false);
  assert.match(removed.pluginSkipReason, /unmanaged/u);
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), manifest);
  assert.equal(fs.readFileSync(f.rule, 'utf8'), '# Existing Cospan rule\n');
});

test('install requires explicit force to replace an existing upstream Cospan bundle', (t) => {
  const f = fixture(t);
  install(f, '--force', '--no-bin-link');
  json(f.cospan('install', '--host', 'agy', '--with-agy-rule', '--force', '--json'));
  const skillsDir = path.join(f.pluginDir, 'skills');
  const skills = fs.readdirSync(skillsDir).sort();
  const claudeSkill = path.join(skillsDir, 'cospan-claude', 'SKILL.md');
  const files = [f.configFile, f.stateFile, f.manifest, f.rule, claudeSkill];
  const readFiles = () => files.map((file) => fs.readFileSync(file, 'utf8'));
  const before = readFiles();

  const result = f.run('install', '--unrestricted', '--model-map', 'sol=my-fast');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /existing non-agy-codex Cospan plugin/u);
  assert.ok(result.stderr.includes(f.pluginDir));
  assert.ok(result.stderr.includes(`Mounted skills: ${skills.join(', ')}.`));
  assert.match(result.stderr, /--force.*`cospan install --host agy --with-agy-rule`/u);
  assert.deepEqual(fs.readdirSync(skillsDir).sort(), skills);
  assert.deepEqual(readFiles(), before);

  const replaced = install(f, '--force', '--no-bin-link');
  assert.deepEqual(replaced.results[0].skills, ['cospan-codex', 'cospan-jobs']);
});

test(
  'ownership survives a missing rule and manifest metadata at the saved canonical path',
  noSymlinks,
  (t) => {
    const f = fixture(t);
    install(f, '--no-bin-link');
    const alias = path.join(f.dir, 'plugins-alias');
    fs.symlinkSync(path.dirname(f.pluginDir), alias, 'dir');
    const state = { ...readJson(f.stateFile), pluginDir: path.join(alias, 'cospan') };
    fs.writeFileSync(f.stateFile, JSON.stringify(state));
    fs.unlinkSync(f.rule);
    fs.writeFileSync(f.manifest, '{"name":"cospan"}');
    assert.equal(json(f.run('profile', '--show', '--json')).managed, true);
    assert.equal(json(f.run('profile', 'eco', '--json')).profile, 'eco');
    assert.equal(json(f.run('uninstall', '--json')).pluginRemoved, true);
  }
);

for (const component of ['.', 'skills', 'rules', 'rules/AGENTS.md', 'plugin.json']) {
  test(
    `install and profile reject a symlinked ${component} before changing config`,
    noSymlinks,
    (t) => {
      const f = fixture(t);
      install(f, '--no-bin-link');
      const config = fs.readFileSync(f.configFile, 'utf8');
      const state = fs.readFileSync(f.stateFile, 'utf8');
      const entry = path.join(f.pluginDir, component);
      const foreign = path.join(f.dir, 'foreign');
      const isDirectory = fs.statSync(entry).isDirectory();
      fs.renameSync(entry, foreign);
      fs.symlinkSync(foreign, entry, isDirectory ? 'dir' : 'file');

      const installResult = f.run('install', '--unrestricted', '--no-bin-link');
      const profileResult = f.run('profile', 'eco');
      for (const result of [installResult, profileResult]) {
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Refusing symlinked Antigravity plugin destination/u);
      }
      assert.equal(fs.readlinkSync(entry), foreign);
      assert.equal(fs.readFileSync(f.configFile, 'utf8'), config);
      assert.equal(fs.readFileSync(f.stateFile, 'utf8'), state);
      if (component === '.') {
        assert.equal(json(f.run('uninstall', '--json')).pluginRemoved, false);
        assert.ok(fs.existsSync(path.join(foreign, 'plugin.json')));
      }
    }
  );
}

test('install preserves a config symlink and changes only the Codex settings', noSymlinks, (t) => {
  const f = fixture(t);
  const dotfile = path.join(f.dir, 'dotfiles', 'cospan.json');
  const original = { permissions: 'restricted', defaults: { agy: { effort: 'low' } } };
  fs.mkdirSync(path.dirname(dotfile));
  fs.writeFileSync(dotfile, JSON.stringify(original));
  fs.mkdirSync(f.cospanHome);
  fs.symlinkSync(path.relative(f.cospanHome, dotfile), f.configFile);
  const report = install(f, '--unrestricted', '--no-bin-link', '--model-map', 'sol=my-fast');
  assert.equal(report.configFile.updated, true);
  assert.equal(fs.readlinkSync(f.configFile), path.relative(f.cospanHome, dotfile));
  assert.deepEqual(readJson(dotfile), {
    permissions: 'restricted',
    defaults: { ...original.defaults, codex: { permissions: 'unrestricted', disableNotify: true } },
    mappings: { codex: { sol: 'my-fast' } },
  });
});

test('install merges model shortcuts into the existing global config', (t) => {
  const f = fixture(t);
  const original = {
    permissions: 'restricted',
    defaults: { codex: { permissions: 'restricted', disableNotify: true } },
    mappings: { codex: { sol: 'old-fast', terra: 'other-model' }, agy: { neon: 'custom-neon' } },
  };
  fs.mkdirSync(f.cospanHome);
  fs.writeFileSync(f.configFile, JSON.stringify(original));
  const args = ['--model-map', ' sol = my-fast , astra = my-deep ', '--no-bin-link'];
  const report = install(f, ...args);
  assert.equal(report.configFile.updated, true);
  assert.equal(report.diagnostics.modelsCache.mappings.sol.slug, 'my-fast');
  assert.equal(report.diagnostics.modelsCache.mappings.astra.slug, 'my-deep');
  Object.assign(original.mappings.codex, { sol: 'my-fast', astra: 'my-deep' });
  assert.deepEqual(readJson(f.configFile), original);
  assert.equal(install(f, ...args).configFile.updated, false);
});

test('install validates --model-map before writing plugin or config files', (t) => {
  const f = fixture(t);
  for (const csv of ['', '=missing-key', 'fast=bad-key', 'sol=', 'sol=a b', 'sol=a\u007fb']) {
    const result = f.run('install', '--model-map', csv, '--no-bin-link');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid --model-map (key|slug)/u);
  }
  assert.equal(fs.existsSync(f.pluginDir), false);
  assert.equal(fs.existsSync(f.configFile), false);
});

test('a late bundle write failure leaves global config and install state absent', (t) => {
  const f = fixture(t);
  const result = f.local(
    [
      "import fs from 'node:fs';",
      "import { installAgyCodex } from './src/agy-codex/lifecycle.mjs';",
      'const write = fs.writeFileSync;',
      'fs.writeFileSync = (file, ...args) => {',
      "  if (String(file).endsWith('README.md')) throw new Error('bundle write failed');",
      '  return write(file, ...args);',
      '};',
      "installAgyCodex({ noBinLink: true, modelMap: 'sol=my-fast' });",
    ].join('\n')
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bundle write failed/u);
  assert.equal(fs.existsSync(f.configFile), false);
  assert.equal(fs.existsSync(f.stateFile), false);
});

test('global config replacement retries transient sharing violations', (t) => {
  const f = fixture(t);
  const attempts = json(
    f.local(
      [
        "import fs from 'node:fs';",
        "import { updateGlobalCodexSettings } from './src/runtime/targets/config.mjs';",
        'const rename = fs.renameSync;',
        'let attempts = 0;',
        'fs.renameSync = (source, target) => {',
        '  if (++attempts < 3) {',
        "    throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });",
        '  }',
        '  rename(source, target);',
        '};',
        "updateGlobalCodexSettings({ permissions: 'restricted', disableNotify: true });",
        'console.log(JSON.stringify(attempts));',
      ].join('\n')
    )
  );
  assert.equal(attempts, 3);
  assert.equal(readJson(f.configFile).defaults.codex.permissions, 'restricted');
  assert.deepEqual(fs.readdirSync(f.cospanHome), ['config.json']);
});

test('Cospan profile flag stays optional and packages the selected AGY rule', (t) => {
  const f = fixture(t);
  const args = ['install', '--host', 'agy', '--targets', 'codex', '--with-agy-rule', '--json'];
  const report = json(f.cospan(...args, '--profile=eco'));
  assert.equal(report.results[0].rule, f.rule);
  assert.equal(
    fs.readFileSync(f.rule, 'utf8'),
    renderCollaborationRule({
      profile: 'eco',
      permissions: 'unrestricted',
      platform: process.platform,
      cospanBin: COSPAN_BIN,
    })
  );
  assert.equal(readJson(f.manifest).displayName, 'Cospan');

  json(f.cospan(...args, '--profile=eco', '--restricted'));
  assert.match(fs.readFileSync(f.rule, 'utf8'), /profile: eco \| permissions: restricted/u);
  json(f.cospan(...args));
  assert.equal(
    fs.readFileSync(f.rule, 'utf8'),
    renderCollaborationRule({ platform: process.platform, cospanBin: COSPAN_BIN })
  );
  const wrongHost = f.cospan('install', '--host', 'codex', '--with-agy-rule', '--profile', 'eco');
  assert.equal(wrongHost.status, 1);
  assert.match(wrongHost.stderr, /requires --with-agy-rule and an Antigravity host/u);
});

test('show works before install and profile switches refuse missing plugins', (t) => {
  const f = fixture(t);
  const profile = json(f.run('profile', '--show', '--json'));
  assert.equal(profile.installed, false);
  assert.equal(profile.managed, false);
  assert.equal(profile.profile, null);
  assert.equal(profile.permissions, 'restricted');
  const change = f.run('profile', 'eco');
  assert.equal(change.status, 1);
  assert.match(change.stderr, /Run `agy-codex install` first/u);
  assert.equal(fs.existsSync(f.cospanHome), false);
});

test(
  'legacy shell installer forwards arguments and honors the skip-link environment flag',
  noSymlinks,
  (t) => {
    const f = fixture(t);
    const run = (...args) =>
      spawnSync('bash', [path.join(ROOT_DIR, 'scripts', 'install-my-agy.sh'), '--json', ...args], {
        ...f.spawnOpts,
        env: { ...f.env, COSPAN_SKIP_BIN_SYMLINK: '1' },
      });
    const report = json(run('--profile=eco'));
    assert.equal(report.state.profile, 'eco');
    assert.equal(report.state.withFlow, true);
    assert.equal(report.shims.skipped, true);
    assert.equal(fs.existsSync(f.binDir), false);
    assert.equal(json(run('--no-flow')).state.withFlow, false);
    const upstream = json(run('--targets=codex', '--no-flow'));
    assert.deepEqual(upstream.results[0].skills, ['cospan-codex', 'cospan-jobs']);
    assert.equal(readJson(f.manifest).displayName, 'Cospan');
  }
);

test('runtime passthrough and stats emit CLI-compatible output', (t) => {
  const f = fixture(t);
  const product = f.run('config', '--global', '--json');
  const upstream = f.cospan('config', '--global', '--json');
  assert.deepEqual(json(product), json(upstream));
  assert.equal(json(f.run('stats', '--all', '--json')).total_jobs, 0);
  const invalid = f.run('stats', '--days=-4');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive number/u);
});

test(
  'upgrade requires a clean checkout and reinstalls from it with saved options',
  noSymlinks,
  (t) => {
    const f = fixture(t);
    const repo = path.join(f.dir, 'checkout');
    const runtime = path.join(repo, 'src', 'agy-codex');
    const toolsDir = path.join(f.dir, 'tools');
    const log = path.join(f.dir, 'git.log');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(toolsDir);
    fs.writeFileSync(
      path.join(runtime, 'lifecycle.mjs'),
      'export const installAgyCodex = (options) => ({ refreshed: true, options });\n'
    );
    fs.writeFileSync(
      path.join(toolsDir, 'git'),
      [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >> "$AGY_CODEX_TEST_GIT_LOG"',
        'if [ "$1" = status ] && [ "$AGY_CODEX_TEST_DIRTY" = 1 ]; then echo "?? pending"; fi',
      ].join('\n') + '\n',
      { mode: 0o755 }
    );
    fs.mkdirSync(f.cospanHome);
    fs.writeFileSync(
      f.stateFile,
      JSON.stringify({
        profile: 'eco',
        withFlow: true,
        permissions: 'unrestricted',
        disableNotify: false,
        noBinLink: true,
        force: true,
      })
    );
    const run = (dirty) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          [
            "import { upgradeAgyCodex } from './src/agy-codex/lifecycle.mjs';",
            `console.log(JSON.stringify(upgradeAgyCodex({ repoRoot: ${JSON.stringify(repo)} })));`,
          ].join('\n'),
        ],
        {
          ...f.spawnOpts,
          cwd: ROOT_DIR,
          env: {
            ...f.env,
            PATH: toolsDir + path.delimiter + f.env.PATH,
            AGY_CODEX_TEST_GIT_LOG: log,
            AGY_CODEX_TEST_DIRTY: dirty,
          },
        }
      );
    assert.match(run('1').stderr, /checkout has local changes/u);
    assert.equal(fs.readFileSync(log, 'utf8'), 'status --porcelain\n');
    assert.deepEqual(json(run('0')), {
      refreshed: true,
      options: {
        profile: 'eco',
        withFlow: true,
        unrestricted: true,
        keepNotify: true,
        noBinLink: true,
      },
    });
    assert.equal(
      fs.readFileSync(log, 'utf8'),
      'status --porcelain\nstatus --porcelain\npull --ff-only\n'
    );
  }
);

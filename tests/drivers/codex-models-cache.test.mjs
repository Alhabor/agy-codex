import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { installAgyCodex, runAgyCodexDoctor } from '../../src/agy-codex/lifecycle.mjs';
import { inspectCodexModelsCache } from '../../src/agy-codex/diagnostics.mjs';
import { listTools } from '../../src/mcp/tools.mjs';
import { launchDetachedJob } from '../../src/runtime/jobs/worker.mjs';
import { codexDriver, resolveCodexModelAndEffort } from '../../src/runtime/drivers/codex.mjs';
import { readCodexModelsCache } from '../../src/runtime/targets/codex-models-cache.mjs';
import {
  BUILTIN_CONFIG,
  configCodexHome,
  getTargetEffortValues,
  loadEffectiveConfig,
  resolveJobModelAndEffort,
  resolveTargetRouting,
  TARGET_EFFORTS,
} from '../../src/runtime/targets/config.mjs';
import { COSPAN_BIN, FAKE_FILES, rmTree, runCospan } from '../helpers/windows.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-catalog-'));
  const home = path.join(root, 'codex');
  const globalDir = path.join(root, 'cospan');
  const workspace = path.join(root, 'workspace');
  const localDir = path.join(workspace, '.cospan');
  for (const dir of [home, globalDir, localDir]) fs.mkdirSync(dir, { recursive: true });
  const original = process.env;
  process.env = {
    ...original,
    CODEX_HOME: home,
    COSPAN_HOME: globalDir,
    COSPAN_CONFIG_DIR: globalDir,
    COSPAN_NO_UPDATE_CHECK: '1',
    CODEX_BIN: FAKE_FILES.codex,
  };
  delete process.env.COSPAN_CONFIG;
  delete process.env.OPENAI_API_KEY;
  delete process.env.CODEX_API_KEY;
  t.after(() => {
    process.env = original;
    rmTree(root);
  });

  const file = path.join(home, 'models_cache.json');
  return {
    file,
    home,
    workspace,
    globalConfig: path.join(globalDir, 'config.json'),
    workspaceConfig: path.join(localDir, 'config.json'),
    write: (models) => fs.writeFileSync(file, JSON.stringify({ models })),
    config: () => loadEffectiveConfig({ workspaceRoot: workspace }).config,
    run: (...args) => runCospan(args, { cwd: workspace, env: process.env }),
  };
}

const future = ['gpt-6.4-astra', 'gpt-6.3-sol', 'gpt-7-terra', 'gpt-6.5-luna'].map((slug) => ({
  slug,
  visibility: 'list',
  supported_in_api: true,
  upgrade: null,
}));

test('Codex tiers and defaults advance without changing built-ins or config files', (t) => {
  const f = fixture(t);
  f.write([
    ...future,
    { slug: 'gpt-10-astra', visibility: 'hide' },
    { slug: 'gpt-8-luna', supported_in_api: false },
    { slug: 'gpt-9-sol', upgrade: { model: 'gpt-6.3-sol' } },
    { slug: 'corp/gpt-8-terra' },
    { slug: 'gpt-7-terra-mini' },
    { slug: 'gpt-reserve' },
  ]);
  const expected = {
    ...BUILTIN_CONFIG.mappings.codex,
    astra: 'gpt-6.4-astra',
    sol: 'gpt-6.3-sol',
    terra: 'gpt-7-terra',
    luna: 'gpt-6.5-luna',
  };
  const config = f.config();
  assert.deepEqual(config.mappings.codex, expected);
  assert.equal(resolveCodexModelAndEffort({ config: {}, model: 'astra' }).model, expected.astra);
  for (const kind of ['ask', 'send']) {
    assert.equal(resolveCodexModelAndEffort({ kind, config }).model, expected.sol);
    assert.equal(resolveCodexModelAndEffort({ kind, model: 'sol', config }).model, expected.sol);
  }
  const result = f.run('config', '--json');
  assert.equal(result.code, 0, result.stderr);
  const { effective_config: effective } = JSON.parse(result.stdout);
  assert.deepEqual(effective.mappings.codex, expected);
  assert.equal(effective.defaults.codex.model, expected.sol);
  assert.equal(effective.defaults.codex.askModel, expected.sol);
  assert.equal(BUILTIN_CONFIG.defaults.codex.model, 'gpt-6.2-sol');
  assert.equal(BUILTIN_CONFIG.mappings.codex.astra, 'gpt-6.3-astra');
  assert.equal(fs.existsSync(f.globalConfig), false);
  assert.equal(fs.existsSync(f.workspaceConfig), false);
});

test('unqualified send and ask resolve saved shortcuts through the live catalog and pins', (t) => {
  const f = fixture(t);
  const defaults = { codex: { model: 'astra', askModel: 'astra' } };
  fs.writeFileSync(f.globalConfig, JSON.stringify({ defaults }));
  const verify = (slug) => {
    const config = f.config();
    assert.equal(config.defaults.codex.model, slug);
    assert.equal(config.defaults.codex.askModel, slug);
    for (const kind of ['send', 'ask']) {
      assert.equal(resolveCodexModelAndEffort({ kind, config }).model, slug);
      const flags = kind === 'send' ? ['--wait'] : [];
      const result = f.run(kind, '--to', 'codex', ...flags, '--prompt', 'verify routing');
      assert.equal(result.code, 0, result.stderr || result.stdout);
      assert.ok(result.stdout.includes(`codex_model=${slug}`), result.stdout);
    }
  };
  f.write([{ slug: 'gpt-6.3-astra' }]);
  verify('gpt-6.3-astra');
  f.write(future);
  verify('gpt-6.4-astra');
  const sparse = { defaults: { codex: { model: 'astra', askModel: 'sol' } } };
  const routing = resolveTargetRouting('codex', sparse);
  assert.equal(routing.defaults.model, 'gpt-6.4-astra');
  assert.equal(routing.defaults.askModel, 'gpt-6.3-sol');

  for (const [name, file] of Object.entries(FAKE_FILES)) {
    process.env[`${name.toUpperCase()}_BIN`] = file;
  }
  installAgyCodex({
    profile: 'astra',
    modelMap: 'astra=corp/astra',
    noBinLink: true,
    binDir: path.join(f.home, 'bin'),
    pluginsRoot: path.join(f.home, 'plugins'),
    homeDir: f.home,
  });
  verify('corp/astra');
  fs.writeFileSync(f.workspaceConfig, JSON.stringify({ mappings: { codex: { astra: 'auto' } } }));
  assert.equal(f.config().defaults.codex.model, 'gpt-6.4-astra');
});

test('Codex defaults resolve exactly one mapping even if the slug is also an alias', (t) => {
  const f = fixture(t);
  const sparse = {
    defaults: { codex: { model: 'astra', askModel: 'custom' } },
    mappings: { codex: { astra: 'corp/astra', custom: 'corp/ask', 'corp/astra': 'other' } },
  };
  fs.writeFileSync(f.globalConfig, JSON.stringify(sparse));
  const effective = f.config();
  assert.equal(effective.defaults.codex.model, 'corp/astra');
  assert.equal(effective.defaults.codex.askModel, 'corp/ask');
  for (const config of [sparse, effective]) {
    assert.equal(resolveCodexModelAndEffort({ config }).model, 'corp/astra');
    assert.equal(resolveCodexModelAndEffort({ config, kind: 'ask' }).model, 'corp/ask');
    assert.equal(resolveCodexModelAndEffort({ config, model: 'corp/astra' }).model, 'other');
  }
});

test('tiers rank numeric version components before priority and guard upgrade chains', (t) => {
  const f = fixture(t);
  const builtin = BUILTIN_CONFIG.mappings.codex;
  f.write([
    { slug: 'gpt-6.9-astra', priority: 1 },
    { slug: 'gpt-6.10.1-astra', priority: 2 },
    { slug: 'gpt-6.10.10-astra', priority: 3 },
    { slug: 'gpt-7.0-terra', priority: 2 },
    { slug: 'gpt-7-terra', priority: 1 },
    { slug: builtin.luna, upgrade: { model: 'gpt-7-moon' } },
    { slug: 'gpt-7-moon', upgrade: { model: 'gpt-8-moon' } },
    { slug: 'gpt-8-moon' },
    { slug: builtin.sol, upgrade: { model: 'gpt-7-sol' } },
    { slug: 'gpt-7-sol', upgrade: { model: builtin.sol } },
  ]);
  const { astra, terra, sol, luna } = f.config().mappings.codex;
  assert.equal(astra, 'gpt-6.10.10-astra');
  assert.equal(terra, 'gpt-7-terra');
  assert.equal(luna, 'gpt-8-moon');
  assert.equal(sol, builtin.sol);
});

test('workspace model pins override the live cache while auto follows it', (t) => {
  const f = fixture(t);
  f.write(future);
  const global = JSON.stringify({
    mappings: { codex: { astra: 'corp/deep', sol: 'corp/fast', terra: 'gpt-6.1-terra' } },
    defaults: { codex: { model: 'gpt-6.2-sol', askModel: 'corp/ask' } },
  });
  fs.writeFileSync(f.globalConfig, global);
  const pinned = f.config();
  assert.equal(pinned.mappings.codex.astra, 'corp/deep');
  assert.equal(pinned.mappings.codex.sol, 'corp/fast');
  assert.equal(pinned.defaults.codex.model, 'gpt-6.2-sol');
  assert.equal(pinned.defaults.codex.askModel, 'corp/ask');
  const local = JSON.stringify({
    mappings: { codex: { astra: 'gpt-6.2-astra', sol: 'auto' } },
    defaults: { codex: { model: 'auto', askModel: 'gpt-6.1-sol' } },
  });
  fs.writeFileSync(f.workspaceConfig, local);
  const result = f.run('config', '--json');
  assert.equal(result.code, 0, result.stderr);
  const { effective_config: config, stale_overrides: migrated } = JSON.parse(result.stdout);
  assert.deepEqual(config, f.config());
  assert.equal(config.mappings.codex.astra, 'gpt-6.2-astra');
  assert.equal(config.mappings.codex.sol, 'gpt-6.3-sol');
  assert.equal(config.mappings.codex.terra, 'gpt-6.1-terra');
  assert.equal(config.defaults.codex.model, 'gpt-6.3-sol');
  assert.equal(config.defaults.codex.askModel, 'gpt-6.1-sol');
  assert.deepEqual(migrated, []);
  assert.equal(fs.readFileSync(f.globalConfig, 'utf8'), global);
  assert.equal(fs.readFileSync(f.workspaceConfig, 'utf8'), local);
});

test('unmarked global legacy defaults migrate to the live cache without rewriting config', (t) => {
  const f = fixture(t);
  f.write(future);
  const global = JSON.stringify({
    mappings: { codex: { astra: 'gpt-6.2-astra' } },
    defaults: { codex: { askModel: 'gpt-6.1-sol' } },
  });
  fs.writeFileSync(f.globalConfig, global);
  const result = f.run('config', '--json');
  assert.equal(result.code, 0, result.stderr);
  const { effective_config: config, stale_overrides: migrated } = JSON.parse(result.stdout);
  assert.equal(config.mappings.codex.astra, 'gpt-6.4-astra');
  assert.equal(config.defaults.codex.askModel, 'gpt-6.3-sol');
  assert.deepEqual(
    migrated.map((item) => item.builtin_value),
    ['gpt-6.4-astra', 'gpt-6.3-sol']
  );
  assert.ok(migrated.every((item) => item.auto_migrated && item.scope === 'global'));
  assert.equal(fs.readFileSync(f.globalConfig, 'utf8'), global);
});

test('cache invalidates by home, mtime and size and fails open on unavailable data', (t) => {
  const f = fixture(t);
  const baseline = BUILTIN_CONFIG.mappings.codex;
  assert.deepEqual(f.config().mappings.codex, baseline);
  f.write([{ slug: 'gpt-7-sol' }]);
  const first = readCodexModelsCache();
  assert.equal(readCodexModelsCache(), first);
  assert.equal(f.config().mappings.codex.sol, 'gpt-7-sol');
  f.write([{ slug: 'gpt-8-sol' }]);
  fs.utimesSync(f.file, 1000, 1000);
  assert.equal(f.config().mappings.codex.sol, 'gpt-8-sol');
  f.write([{ slug: 'gpt-10-sol' }]);
  fs.utimesSync(f.file, 1000, 1000);
  assert.equal(f.config().mappings.codex.sol, 'gpt-10-sol');
  process.env.CODEX_HOME = path.dirname(f.globalConfig);
  assert.deepEqual(f.config().mappings.codex, baseline);
  process.env.CODEX_HOME = f.home;
  assert.equal(f.config().mappings.codex.sol, 'gpt-10-sol');
  for (const text of ['{', '{"models":{}}', '{"models":[null,{},{"slug":4}]}']) {
    fs.writeFileSync(f.file, text);
    assert.deepEqual(f.config().mappings.codex, baseline);
    assert.deepEqual(getTargetEffortValues('codex'), TARGET_EFFORTS.codex.values);
  }
  fs.unlinkSync(f.file);
  fs.mkdirSync(f.file);
  assert.deepEqual(f.config().mappings.codex, baseline);
});

test('CLI and driver use clean future Codex efforts from strings and objects', (t) => {
  const f = fixture(t);
  f.write([
    { slug: 'gpt-7-sol', supported_reasoning_levels: ['high', { effort: 'superdeep' }] },
    {
      slug: 'gpt-7-astra',
      supported_reasoning_levels: [
        'superdeep',
        'deep-2',
        'invalid value',
        'Bad',
        '_bad',
        '--flag',
        null,
        { effort: 42 },
      ],
    },
  ]);
  assert.deepEqual(getTargetEffortValues('codex'), [
    ...TARGET_EFFORTS.codex.values,
    'superdeep',
    'deep-2',
  ]);
  assert.deepEqual(getTargetEffortValues('claude'), TARGET_EFFORTS.claude.values);
  assert.equal(resolveCodexModelAndEffort({ model: 'astra', effort: 'deep-2' }).effort, 'deep-2');
  assert.throws(
    () => resolveCodexModelAndEffort({ effort: 'deep-2' }),
    /invalid --effort "deep-2" for gpt-7-sol .*high\|superdeep/u
  );
  const custom = resolveCodexModelAndEffort({ model: 'corp/fast', effort: 'deep-2' });
  assert.equal(custom.effort, 'deep-2');
  assert.throws(() => resolveCodexModelAndEffort({ effort: 'unknown' }), /invalid --effort/u);
  assert.match(f.run('--help').stdout, /codex: .*persistent\|superdeep\|deep-2/u);
  const ask = (effort) => f.run('ask', '--to', 'codex', '--effort', effort, '--prompt', 'test');
  const result = ask('superdeep');
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /codex_model=gpt-7-sol/u);
  assert.match(result.stdout, /model_reasoning_effort="superdeep"/u);
  const invalid = ask('unknown');
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /invalid --effort/u);
  f.write([]);
  assert.throws(() => resolveCodexModelAndEffort({ effort: 'superdeep' }), /invalid --effort/u);
});

for (const size of [0, 2 * 1024 * 1024 + 1]) {
  test(`runtime and MCP refresh equal-stat catalogs with ${size} padding bytes`, async (t) => {
    const f = fixture(t);
    const write = (version, file = f.file) => {
      const slug = `gpt-${version}-astra`;
      const models = [{ slug, supported_reasoning_levels: [`level-${version}`] }];
      fs.writeFileSync(file, JSON.stringify({ models, padding: ' '.repeat(size) }));
      fs.utimesSync(file, 1700, 1700);
    };
    const check = async (version) => {
      assert.equal(f.config().mappings.codex.astra, `gpt-${version}-astra`);
      const tools = await listTools(COSPAN_BIN);
      const send = tools.find((tool) => tool.name === 'cospan_send');
      const levels = send.inputSchema.properties.effort.enum;
      assert.deepEqual(
        levels.filter((name) => name.startsWith('level-')),
        [`level-${version}`]
      );
    };
    write(7);
    await check(7);
    const file = path.join(f.home, 'replacement.json');
    write(8, file);
    fs.renameSync(file, f.file);
    await check(8);
    // Simulate in-place writes on a filesystem where timestamps have not ticked.
    const stat = fs.statSync;
    const same = stat(f.file, { bigint: true });
    t.mock.method(fs, 'statSync', (name, opts) =>
      name === f.file && opts?.bigint ? same : stat(name, opts)
    );
    write(9);
    await check(9);
  });
}

test('only listed subscription models can bypass the API eligibility flag', (t) => {
  const f = fixture(t);
  f.write([
    { slug: 'gpt-7-sol' },
    { slug: 'gpt-8-sol', visibility: 'list', supported_in_api: false },
    { slug: 'gpt-9-sol', visibility: 'none' },
    { slug: 'gpt-10-sol', visibility: 'hide' },
    { slug: 'gpt-11-sol', visibility: null },
  ]);
  const sol = () => f.config().mappings.codex.sol;
  const auth = (value) => fs.writeFileSync(path.join(f.home, 'auth.json'), JSON.stringify(value));
  assert.equal(sol(), 'gpt-8-sol');
  process.env.CODEX_API_KEY = 'test-only';
  assert.equal(sol(), 'gpt-7-sol');
  delete process.env.CODEX_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  assert.equal(sol(), 'gpt-7-sol');
  auth({ auth_mode: 'chatgpt', tokens: { access_token: 'subscription-test' } });
  assert.equal(sol(), 'gpt-8-sol');
  auth({ tokens: { refresh_token: 'subscription-test' } });
  assert.equal(sol(), 'gpt-8-sol');
  delete process.env.OPENAI_API_KEY;
  auth({ auth_mode: 'apikey' });
  assert.equal(sol(), 'gpt-7-sol');
  auth({ OPENAI_API_KEY: 'test-only' });
  assert.equal(sol(), 'gpt-7-sol');
});

test('a missing built-in follows renamed tiers via mixed upgrade chains, never cycles', (t) => {
  const f = fixture(t);
  f.write([
    { slug: 'gpt-7-luna', upgrade: 'gpt-8-moon' },
    { slug: 'gpt-8-moon', upgrade: { model: 'gpt-9-moon' } },
    { slug: 'gpt-9-moon', visibility: 'list' },
    { slug: 'gpt-7-astra', upgrade: 'gpt-8-sun' },
    { slug: 'gpt-8-sun', upgrade: 'gpt-7-astra' },
    { slug: 'gpt-7-terra', upgrade: { model: 'gpt-8-earth' } },
    { slug: 'gpt-8-earth', visibility: 'hide' },
  ]);
  const { luna, astra, terra } = f.config().mappings.codex;
  assert.equal(luna, 'gpt-9-moon');
  assert.equal(astra, BUILTIN_CONFIG.mappings.codex.astra);
  assert.equal(terra, BUILTIN_CONFIG.mappings.codex.terra);
  f.write([{ slug: 'gpt-7-luna', upgrade: 'gpt-8-moon' }, { slug: 'gpt-8-moon' }]);
  assert.equal(f.config().mappings.codex.luna, 'gpt-8-moon');
});

test('effective config keeps its ambient catalog and auth after the environment changes', (t) => {
  const f = fixture(t);
  const model = 'gpt-7-sol';
  const effort = 'first-only';
  f.write([
    { slug: model, supported_reasoning_levels: [effort] },
    { slug: 'gpt-8-sol', visibility: 'list', supported_in_api: false },
  ]);
  process.env.CODEX_HOME = path.relative(process.cwd(), f.home);
  process.env.CODEX_API_KEY = 'test-key';
  const config = f.config();
  process.env.CODEX_HOME = f.workspace;
  delete process.env.CODEX_API_KEY;
  fs.writeFileSync(
    path.join(f.workspace, 'models_cache.json'),
    JSON.stringify({
      models: [{ slug: model, supported_reasoning_levels: ['second-only'] }],
    })
  );
  assert.equal(configCodexHome(config), f.home);
  assert.deepEqual(resolveCodexModelAndEffort({ config, effort }), { model, effort });
  assert.throws(() => resolveCodexModelAndEffort({ config, effort: 'second-only' }), /invalid/u);
  const report = inspectCodexModelsCache({ config });
  assert.equal(report.apiKeyMode, true);
  assert.equal(report.mappings.sol.slug, model);
  assert.doesNotMatch(JSON.stringify([config, report]), /test-key/u);
});

test('effort-only resume validates the original model even if its slug becomes a shortcut', (t) => {
  const f = fixture(t);
  const model = 'gpt-6.2-astra';
  const next = 'gpt-7-astra';
  f.write([
    { slug: model, supported_reasoning_levels: ['medium'] },
    { slug: next, supported_reasoning_levels: ['persistent'] },
  ]);
  fs.writeFileSync(f.workspaceConfig, JSON.stringify({ mappings: { codex: { [model]: next } } }));
  const config = f.config();
  const prior = { model, effort: 'low' };
  const resume = (effort) =>
    resolveJobModelAndEffort({ driver: codexDriver, config, prior, effort });
  assert.equal(resolveCodexModelAndEffort({ config, model, effort: 'persistent' }).model, next);
  assert.deepEqual(resume('medium'), { model, effort: 'medium' });
  assert.throws(() => resume('persistent'), /for gpt-6\.2-astra \(expected medium\)/u);
});

test('alternate Codex home controls config, validation, doctor and workers', async (t) => {
  const f = fixture(t);
  f.write([{ slug: 'gpt-7-sol', supported_reasoning_levels: ['ambient'] }]);
  const codexHome = path.join(f.home, 'alternate');
  fs.mkdirSync(codexHome);
  const model = 'gpt-8-sol';
  const effort = 'alternate-only';
  const models = [{ slug: model, supported_reasoning_levels: ['low', effort] }];
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models }));
  fs.writeFileSync(f.globalConfig, JSON.stringify({ defaults: { codex: { effort } } }));
  const { config } = loadEffectiveConfig({ codexHome, workspaceRoot: f.workspace });
  assert.deepEqual(resolveCodexModelAndEffort({ config }), { model, effort });
  assert.equal(inspectCodexModelsCache({ config }).mappings.sol.slug, model);
  assert.throws(
    () => resolveCodexModelAndEffort({ config, effort: 'ambient' }),
    /invalid --effort/u
  );
  assert.deepEqual(resolveCodexModelAndEffort({ codexHome, config: {}, effort }), {
    model,
    effort,
  });
  const doctor = await runAgyCodexDoctor({ codexHome, homeDir: f.home, offline: true });
  assert.equal(doctor.globalConfig.model, model);
  assert.equal(doctor.effectiveConfig.effort, effort);
  assert.equal(doctor.modelsCache.mappings.sol.slug, model);

  models.push({ slug: 'gpt-9-sol', visibility: 'list', supported_in_api: false });
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models }));
  assert.equal(inspectCodexModelsCache({ codexHome }).mappings.sol.slug, 'gpt-9-sol');
  // Verify the child environment, not just the launch record.
  const fake = path.join(f.home, 'check-home.mjs');
  fs.writeFileSync(
    fake,
    [
      '#!/usr/bin/env node',
      `if (process.env.CODEX_HOME !== ${JSON.stringify(codexHome)}) process.exit(83);`,
      "if (process.env.CODEX_API_KEY !== 'child-only') process.exit(84);",
      `await import(${JSON.stringify(pathToFileURL(FAKE_FILES.codex).href)});`,
    ].join('\n'),
    { mode: 0o755 }
  );
  process.env.CODEX_BIN = fake;
  const job = launchDetachedJob({
    target: 'codex',
    cwd: f.workspace,
    prompt: 'verify',
    timeout: '30s',
    readonly: true,
    env: { CODEX_HOME: codexHome, CODEX_API_KEY: 'child-only' },
    effort,
  });
  const result = f.run('wait', job.id, '--timeout', '15s');
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.equal(process.env.CODEX_API_KEY, undefined);
  assert.doesNotMatch(fs.readFileSync(job.spec_file, 'utf8'), /child-only/u);
  assert.equal(job.model, model);
  assert.equal(job.effort, effort);
  assert.match(result.stdout, /codex_model=gpt-8-sol/u);
  assert.match(result.stdout, /model_reasoning_effort="alternate-only"/u);
});

test('explicit incompatible effort fails while an incompatible inherited default warns', (t) => {
  const f = fixture(t);
  f.write([{ slug: 'gpt-7-sol', supported_reasoning_levels: [{ effort: 'low' }] }]);
  const error = f.run('ask', '--to', 'codex', '--effort', 'persistent', '--prompt', 'test');
  assert.notEqual(error.code, 0);
  assert.match(error.stderr, /invalid --effort "persistent" for gpt-7-sol \(expected low\)/u);
  const writes = t.mock.method(process.stderr, 'write', () => true);
  assert.equal(resolveCodexModelAndEffort({ config: {} }).effort, 'high');
  assert.match(writes.mock.calls[0].arguments[0], /warning: .*"high" for gpt-7-sol/u);
  assert.equal(
    resolveCodexModelAndEffort({ model: 'private', effort: 'persistent' }).effort,
    'persistent'
  );
});

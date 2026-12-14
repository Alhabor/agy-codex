import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  inspectCodexConfigToml,
  inspectCodexModelsCache,
  scanAgyConflicts,
} from '../../src/agy-codex/diagnostics.mjs';
import { rmTree } from '../helpers/windows.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-diagnostics-'));
  t.after(() => rmTree(dir));
  return dir;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test('cached model levels diagnose resolved effort fields and missing Astra tiers', (t) => {
  const codexHome = tempDir(t);
  const models = [
    { slug: 'corp/build', supported_reasoning_levels: ['medium'] },
    { slug: 'corp/ask', supported_reasoning_levels: ['high'] },
  ];
  write(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models }));
  const config = {
    mappings: { codex: { astra: 'corp/build' } },
    defaults: { codex: { model: 'astra', effort: 'max', askModel: 'corp/ask', askEffort: 'low' } },
  };
  const { warnings } = inspectCodexModelsCache({ codexHome, config, profile: 'astra' });
  assert.match(warnings[0], /defaults.codex.effort.*max.*corp\/build.*medium/u);
  assert.match(warnings[1], /defaults.codex.askEffort.*low.*corp\/ask.*high/u);
  assert.match(warnings[2], /high → medium.*ultra → medium.*agy-codex profile astra/u);
  models[0].supported_reasoning_levels = ['persistent'];
  write(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models }));
  const unsupported = inspectCodexModelsCache({ codexHome, config, profile: 'astra' });
  assert.match(unsupported.warnings.at(-1), /only advertises persistent.*--model-map astra/u);
});

test('model cache reports mapped slugs and warns only for missing profile models', (t) => {
  const codexHome = tempDir(t);
  const config = { mappings: { codex: { sol: 'custom-sol', astra: 'custom-astra' } } };
  const opts = { codexHome, config };
  const file = path.join(codexHome, 'models_cache.json');
  const absent = inspectCodexModelsCache(opts);
  assert.equal(absent.exists, false);
  assert.equal(absent.mappings.sol.available, null);
  assert.deepEqual(absent.warnings, []);

  write(file, JSON.stringify({ models: [{ id: 'custom-sol', visibility: 'list' }, null] }));
  const balanced = inspectCodexModelsCache(opts);
  assert.equal(balanced.readable, true);
  assert.deepEqual(balanced.models, [{ slug: 'custom-sol', visibility: 'list' }]);
  assert.equal(balanced.mappings.astra.available, false);
  assert.match(
    balanced.warnings[0],
    /custom-astra.*agy-codex install --model-map astra=<slug>.*agy-codex profile eco/u
  );
  assert.deepEqual(inspectCodexModelsCache({ ...opts, profile: 'eco' }).warnings, []);
  assert.equal(inspectCodexModelsCache({ ...opts, profile: 'thorough' }).warnings.length, 1);

  write(file, JSON.stringify({ models: [{ slug: 'custom-astra', visibility: 'hide' }] }));
  const thorough = inspectCodexModelsCache({ ...opts, profile: 'thorough' });
  assert.equal(thorough.mappings.astra.available, true);
  assert.match(thorough.warnings[0], /custom-sol.*agy-codex install --model-map sol=<slug>/u);

  write(file, '{invalid');
  assert.match(inspectCodexModelsCache(opts).warnings[0], /Could not parse/u);
});

test('Codex TOML scanner reads top-level settings and ignores section overrides', (t) => {
  const codexHome = tempDir(t);
  const file = path.join(codexHome, 'config.toml');
  assert.equal(inspectCodexConfigToml({ codexHome }).exists, false);
  const content = [
    '# model = "comment"',
    'model = "some-model#stable" # trailing comment',
    'model_provider = "OPENAI"',
    "model_reasoning_effort = 'medium'",
    '"default_subagent_model" = "subagent"',
    'developer_instructions = """',
    '[section in literal text]',
    'model = "ignored inside string"',
    '"""',
    'notify = [',
    '  "notify_program",',
    ']',
    'disable_response_storage = false',
    '[[profiles]]',
    'model = "ignored"',
    'model_provider = "also-ignored"',
  ].join('\r\n');
  write(file, content);
  const report = inspectCodexConfigToml({ codexHome });
  assert.equal(report.model, 'some-model#stable');
  assert.equal(report.model_provider, 'OPENAI');
  assert.equal(report.model_reasoning_effort, 'medium');
  assert.equal(report.default_subagent_model, 'subagent');
  assert.equal(report.notifyConfigured, true);
  assert.equal(report.deprecatedDisableResponseStorage, true);
  assert.match(report.warnings[0], /Deprecated.*disable_response_storage/u);
  assert.equal(report.warnings.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), content);

  write(file, '# notify = []\n[profiles.default]\nnotify = []\ndisable_response_storage = true\n');
  assert.equal(inspectCodexConfigToml({ codexHome }).notifyConfigured, false);
  assert.deepEqual(inspectCodexConfigToml({ codexHome }).warnings, []);
});

test('escaped multiline quotes cannot hide later top-level values or fake an agents table', (t) => {
  const codexHome = tempDir(t);
  const file = path.join(codexHome, 'config.toml');
  write(
    file,
    [
      String.raw`model = "contains\"quote"`,
      'default_subagent_model = "legacy"',
      'developer_instructions = """',
      String.raw`Escaped \"\"\" and adjacent quotes ""\""`,
      '[agents]',
      'default_subagent_model = "fake-agents"',
      '"""',
      'model_reasoning_effort = "medium"',
      '[agents] # effective agent defaults',
      'default_subagent_model = "actual-agents"',
      'model = "nested-ignored"',
      'notify = []',
      'disable_response_storage = true',
      '[agents.other]',
      'default_subagent_model = "ignored"',
    ].join('\n')
  );
  const report = inspectCodexConfigToml({ codexHome });
  assert.equal(report.model, 'contains"quote');
  assert.equal(report.model_reasoning_effort, 'medium');
  assert.equal(report.default_subagent_model, 'actual-agents');
  assert.equal(report.notifyConfigured, false);
  assert.equal(report.deprecatedDisableResponseStorage, false);
});

function writeSubagentModels(codexHome, model, subagent, { top = '', agents = '' } = {}) {
  write(
    path.join(codexHome, 'config.toml'),
    `model = "${model}"\n${top}\n[agents]\ndefault_subagent_model = "${subagent}"\n${agents}\n`
  );
}

function writeModelCache(codexHome, entries) {
  write(
    path.join(codexHome, 'models_cache.json'),
    JSON.stringify({
      models: entries.map((entry) => (typeof entry === 'string' ? { slug: entry } : entry)),
    })
  );
}

test('subagent model drift lists cached alternatives when the newer tier is missing', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-6.3-astra', 'gpt-6.2-sol');
  writeModelCache(codexHome, [
    'gpt-6.3-astra',
    'gpt-6.3-terra',
    'gpt-6.2-sol',
    'corp/gpt-6.3-sol',
    { slug: 'gpt-6.3-sol', visibility: 'hide' },
  ]);
  const { subagentModelDrift: drift, warnings, notes } = inspectCodexConfigToml({ codexHome });
  assert.equal(drift.code, 'subagent-model-version-drift');
  assert.equal(drift.severity, 'info');
  assert.equal(drift.actionable, false);
  assert.equal(drift.model, 'gpt-6.3-astra');
  assert.equal(drift.default_subagent_model, 'gpt-6.2-sol');
  assert.equal(drift.same_tier_target, 'gpt-6.3-sol');
  assert.equal(drift.same_tier_available, false);
  assert.deepEqual(drift.available_models, ['gpt-6.3-astra', 'gpt-6.3-terra']);
  assert.deepEqual(warnings, []);
  assert.deepEqual(notes, [drift.message]);
  assert.match(drift.message, /gpt-6\.3-sol is not yet available in models_cache\.json/u);
  assert.match(drift.message, /gpt-6\.3-astra, gpt-6\.3-terra\) at low or medium effort/u);
  assert.match(drift.message, /keep gpt-6\.2-sol until gpt-6\.3-sol is available/u);
});

test('subagent model drift recommends a cached same-tier upgrade', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-6.3-astra', 'gpt-6.2-sol');
  writeModelCache(codexHome, ['gpt-6.3-astra', 'gpt-6.3-sol', 'gpt-6.2-sol']);
  const {
    subagentModelDrift: drift,
    modelAdvisories,
    warnings,
  } = inspectCodexConfigToml({ codexHome });
  assert.equal(drift.same_tier_target, 'gpt-6.3-sol');
  assert.equal(drift.same_tier_available, true);
  assert.deepEqual(warnings, [drift.message]);
  assert.match(drift.message, /Set \[agents\]\.default_subagent_model to "gpt-6\.3-sol"/u);
  assert.equal(modelAdvisories.length, 1);
  assert.equal(modelAdvisories[0].code, 'codex-model-newer-version');
  assert.equal(modelAdvisories[0].message, drift.message);
});

test('model advisories identify newer active same-tier models without subagent drift', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-6.4-astra', 'gpt-6.4-sol');
  writeModelCache(codexHome, [
    'gpt-6.4.1-astra',
    'gpt-7-sol',
    { slug: 'gpt-9-astra', supported_in_api: false },
    { slug: 'gpt-10-astra', visibility: 'hide' },
    { slug: 'gpt-11-sol', upgrade: { model: 'gpt-7-sol' } },
  ]);

  const cache = inspectCodexModelsCache({ codexHome });
  assert.equal(cache.mappings.astra.slug, 'gpt-6.4.1-astra');
  assert.equal(cache.mappings.sol.slug, 'gpt-7-sol');
  const report = inspectCodexConfigToml({ codexHome, modelsCache: cache });
  assert.equal(report.subagentModelDrift, undefined);
  assert.deepEqual(
    report.modelAdvisories.map(({ code, field, target }) => [code, field, target]),
    [
      ['codex-model-newer-version', 'model', 'gpt-6.4.1-astra'],
      ['codex-model-newer-version', '[agents].default_subagent_model', 'gpt-7-sol'],
    ]
  );
  assert.deepEqual(
    report.warnings,
    report.modelAdvisories.map(({ message }) => message)
  );
});

test('official retirement advice takes precedence over newer model advice for each field', (t) => {
  const codexHome = tempDir(t);
  const retirement = '2027-01-31T00:00:00Z';
  writeSubagentModels(codexHome, 'gpt-7-astra', 'gpt-6.4-sol');
  writeModelCache(codexHome, [
    { slug: 'gpt-7-astra', upgrade: { model: 'gpt-7.1-astra', retirement_at: retirement } },
    { slug: 'gpt-6.4-sol', upgrade: { model: 'gpt-6.5-sol' } },
    'gpt-7.1-astra',
    'gpt-7-sol',
    'gpt-6.5-sol',
    'gpt-8-astra',
  ]);

  const report = inspectCodexConfigToml({ codexHome });
  assert.deepEqual(
    report.modelAdvisories.map(({ code, field, target }) => [code, field, target]),
    [
      ['codex-model-retirement', 'model', 'gpt-7.1-astra'],
      ['codex-model-retirement', '[agents].default_subagent_model', 'gpt-6.5-sol'],
    ]
  );
  assert.equal(report.modelAdvisories[0].retirement_at, retirement);
  assert.ok(report.warnings[0].includes(retirement));
  assert.match(report.warnings[1], /version drift.*is retiring.*"gpt-6\.5-sol"/u);
  assert.equal(report.subagentModelDrift.same_tier_target, 'gpt-7-sol');
  assert.deepEqual(
    report.warnings,
    report.modelAdvisories.map(({ message }) => message)
  );
});

test('subagent model drift distinguishes an unavailable cache from an absent model', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-6.10-astra', 'gpt-6.9-sol');
  const { subagentModelDrift: drift } = inspectCodexConfigToml({ codexHome });
  assert.equal(drift.same_tier_target, 'gpt-6.10-sol');
  assert.equal(drift.same_tier_available, null);
  assert.match(drift.message, /Could not verify.*models_cache\.json is unavailable/u);
});

test('subagent drift skips equal or newer generations, custom slugs and disabled agents', (t) => {
  const codexHome = tempDir(t);
  const cases = [
    ['gpt-6.3-astra', 'gpt-6.3-astra'],
    ['gpt-6.2-astra', 'gpt-6.2-sol'],
    ['gpt-6-astra', 'gpt-6.0-sol'],
    ['gpt-6.2-astra', 'gpt-6.3-sol'],
    ['corp-astra', 'gpt-6.2-sol'],
    ['gpt-6.3-astra', 'corp-sol'],
    ['openai/gpt-6.3-astra', 'gpt-6.2-sol'],
    ['gpt-6.3-astra', 'corp/gpt-6.2-sol'],
    ['gpt-6.3-astra', 'gpt-6.2-sol', { top: 'model_provider = "corp"' }],
    ['gpt-6.3-astra', 'gpt-6.2-sol', { agents: 'enabled = false # disabled' }],
  ];
  for (const [model, subagent, options] of cases) {
    writeSubagentModels(codexHome, model, subagent, options);
    const report = inspectCodexConfigToml({ codexHome });
    assert.equal(report.subagentModelDrift, undefined, `${model} vs ${subagent}`);
    assert.equal(
      report.warnings.some((warning) => warning.includes('version drift')),
      false
    );
  }
});

test('Antigravity conflict detection leaves router files untouched', (t) => {
  const homeDir = tempDir(t);
  const gemini = path.join(homeDir, '.gemini', 'config');
  const geminiSkill = path.join(gemini, 'skills', 'orchestration');
  const agentsSkill = path.join(homeDir, '.agents', 'skills', 'orchestration');
  const fixtures = [
    [path.join(geminiSkill, 'SKILL.md'), '# Orca'],
    [path.join(agentsSkill, 'SKILL.md'), '# Shared orchestration'],
    [path.join(gemini, 'hooks.json'), '{"hooks":["orca-status"]}'],
    [path.join(gemini, 'mcp_config.json'), '{"mcpServers":{"openai-CodEx":{"command":"agent"}}}'],
  ];
  assert.deepEqual(scanAgyConflicts({ homeDir }), []);
  for (const [file, content] of fixtures) write(file, content);
  assert.deepEqual(
    scanAgyConflicts({ homeDir }).map(({ code, path }) => [code, path]),
    [
      ['orchestration-skill', geminiSkill],
      ['orchestration-skill', agentsSkill],
      ['orca-status-hook', fixtures[2][0]],
      ['codex-mcp-server', fixtures[3][0]],
    ]
  );
  for (const [file, original] of fixtures) assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('doctor and routing agree on terminal upgrade targets and reject cyclic advice', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-7-luna', 'gpt-7-sol');
  writeModelCache(codexHome, [
    { slug: 'gpt-7-luna', upgrade: 'gpt-8-moon' },
    { slug: 'gpt-8-moon', upgrade: { model: 'gpt-9-moon' } },
    'gpt-9-moon',
    { slug: 'gpt-7-sol', upgrade: { model: 'gpt-8-sol' } },
    { slug: 'gpt-8-sol', upgrade: 'gpt-7-sol' },
    { slug: 'gpt-99-luna', upgrade: { unknown: 'not-a-destination' } },
  ]);
  const modelsCache = inspectCodexModelsCache({ codexHome });
  assert.equal(modelsCache.mappings.luna.slug, 'gpt-9-moon');
  const report = inspectCodexConfigToml({ modelsCache });
  const [main, subagent] = report.modelAdvisories;
  assert.equal(main.target, 'gpt-9-moon');
  assert.match(main.message, /Set model to "gpt-9-moon"/u);
  assert.equal(subagent.target, null);
  assert.match(subagent.message, /no active destination/u);
  assert.doesNotMatch(subagent.message, /Set \[agents\]/u);
  assert.equal(report.warnings.length, 2);
});

test('doctor limits same-tier and subagent advice to models eligible for current auth', (t) => {
  const codexHome = tempDir(t);
  writeSubagentModels(codexHome, 'gpt-7-astra', 'gpt-6-sol');
  writeModelCache(codexHome, [
    'gpt-7-astra',
    'gpt-6-sol',
    { slug: 'gpt-7-sol', visibility: 'list', supported_in_api: false },
    { slug: 'gpt-8-astra', visibility: 'list', supported_in_api: false },
    { slug: 'gpt-9-astra', visibility: 'none' },
  ]);
  const auth = path.join(codexHome, 'auth.json');
  write(auth, JSON.stringify({ auth_mode: 'apikey' }));
  const api = inspectCodexConfigToml({ codexHome });
  assert.equal(api.modelAdvisories, undefined);
  assert.equal(api.subagentModelDrift.same_tier_available, false);
  write(auth, JSON.stringify({ tokens: { access_token: 'test-subscription' } }));
  const subscription = inspectCodexConfigToml({ codexHome });
  assert.equal(subscription.subagentModelDrift.same_tier_available, true);
  assert.deepEqual(
    subscription.modelAdvisories.map((item) => item.target),
    ['gpt-8-astra', 'gpt-7-sol']
  );
  assert.ok(!JSON.stringify(subscription).includes('test-subscription'));
  const env = { CODEX_HOME: codexHome, CODEX_API_KEY: 'test-override' };
  const modelsCache = inspectCodexModelsCache({ env });
  const override = inspectCodexConfigToml({ modelsCache });
  assert.equal(override.modelAdvisories, undefined);
  assert.equal(override.subagentModelDrift.same_tier_available, false);
  assert.equal(modelsCache.mappings.sol.slug, 'gpt-6-sol');
  assert.doesNotMatch(JSON.stringify([modelsCache, override]), /test-override/u);
});

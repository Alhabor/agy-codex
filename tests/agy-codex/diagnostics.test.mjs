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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectCodexConfigToml } from '../../src/agy-codex/diagnostics.mjs';
import { rmTree } from '../helpers/windows.mjs';

function inspect(t, lines) {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-agents-toml-'));
  t.after(() => rmTree(codexHome));
  fs.writeFileSync(path.join(codexHome, 'config.toml'), lines.join('\n'));
  const modelsCache = {
    readable: true,
    models: [
      { slug: 'gpt-6.3-astra', visibility: 'list' },
      { slug: 'gpt-6.3-sol', visibility: 'list' },
    ],
  };
  return inspectCodexConfigToml({ codexHome, modelsCache });
}

test('top-level TOML dotted agent keys expose models and trigger drift diagnostics', (t) => {
  const report = inspect(t, [
    'model = "gpt-6.3-astra"',
    'default_subagent_model = "legacy"',
    String.raw`"\u0061gents" . 'default_subagent_model' = "gpt-6.2-sol" # effective`,
    "agents . default_subagent_reasoning_effort = 'medium'",
    '[profiles.custom]',
    'agents.enabled = false',
    'agents.default_subagent_model = "ignored"',
  ]);
  assert.equal(report.agentsEnabled, true);
  assert.equal(report.default_subagent_model, 'gpt-6.2-sol');
  assert.equal(report.default_subagent_reasoning_effort, 'medium');
  assert.equal(report.subagentModelDrift.same_tier_target, 'gpt-6.3-sol');
});

test('a top-level dotted agents.enabled boolean suppresses subagent diagnostics', (t) => {
  const report = inspect(t, [
    'model = "gpt-6.3-astra"',
    'agents.default_subagent_model = "gpt-6.2-sol"',
    "agents.'enabled' = false # explicitly disabled",
  ]);
  assert.equal(report.agentsEnabled, false);
  assert.equal(report.default_subagent_model, 'gpt-6.2-sol');
  assert.equal(report.subagentModelDrift, undefined);
  assert.equal(report.modelAdvisories, undefined);
});

test('inline agents tables parse fields across quoted commas and nested values', (t) => {
  const report = inspect(t, [
    String.raw`model = "gpt-\u0036.3-astra"`,
    '"agents.enabled" = false # literally a top-level key containing a dot',
    'agents = { description = "ignore , enabled = false} #", other = { enabled = false },',
    '  defaults = ["ignored", "#,"], # comment inside a multiline inline table',
    '  default_subagent_model = "gpt-6.2-sol", "default_subagent_reasoning_effort" = "high" }',
  ]);
  assert.equal(report.agentsEnabled, true);
  assert.equal(report.default_subagent_model, 'gpt-6.2-sol');
  assert.equal(report.default_subagent_reasoning_effort, 'high');
  assert.equal(report.subagentModelDrift.same_tier_target, 'gpt-6.3-sol');
});

test('inline agents.enabled false suppresses drift after a multiline string', (t) => {
  const report = inspect(t, [
    'model = "gpt-6.3-astra"',
    'developer_instructions = """',
    String.raw`Escaped quotes \"\"\" and [agents]`,
    'agents.enabled = true',
    '"""',
    'agents = { default_subagent_model = "gpt-6.2-sol", "enabled" = false } # disabled',
  ]);
  assert.equal(report.agentsEnabled, false);
  assert.equal(report.default_subagent_model, 'gpt-6.2-sol');
  assert.equal(report.subagentModelDrift, undefined);
  assert.equal(report.modelAdvisories, undefined);
});

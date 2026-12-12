import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderCollaborationRule } from '../../src/agy-codex/rule-profiles.mjs';
import { collectCodexStats } from '../../src/agy-codex/stats.mjs';
import { buildChildEnv, FAKE_FILES, rmTree } from '../helpers/windows.mjs';

function fixture(t, overrides) {
  const cospanHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-stats-coaching-'));
  t.after(() => rmTree(cospanHome));
  const trajectory = path.join(cospanHome, 'trajectories', 'test');
  fs.mkdirSync(trajectory, { recursive: true });
  const jobs = overrides.map((options, i) => ({
    id: String(i),
    target: 'codex',
    status: 'done',
    permissions: 'restricted',
    readonly: false,
    effort: 'ultra',
    started_at: '2026-12-10T00:00:00Z',
    finished_at: '2026-12-10T00:00:30Z',
    ...options,
  }));
  fs.writeFileSync(path.join(trajectory, 'state.json'), JSON.stringify({ jobs }));
  return cospanHome;
}

test('deep profiles flag routine ultra use and preserve permission warnings', (t) => {
  const cospanHome = fixture(t, [
    { permissions: 'unrestricted' },
    { permissions: null },
    {},
    { effort: 'high' },
    { readonly: true },
    { finished_at: '2026-12-10T00:20:00Z' },
  ]);
  for (const profile of ['astra', 'thorough']) {
    const stats = collectCodexStats({ cospanHome, profile });
    assert.equal(stats.compliance.max_or_ultra_count, 5);
    const hints = stats.coaching_hints.join('\n');
    assert.match(hints, /3\/4 writable builds.*ultra.*routine/u);
    assert.match(hints, /unrestricted.*\n.*lack a recorded permission/u);
    assert.doesNotMatch(hints, /High-cost|balanced or eco/u);
  }
});

test('deep profiles ignore audits, long builds, incomplete data and tied effort counts', (t) => {
  const cospanHome = fixture(t, [
    {},
    {},
    { effort: 'max' },
    { effort: 'high' },
    { readonly: true },
    { finished_at: '2026-12-10T00:02:00Z' },
    { finished_at: null },
    { status: 'error' },
  ]);
  const small = fixture(t, [{}, {}, {}]);
  for (const profile of ['astra', 'thorough']) {
    assert.deepEqual(collectCodexStats({ cospanHome, profile }).coaching_hints, []);
    assert.deepEqual(collectCodexStats({ cospanHome: small, profile }).coaching_hints, []);
  }
});

test('stats detects profiles, honors overrides and tolerates read errors', (t) => {
  const cospanHome = fixture(t, [{}, {}, {}, {}]);
  const plugins = path.join(cospanHome, 'plugins');
  const rules = path.join(plugins, 'cospan', 'rules');
  fs.mkdirSync(rules, { recursive: true });
  const previous = process.env;
  t.after(() => {
    process.env = previous;
  });
  process.env = buildChildEnv({
    HOME: cospanHome,
    USERPROFILE: cospanHome,
    COSPAN_HOME: cospanHome,
    COSPAN_CONFIG_DIR: cospanHome,
    COSPAN_AGY_PLUGINS_DIR: plugins,
    CODEX_HOME: cospanHome,
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  });
  const hints = (profile) => collectCodexStats({ cospanHome, profile }).coaching_hints.join('\n');
  const generic = hints();
  assert.match(generic, /High-cost.*\n.*balanced or eco/u);
  const rule = path.join(rules, 'AGENTS.md');
  fs.writeFileSync(
    path.join(cospanHome, 'agy-codex.json'),
    JSON.stringify({
      pluginDir: path.dirname(rules),
      profile: 'astra',
    })
  );
  fs.writeFileSync(rule, renderCollaborationRule({ profile: 'thorough' }));
  assert.match(hints(), /4\/4 writable builds.*ultra/u);
  for (const profile of [null, 'eco', 'balanced']) assert.equal(hints(profile), generic);
  fs.unlinkSync(rule);
  assert.equal(hints(), generic);
  assert.match(hints('astra'), /4\/4 writable builds.*ultra/u);
  fs.writeFileSync(rule, '<!-- agy-codex-profile: astra -->\n');
  assert.equal(hints(), generic);
  fs.writeFileSync(rule, renderCollaborationRule({ profile: 'balanced' }));
  assert.equal(hints(), generic);
  fs.writeFileSync(rule, renderCollaborationRule({ profile: 'astra' }));
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (file === rules) throw new Error('unreadable plugin rules');
    return lstat(file, ...args);
  });
  assert.equal(hints(), generic);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectCodexStats } from '../../src/agy-codex/stats.mjs';
import { rmTree } from '../helpers/windows.mjs';

test('coaching flags ultra fan-out and high read-only audit ratios', (t) => {
  const cospanHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-stats-coaching-'));
  t.after(() => rmTree(cospanHome));
  const now = Date.now();
  const makeJob = (id, readonly, effort) => ({
    id,
    target: 'codex',
    status: 'done',
    readonly,
    permissions: 'restricted',
    model: 'gpt-6.3-astra',
    effort,
    started_at: new Date(now - 60_000).toISOString(),
    finished_at: new Date(now - 30_000).toISOString(),
    cwd: cospanHome,
  });
  const jobs = [
    makeJob('1', true, 'ultra'),
    makeJob('2', true, 'high'),
    makeJob('3', true, 'high'),
    makeJob('4', false, 'high'),
    makeJob('5', false, 'medium'),
    makeJob('6', false, 'medium'),
  ];
  const stateDir = path.join(cospanHome, 'trajectories', 'project-1');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ jobs }));
  const stats = collectCodexStats({ cospanHome, profile: 'auto' });
  const hints = stats.coaching_hints.join('\n');
  assert.match(hints, /1 run\(s\) used ultra effort \(subagent fan-out without reasoning gain\)/u);
  assert.match(hints, /Read-only audits are 50% of runs \(3\/6\)/u);
});

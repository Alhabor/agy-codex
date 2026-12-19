import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildAutopilotContext } from '../../src/agy-codex/autopilot.mjs';
import { planAstraEfforts } from '../../src/agy-codex/profile-routing.mjs';
import { collectCodexStats } from '../../src/agy-codex/stats.mjs';
import { loadState } from '../../src/runtime/jobs/store.mjs';
import { buildChildEnv, FAKE_FILES, ROOT_DIR, rmTree } from '../helpers/windows.mjs';

test('coaching flags ultra, high audit ratio, small-task leakage, and heavy builds', (t) => {
  const cospanHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-stats-coaching-'));
  t.after(() => rmTree(cospanHome));
  const now = Date.now();
  const makeJob = (id, readonly, effort, changedFilesCount) => ({
    id,
    target: 'codex',
    status: 'done',
    readonly,
    permissions: 'restricted',
    model: 'gpt-6.3-astra',
    effort,
    ...(changedFilesCount === undefined ? {} : { changed_files_count: changedFilesCount }),
    started_at: new Date(now - 60_000).toISOString(),
    finished_at: new Date(now - 30_000).toISOString(),
    cwd: cospanHome,
  });
  const jobs = [
    makeJob('1', true, 'ultra'),
    makeJob('2', true, 'high'),
    makeJob('3', true, 'high'),
    makeJob('4', true, 'high'),
    makeJob('5', false, 'high', 1),
    makeJob('6', false, 'high', 2),
    makeJob('7', false, 'high', 1),
    makeJob('8', false, 'high', 3),
    makeJob('9', false, 'high', 4),
    makeJob('10', false, 'medium', 3),
  ];
  const stateDir = path.join(cospanHome, 'trajectories', 'project-1');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ jobs }));
  const stats = collectCodexStats({ cospanHome, profile: 'auto' });
  const hints = stats.coaching_hints.join('\n');
  assert.match(hints, /1 run\(s\) used ultra effort \(subagent fan-out without reasoning gain\)/u);
  assert.match(hints, /Read-only audits are 40% of runs \(4\/10\)/u);
  assert.match(hints, /3\/6 writable jobs changed <=2 files/u);
  assert.match(hints, /mechanical edits in AGY.*tricky logic even in a single file/u);
  assert.match(hints, /5\/6 writable builds used high\/max effort\. Prefer flagship\/medium/u);
});

test('finished writable worker persists changed_files_count into state.json', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-worker-delta-count-'));
  t.after(() => rmTree(dir));
  const repo = path.join(dir, 'repo');
  const home = path.join(dir, 'cospan');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const git = (...args) =>
    spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git('add', '.');
  git('commit', '-m', 'init');
  const env = buildChildEnv({
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_HEARTBEAT: '0',
    CODEX_BIN: FAKE_FILES.codex,
    FAKE_CODEX_TOUCH_FILE: 'one.txt',
  });
  const res = spawnSync(
    process.execPath,
    [
      path.join(ROOT_DIR, 'bin', 'cospan.mjs'),
      'send',
      '--to',
      'codex',
      '--wait',
      '--restricted',
      '--model',
      'sol',
      '--effort',
      'low',
      '--prompt',
      'touch one file',
    ],
    { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 15000 }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = home;
  try {
    const state = loadState(repo);
    assert.equal(state.jobs[0].changed_files_count, 1);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
  }
});

test('autopilot scales flagship efforts when healthy and never falls back to ultra', (t) => {
  assert.equal(planAstraEfforts(['persistent', 'ultra']), null);
  const ultraFirst = planAstraEfforts(['ultra', 'high']);
  assert.equal(ultraFirst.low, 'high');
  assert.equal(ultraFirst.medium, 'high');
  assert.equal(ultraFirst.high, 'high');
  assert.equal(ultraFirst.max, 'high');
  assert.equal(ultraFirst.ultra, 'ultra');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-autopilot-scale-'));
  t.after(() => rmTree(dir));
  const codexHome = path.join(dir, 'codex');
  fs.mkdirSync(codexHome);
  fs.writeFileSync(
    path.join(codexHome, 'models_cache.json'),
    JSON.stringify({
      models: [
        {
          slug: 'gpt-6.3-astra',
          visibility: 'list',
          supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
        },
        {
          slug: 'gpt-6.2-sol',
          visibility: 'list',
          supported_reasoning_levels: ['low', 'medium', 'high'],
        },
      ],
    })
  );
  const rec = (posture) =>
    buildAutopilotContext({
      quota: { ok: true, source: 'live', windows: [] },
      pacing: { posture },
      codexHome,
      env: { ...process.env, COSPAN_HOME: dir, CODEX_HOME: codexHome },
    }).autopilot.recommended;
  for (const posture of ['surplus', 'balanced']) {
    const r = rec(posture);
    assert.equal(`${r.quick.role}/${r.quick.effort}`, 'flagship/low');
    assert.equal(`${r.build.role}/${r.build.effort}`, 'flagship/medium');
    assert.equal(`${r.complex.role}/${r.complex.effort}`, 'flagship/high');
    assert.equal(`${r.audit.role}/${r.audit.effort}`, 'flagship/high');
  }
  const conserve = rec('conserve');
  assert.equal(`${conserve.build.role}/${conserve.build.effort}`, 'workhorse/low');
  assert.equal(`${conserve.complex.role}/${conserve.complex.effort}`, 'flagship/medium');
  const tight = rec('tight');
  assert.equal(`${tight.audit.role}/${tight.audit.effort}`, 'workhorse/medium');
});

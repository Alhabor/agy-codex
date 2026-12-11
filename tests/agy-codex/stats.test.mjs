import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectCodexStats, formatStatsReport } from '../../src/agy-codex/stats.mjs';
import { rmTree } from '../helpers/windows.mjs';

const day = 86_400_000;
const now = Date.parse('2026-12-10T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-stats-'));
  t.after(() => rmTree(dir));
  return dir;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function job(id, cwd, options) {
  return {
    id,
    cwd,
    target: 'codex',
    started_at: iso(now - day),
    finished_at: iso(now - day + id * 100),
    status: 'done',
    model: 'sol',
    effort: 'high',
    readonly: false,
    permissions: 'restricted',
    ...options,
  };
}

function statsFixture(t) {
  const cospanHome = tempDir(t);
  const workspaceA = path.join(cospanHome, 'alpha');
  const workspaceB = path.join(cospanHome, 'beta');
  const a = path.join(cospanHome, 'trajectories', 'alpha-123');
  const b = path.join(cospanHome, 'trajectories', 'beta-456');
  const jobsA = [
    job('1', workspaceA, {
      usage: { input_tokens: 100, cached_input_tokens: 25, output_tokens: 20 },
    }),
    job('2', workspaceA, {
      continued_from: '1',
      usage: { input_tokens: 200, cached_input_tokens: 150, reasoning_output_tokens: 30 },
    }),
    job('3', workspaceA, { status: 'running', finished_at: null, pid: process.pid }),
    job('4', workspaceA, { target: 'claude' }),
  ];
  const jobsB = [
    job('5', workspaceB, {
      started_at: iso(now - day * 10),
      finished_at: iso(now - day * 10 + 500),
    }),
    job('6', workspaceB, {
      started_at: undefined,
      readonly: true,
      status: 'error',
      permissions: 'unrestricted',
      model: null,
      model_inherit: true,
      effort: 'max',
      disable_notify: true,
    }),
    job('7', null, { readonly: true, effort: 'ultra' }),
  ];
  write(path.join(a, 'state.json'), JSON.stringify({ jobs: jobsA }));
  write(path.join(a, 'jobs', '1.spec.json'), JSON.stringify({ disable_notify: true }));
  write(path.join(a, 'jobs', '2.spec.json'), '{}');
  write(path.join(a, 'jobs', '3.spec.json'), '{invalid');
  write(path.join(b, 'state.json'), JSON.stringify({ jobs: jobsB }));
  write(path.join(b, 'jobs', '7.spec.json'), JSON.stringify({ cwd: workspaceB }));
  return { cospanHome, now, workspaceA, workspaceB };
}

test('stats aggregate Codex jobs, cache reuse, permissions, effort and duration', (t) => {
  const { workspaceA, workspaceB, ...options } = statsFixture(t);
  const stats = collectCodexStats(options);
  assert.equal(stats.total_jobs, 6);
  assert.deepEqual(stats.by_status, { done: 4, running: 1, error: 1 });
  assert.equal(stats.readonly_jobs, 2);
  assert.equal(stats.writable_jobs, 4);
  assert.equal(stats.continued_jobs, 1);
  assert.deepEqual(stats.compliance, {
    restricted_count: 5,
    restricted_pct: 83.3,
    disable_notify_count: 2,
    disable_notify_known: 4,
    explicit_model_count: 5,
    explicit_model_pct: 83.3,
    max_or_ultra_count: 2,
  });
  assert.deepEqual(stats.tokens, {
    input_tokens: 300,
    cached_input_tokens: 175,
    cache_hit_pct: 58.3,
    continued_input_tokens: 200,
    continued_cached_input_tokens: 150,
    continued_cache_hit_pct: 75,
    output_tokens: 20,
    reasoning_output_tokens: 30,
  });
  assert.deepEqual(stats.duration, {
    completed_count: 4,
    avg_ms: 375,
    median_ms: 350,
    total_ms: 1500,
  });
  assert.deepEqual(stats.model_effort[0], {
    model: 'sol',
    effort: 'high',
    count: 4,
    readonly_jobs: 0,
    writable_jobs: 4,
    avg_duration_ms: 267,
  });
  assert.deepEqual(stats.workspaces, [
    { label: 'alpha', cwd: workspaceA, jobs: 3, readonly_jobs: 0, writable_jobs: 3, done_jobs: 2 },
    { label: 'beta', cwd: workspaceB, jobs: 3, readonly_jobs: 2, writable_jobs: 1, done_jobs: 2 },
  ]);
  assert.match(
    stats.coaching_hints.join('\n'),
    /High-cost.*\n.*balanced or eco.*\n.*unrestricted/u
  );
  assert.match(formatStatsReport(stats), /Continued input 200, cached 150 \(75%\)/u);
});

test('stats supports date windows, normalized cwd and trajectory name filters', (t) => {
  const { workspaceA, workspaceB, ...options } = statsFixture(t);
  assert.equal(collectCodexStats({ ...options, days: 2 }).total_jobs, 5);
  const selected = collectCodexStats({ ...options, workspace: workspaceA + path.sep + '.' });
  assert.equal(selected.total_jobs, 3);
  assert.equal(selected.workspaces[0].cwd, workspaceA);
  assert.equal(collectCodexStats({ ...options, workspace: 'beta-45', days: 2 }).total_jobs, 2);
  const filtered = collectCodexStats({ ...options, workspace: workspaceB, days: 2 });
  assert.deepEqual(filtered.by_status, { error: 1, done: 1 });
  assert.throws(() => collectCodexStats({ ...options, days: 0 }), /positive number/u);
});

test('stats tolerates missing and corrupt trajectories', (t) => {
  const cospanHome = tempDir(t);
  assert.equal(collectCodexStats({ cospanHome }).total_jobs, 0);
  write(path.join(cospanHome, 'trajectories', 'corrupt', 'state.json'), '{invalid');
  write(path.join(cospanHome, 'trajectories', 'shape', 'state.json'), '{"jobs":{}}');
  fs.mkdirSync(path.join(cospanHome, 'trajectories', 'missing'));
  const result = collectCodexStats({ cospanHome });
  assert.deepEqual(result.by_status, {});
  assert.equal(result.tokens.cache_hit_pct, 0);
  assert.equal(result.duration.avg_ms, null);
  assert.match(result.coaching_hints[0], /reload Antigravity/u);
});

test('stats rolls up spec roots, refreshes status without writes and formats its report', (t) => {
  const cospanHome = tempDir(t);
  const repo = path.join(cospanHome, 'project');
  const subdir = path.join(repo, 'src');
  const trajectory = path.join(cospanHome, 'trajectories', 'project-123');
  const resultFile = path.join(trajectory, 'jobs', '3.result.md');
  const start = now - day;
  const jobs = [
    job('1', subdir, {
      finished_at: iso(start + 41_000),
      usage: { input_tokens: 50_947_076, cached_input_tokens: 2_301_000 },
    }),
    job('2', repo, { effort: 'max', finished_at: iso(start + 380_000) }),
    job('3', repo, {
      status: 'running',
      effort: 'ultra',
      pid: 0,
      finished_at: iso(start + 9_060_000),
      result_file: resultFile,
    }),
    job('4', repo, { status: 'running', pid: 0, finished_at: null, model: 'other-model' }),
  ];
  const state = JSON.stringify({ jobs });
  const stateFile = path.join(trajectory, 'state.json');
  write(stateFile, state);
  write(path.join(trajectory, 'jobs', '1.spec.json'), JSON.stringify({ root: repo }));
  write(resultFile + '.status.json', '{"status":"done"}');

  const stats = collectCodexStats({ cospanHome, workspace: repo });
  assert.deepEqual(stats.by_status, { done: 3, crashed: 1 });
  assert.deepEqual(stats.workspaces, [
    {
      label: 'project',
      cwd: repo,
      jobs: 4,
      readonly_jobs: 0,
      writable_jobs: 4,
      done_jobs: 3,
    },
  ]);
  assert.equal(stats.tokens.input_tokens, 50_947_076);
  assert.equal(stats.duration.total_ms, 9_481_000);
  assert.equal(collectCodexStats({ cospanHome, workspace: subdir }).total_jobs, 1);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), state);
  assert.match(stats.coaching_hints.join('\n'), /All writable builds used high, max, or ultra/u);

  const report = formatStatsReport(stats);
  for (const label of [
    'Resolved model (non-inherit)',
    'retained records, up to 50 finished/workspace',
    '41.0s',
    '6m 20s',
    '2h 31m',
    'n/a',
    '50,947,076',
    '2,301,000',
  ]) {
    assert.ok(report.includes(label), `Report omits ${label}`);
  }
});

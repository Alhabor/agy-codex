import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { readCodexSessions } from '../../src/agy-codex/codex-sessions.mjs';
import { collectCodexStats as collect, formatStatsReport } from '../../src/agy-codex/stats.mjs';
import { buildChildEnv, rmTree, ROOT_DIR } from '../helpers/windows.mjs';

const collectCodexStats = (opts) => collect({ profile: null, ...opts });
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
  const duration = { completed_count: 4, avg_ms: 375, median_ms: 350, total_ms: 1500 };
  assert.deepEqual(stats.duration, duration);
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
  const hints = stats.coaching_hints.join('\n');
  assert.match(hints, /High-cost.*\n.*balanced or eco.*\n.*unrestricted/u);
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
    { label: 'project', cwd: repo, jobs: 4, readonly_jobs: 0, writable_jobs: 4, done_jobs: 3 },
  ]);
  assert.equal(stats.tokens.input_tokens, 50_947_076);
  assert.equal(stats.duration.total_ms, 9_481_000);
  assert.equal(collectCodexStats({ cospanHome, workspace: subdir }).total_jobs, 1);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), state);
  assert.match(stats.coaching_hints.join('\n'), /All writable builds used high, max, or ultra/u);

  const report = formatStatsReport(stats);
  for (const label of [
    'Resolved model (non-inherit)',
    'Recorded history plus current state, which keeps up to 50 finished jobs per workspace',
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

const astra = 'gpt-6.3-astra';
const sol = 'gpt-6.2-sol';

function usage(input, cached = 0, output = 0, reasoning = 0) {
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
  };
}

function tokenCount(total_token_usage) {
  return { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage } } };
}

function rollout(root, id, meta, model, totals, folder = '2026/12/09') {
  const file = path.join(root, folder, `rollout-${id}.jsonl`);
  const lines = [
    '{invalid',
    { type: 'session_meta', payload: { id, timestamp: iso(now - day), ...meta } },
    { type: 'turn_context', payload: { model: 'initial' } },
    tokenCount(usage(1, 1, 1, 1)),
    { type: 'turn_context', payload: { model, effort: 'ultra', cwd: meta.cwd } },
    tokenCount(totals),
    tokenCount({ input_tokens: 'corrupt' }),
    tokenCount(null),
    { type: 'event_msg', payload: { type: 'token_count', info: null } },
    '{"type":"event_msg","payload":{"type":"token_count"',
  ];
  write(file, lines.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('\r\n'));
  return file;
}

function writeState(root, name, jobs) {
  write(path.join(root, 'trajectories', name, 'state.json'), JSON.stringify({ jobs }));
}

function runStats(cwd, env, ...args) {
  const bin = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
  env.COSPAN_AGY_PLUGINS_DIR = path.join(env.COSPAN_HOME, 'plugins');
  const options = { cwd, env, encoding: 'utf8', windowsHide: true };
  const result = spawnSync(process.execPath, [bin, 'stats', ...args], options);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function sessionOptions(t) {
  const cospanHome = tempDir(t);
  const codexSessionsDir = path.join(cospanHome, 'sessions');
  return { cospanHome, codexSessionsDir, includeCodexSessions: true, now };
}

function sessionFixture(t) {
  const opts = sessionOptions(t);
  const { cospanHome, codexSessionsDir } = opts;
  const cwd = path.join(cospanHome, 'project');
  const jobs = [
    job('1', cwd, { model: sol, conversation_id: 'shared', usage: usage(100, 10, 15, 5) }),
    job('2', cwd, { model: astra, continued_from: '1', usage: usage(50, 40, 5, 2) }),
    job('3', cwd, { model: sol, caller_session_id: 'direct', usage: usage(10, 0, 2, 0) }),
  ];
  const sessions = {
    2: { target: 'codex', conversation_id: 'shared' },
    4: { target: 'codex', conversation_id: 'pruned' },
    5: { target: 'claude', conversation_id: 'direct' },
  };
  const state = path.join(cospanHome, 'trajectories', 'project-abc', 'state.json');
  write(state, JSON.stringify({ jobs, sessions }));
  const exec = { cwd, source: 'exec' };
  const origin = { cwd, originator: 'codex_exec' };
  const shared = { ...exec, session_id: 'shared' };
  rollout(codexSessionsDir, 'shared', shared, sol, usage(150, 50, 20, 7));
  rollout(codexSessionsDir, 'pruned', exec, sol, usage(30, 6, 4, 1));
  rollout(codexSessionsDir, 'direct', origin, astra, usage(80, 20, 10, 4));
  rollout(codexSessionsDir, 'script', exec, sol, usage(20, 5, 5, 1));
  rollout(codexSessionsDir, 'interactive', { cwd, source: 'cli' }, astra, usage(60, 30, 10, 2));
  const source = { subagent: { thread_spawn: { parent_thread_id: 'direct' } } };
  rollout(codexSessionsDir, 'child', { ...origin, source }, sol, usage(40, 10, 10, 3));
  return opts;
}

test('default stats never opens the sessions directory or changes the existing report', (t) => {
  const opts = sessionFixture(t);
  const read = t.mock.method(fs, 'readdirSync');
  const baseline = collectCodexStats({ cospanHome: opts.cospanHome });
  const plain = collectCodexStats({ ...opts, includeCodexSessions: false });
  assert.deepEqual(plain, baseline);
  assert.equal(Object.hasOwn(plain, 'codex_sessions'), false);
  assert.equal(
    read.mock.calls.some(({ arguments: [dir] }) => dir === opts.codexSessionsDir),
    false
  );
  assert.doesNotMatch(formatStatsReport(plain), /Codex sessions|Cospan-tracked/u);
  const { codex_sessions, ...unchanged } = collectCodexStats(opts);
  assert.ok(codex_sessions);
  assert.deepEqual(unchanged, baseline);
});

test('session totals use final usage and deduplicate continuations and rollouts', (t) => {
  const opts = sessionFixture(t);
  const stats = collectCodexStats(opts);
  const report = stats.codex_sessions;
  assert.equal(stats.total_jobs, 3);
  assert.equal(report.deduplicated_count, 1);
  assert.equal(report.tracked_by_cospan.session_count, 2);
  assert.equal(report.tracked_by_cospan.total_tokens, 204);
  assert.equal(report.direct_codex_exec.session_count, 2);
  assert.equal(report.direct_codex_exec.total_tokens, 115);
  assert.equal(report.direct_codex_exec.cache_hit_pct, 25);
  assert.equal(report.direct_codex_exec.by_model[astra].total_tokens, 90);
  assert.equal(report.other_codex_sessions.session_count, 2);
  assert.equal(report.other_codex_sessions.total_tokens, 120);
  assert.equal(report.other_codex_sessions.by_model[sol].reasoning_output_tokens, 3);
  const group = (session_count, tokens, total_tokens, cache_hit_pct) => ({
    session_count,
    ...tokens,
    total_tokens,
    cache_hit_pct,
  });
  assert.deepEqual(report.combined, {
    ...group(6, usage(380, 121, 59, 18), 439, 31.8),
    by_model: {
      [astra]: group(3, usage(190, 90, 25, 8), 215, 47.4),
      [sol]: group(4, usage(190, 31, 34, 10), 224, 16.3),
    },
  });
  const text = formatStatsReport(stats);
  assert.match(text, /Cospan-tracked usage.*Untracked Codex sessions.*Combined deduplicated/su);
  assert.match(text, /Direct codex exec — 2 sessions.*Other Codex sessions.*deduplicated: 1/su);
  assert.match(text, /Reminder.*direct codex exec.*send, ask, or flow/u);
  assert.match(text, /All — 6 sessions.*total 439/u);
  assert.match(text, /switched models.*once in the total/u);
});

test('session IDs on jobs and specs count as tracked, even when job usage is missing', (t) => {
  const opts = sessionOptions(t);
  const { cospanHome, codexSessionsDir } = opts;
  const trajectory = path.join(cospanHome, 'trajectories', 'one');
  const jobs = ['conversation_id', 'thread_id', 'session_id', 'resume_id'].map((field, i) => {
    rollout(codexSessionsDir, field, { source: 'exec' }, sol, usage(10, 2, 3, 1));
    return job(String(i), cospanHome, { [field]: field });
  });
  write(path.join(trajectory, 'jobs', '4.spec.json'), JSON.stringify({ conversation_id: 'spec' }));
  jobs.push(job('4', cospanHome));
  write(path.join(trajectory, 'state.json'), JSON.stringify({ jobs }));
  rollout(codexSessionsDir, 'spec', { source: 'exec' }, sol, usage(10, 2, 3, 1));
  const stats = collectCodexStats(opts);
  assert.equal(stats.codex_sessions.tracked_by_cospan.session_count, 5);
  assert.equal(stats.codex_sessions.combined.session_count, 5);
  assert.equal(stats.codex_sessions.combined.total_tokens, 65);
  assert.doesNotMatch(formatStatsReport(stats), /Reminder/u);
});

test('stats prunes old date folders, then checks timestamps, mtime and workspace', (t) => {
  const cospanHome = tempDir(t);
  const root = path.join(cospanHome, 'sessions');
  const workspace = path.join(cospanHome, 'project');
  const meta = { cwd: workspace, source: 'exec' };
  const totals = usage(12, 3, 4, 1);
  const expired = ['2025/12/09', '2026/11/30', '2026/12/05'].map((folder) =>
    rollout(root, 'expired', meta, sol, totals, folder)
  );
  rollout(root, 'old', { ...meta, timestamp: iso(now - 3 * day) }, sol, totals);
  const noStamp = { ...meta, timestamp: undefined };
  const old = rollout(root, 'mtime-old', noStamp, sol, totals);
  const recent = rollout(root, 'mtime-new', noStamp, sol, totals);
  fs.utimesSync(old, new Date(now - 3 * day), new Date(now - 3 * day));
  fs.utimesSync(recent, new Date(now), new Date(now));
  rollout(root, 'boundary', { ...meta, timestamp: iso(now - 2 * day) }, sol, totals, '2026/12/08');
  rollout(root, 'other', { cwd: cospanHome, source: 'vscode' }, sol, totals);
  const open = t.mock.method(fs, 'openSync');
  const opts = { cospanHome, codexSessionsDir: root, includeCodexSessions: true, now, days: 2 };
  const stats = collectCodexStats({ ...opts, workspace });
  assert.equal(stats.codex_sessions.combined.session_count, 2);
  assert.equal(
    open.mock.calls.some(({ arguments: [file] }) => expired.includes(file)),
    false
  );
  assert.equal(collectCodexStats(opts).codex_sessions.combined.session_count, 3);
});

test('stats handles missing paths, broken lines, split UTF-8 and duplicate rollouts', (t) => {
  const opts = sessionOptions(t);
  const root = opts.codexSessionsDir;
  const missing = collectCodexStats(opts).codex_sessions;
  assert.equal(missing.read_errors, 1);
  assert.equal(missing.combined.session_count, 0);
  write(path.join(root, 'broken.jsonl'), 'null\n{bad json\n{}\n');
  const meta = { source: 'exec', thread_source: { subagent: 'review' } };
  const total = { ...usage(23, 7, 8, 4), total_tokens: 35, padding: '长'.repeat(35_000) };
  const file = rollout(root, 'test', { ...meta, padding: '长'.repeat(35_000) }, '模型', total);
  fs.copyFileSync(file, path.join(root, 'copy.jsonl'));
  const report = collectCodexStats(opts).codex_sessions;
  assert.equal(report.read_errors, 0);
  assert.equal(report.direct_codex_exec.session_count, 0);
  assert.equal(report.other_codex_sessions.session_count, 1);
  assert.equal(report.combined.by_model['模型'].total_tokens, 35);
  assert.equal(report.combined.cached_input_tokens, 7);
});

test('stats CLI opts in explicitly, respects CODEX_HOME and prefers --codex-sessions-dir', (t) => {
  const { cospanHome, codexSessionsDir } = sessionFixture(t);
  const home = path.join(cospanHome, 'codex-home');
  rollout(path.join(home, 'sessions'), 'desktop', { source: 'vscode' }, sol, usage(2, 0, 1, 0));
  const env = buildChildEnv({ COSPAN_HOME: cospanHome, CODEX_HOME: home });
  const run = (...args) => runStats(cospanHome, env, ...args);
  const flag = '--include-codex-sessions';
  const dir = ['--codex-sessions-dir', codexSessionsDir];
  assert.equal(Object.hasOwn(JSON.parse(run('--json', ...dir)), 'codex_sessions'), false);
  const viaHome = JSON.parse(run('--json', flag)).codex_sessions;
  assert.equal(viaHome.other_codex_sessions.session_count, 1);
  assert.equal(viaHome.direct_codex_exec.session_count, 0);
  const report = JSON.parse(run('--json', flag, ...dir)).codex_sessions;
  assert.equal(report.direct_codex_exec.session_count, 2);
  assert.equal(report.deduplicated_count, 1);
  assert.equal(report.combined.total_tokens, 439);
  assert.match(run(flag, ...dir), /Direct codex exec — 2 sessions/u);
  assert.match(run('--help'), /--include-codex-sessions.*--codex-sessions-dir/u);
});

test('parent and newer child rollouts keep distinct thread IDs and usage', (t) => {
  const opts = sessionOptions(t);
  const { cospanHome, codexSessionsDir: directory } = opts;
  const parent = { session_id: 'parent', source: 'exec', thread_source: 'user' };
  const file = rollout(directory, 'parent', parent, sol, usage(100));
  fs.utimesSync(file, new Date(now - day), new Date(now - day));
  const source = { subagent: { thread_spawn: { parent_thread_id: 'parent' } } };
  const child = { ...parent, source, thread_source: 'subagent', originator: 'codex_exec' };
  rollout(directory, 'child', child, astra, usage(20));

  const { sessions } = readCodexSessions({ directory, cutoff: null, matchesWorkspace: () => true });
  assert.deepEqual([...sessions.keys()].sort(), ['child', 'parent']);
  assert.equal(sessions.get('child').root_session_id, 'parent');
  assert.equal(sessions.get('child').parent_thread_id, 'parent');
  const untracked = collectCodexStats(opts).codex_sessions;
  assert.equal(untracked.direct_codex_exec.input_tokens, 100);
  assert.equal(untracked.other_codex_sessions.input_tokens, 20);
  assert.equal(untracked.combined.total_tokens, 120);
  assert.equal(untracked.combined.session_count, 2);
  writeState(cospanHome, 'project', [job('1', cospanHome, { conversation_id: 'parent' })]);
  const tracked = collectCodexStats(opts).codex_sessions;
  assert.equal(tracked.tracked_by_cospan.input_tokens, 100);
  assert.equal(tracked.direct_codex_exec.session_count, 0);
  assert.equal(tracked.other_codex_sessions.input_tokens, 20);
  assert.equal(tracked.combined.total_tokens, 120);
  assert.equal(tracked.combined.session_count, 2);
});

test('forks subtract inherited usage once and surface missing baselines', (t) => {
  const opts = sessionOptions(t);
  const { codexSessionsDir: dir } = opts;
  const fork = (...inputs) => {
    const payload = { id: 'fork', source: 'exec', forked_from_id: 'parent' };
    const events = [{ type: 'session_meta', payload }, ...inputs.map((n) => tokenCount(usage(n)))];
    write(path.join(dir, 'fork.jsonl'), events.map((e) => JSON.stringify(e)).join('\n'));
    return collectCodexStats(opts).codex_sessions;
  };
  const file = rollout(dir, 'parent', { source: 'cli' }, sol, usage(100));
  assert.equal(fork(100, 120).combined.total_tokens, 120);
  assert.equal(fork(120).combined.total_tokens, 120);
  fs.unlinkSync(file);
  assert.equal(fork(100, 120).direct_codex_exec.total_tokens, 20);
  assert.equal(fork(100, 120, 0, 30).combined.total_tokens, 50);
  assert.equal(fork(120).incomplete_fork_baselines, 1);
  assert.match(formatStatsReport(collectCodexStats(opts)), /1 fork.*unknown baselines/u);
  const parent = job('1', dir, { conversation_id: 'parent', usage: usage(100) });
  writeState(opts.cospanHome, 'project', [parent]);
  assert.equal(fork(120).combined.total_tokens, 120);
});

test('continued cumulative jobs use rollout totals and fall back to epoch deltas', (t) => {
  const opts = sessionOptions(t);
  const { cospanHome, codexSessionsDir } = opts;
  const record = (id, input, model, opts = {}) =>
    job(id, cospanHome, {
      conversation_id: 'thread',
      started_at: iso(now - day + Number(id) * 100),
      usage: usage(input),
      model,
      ...opts,
    });
  const jobs = [record('1', 100, sol), record('2', 150, astra, { continued_from: '1' })];
  writeState(cospanHome, 'project', [...jobs].reverse());
  const roll = rollout(codexSessionsDir, 'thread', { source: 'exec' }, astra, usage(150));
  const stats = collectCodexStats(opts);
  assert.equal(stats.tokens.input_tokens, 250);
  assert.equal(stats.codex_sessions.combined.input_tokens, 150);
  assert.equal(stats.codex_sessions.combined.session_count, 1);
  assert.equal(stats.codex_sessions.combined.by_model[sol].input_tokens, 100);
  assert.equal(stats.codex_sessions.combined.by_model[astra].input_tokens, 50);
  writeState(cospanHome, 'project', jobs.slice(0, 1));
  const resumed = collectCodexStats(opts).codex_sessions.combined;
  assert.equal(resumed.total_tokens, 150);
  assert.equal(resumed.by_model[astra].total_tokens, 50);
  writeState(cospanHome, 'project', jobs);
  // An increasing pair can also be incremental. The rollout distinguishes the two.
  rollout(codexSessionsDir, 'thread', { source: 'exec' }, astra, usage(250));
  assert.equal(collectCodexStats(opts).codex_sessions.combined.input_tokens, 250);
  fs.unlinkSync(roll);
  const fallback = collectCodexStats(opts).codex_sessions.combined;
  assert.equal(fallback.input_tokens, 150);
  assert.equal(fallback.by_model[sol].input_tokens, 100);
  assert.equal(fallback.by_model[astra].input_tokens, 50);
  const reset = record('3', 20, sol, { continued_from: '2' });
  writeState(cospanHome, 'project', [...jobs, reset]);
  assert.equal(collectCodexStats(opts).codex_sessions.combined.total_tokens, 170);
  jobs[0].started_at = iso(now - 2 * day);
  writeState(cospanHome, 'project', jobs);
  const today = collectCodexStats({ ...opts, days: 1 });
  assert.equal(today.total_jobs, 1);
  assert.equal(today.codex_sessions.combined.total_tokens, 50);
  jobs[1].usage = usage(25);
  writeState(cospanHome, 'project', jobs);
  assert.equal(collectCodexStats(opts).codex_sessions.combined.input_tokens, 125);
});

test('workspace dot only selects the current path and its descendants', (t) => {
  const cospanHome = tempDir(t);
  const workspace = path.join(cospanHome, 'project');
  const nested = path.join(workspace, 'src');
  const other = path.join(cospanHome, 'elsewhere', 'other.repo');
  const codexSessionsDir = path.join(cospanHome, 'sessions');
  fs.mkdirSync(nested, { recursive: true });
  writeState(cospanHome, 'project', [job('1', workspace)]);
  writeState(cospanHome, 'other.repo', [job('2', other)]);
  const total = usage(10, 0, 1, 0);
  rollout(codexSessionsDir, 'nested', { cwd: nested, source: 'exec' }, sol, total);
  rollout(codexSessionsDir, 'unrelated', { cwd: other, source: 'exec' }, sol, total);
  const env = buildChildEnv({ COSPAN_HOME: cospanHome, COSPAN_CONFIG_DIR: cospanHome });
  const flags = ['--workspace', '.', '--include-codex-sessions', '--codex-sessions-dir'];
  const result = JSON.parse(runStats(workspace, env, ...flags, codexSessionsDir, '--json'));
  assert.equal(result.total_jobs, 1);
  assert.equal(result.codex_sessions.combined.session_count, 1);
});

test('rollout date pruning preserves an in-window UTC−8 local date', (t) => {
  const opts = sessionOptions(t);
  const { codexSessionsDir } = opts;
  const total = usage(10, 0, 1, 0);
  for (const [id, timestamp] of [
    ['valid', '2026-12-08T20:01:00-08:00'],
    ['expired', '2026-12-08T19:59:00-08:00'],
  ]) {
    rollout(codexSessionsDir, id, { timestamp, source: 'exec' }, sol, total, '2026/12/08');
  }
  const time = Date.parse('2026-12-10T04:00:00Z');
  const report = collectCodexStats({ ...opts, days: 1, now: time }).codex_sessions;
  assert.equal(report.direct_codex_exec.session_count, 1);
});

test('usage sums coherent reset epochs and rejects corrupt snapshots as a whole', (t) => {
  const directory = tempDir(t);
  const records = [
    { type: 'session_meta', payload: { id: 'reset', source: 'exec' } },
    tokenCount(usage(80, 20, 5, 1)),
    tokenCount(usage(100, 25, 10, 2)),
    tokenCount(usage(10, 15, 4, 1)),
    tokenCount(usage(-1, 5, 0, 0)),
    tokenCount({ ...usage(15, 2, 3, 1), cache_write_input_tokens: -1 }),
    tokenCount(usage(90, 10, 3, 4)),
    tokenCount(usage(0)),
    tokenCount(usage(20, 10, 3, 1)),
    tokenCount({ input_tokens: 1000 }),
    tokenCount(usage(500, 550, 15, 4)),
  ];
  write(path.join(directory, 'rollout.jsonl'), records.map((r) => JSON.stringify(r)).join('\n'));
  const { sessions } = readCodexSessions({ directory, cutoff: null, matchesWorkspace: () => true });
  assert.deepEqual(sessions.get('reset').usage, { ...usage(120, 35, 13, 3), total_tokens: 133 });
});

test('guardian review and internal source objects are excluded from direct exec', (t) => {
  const opts = sessionOptions(t);
  const { codexSessionsDir } = opts;
  const total = usage(10, 0, 1, 0);
  const legacy = { originator: 'codex_exec' };
  const guardian = { ...legacy, thread_source: 'guardian_review' };
  rollout(codexSessionsDir, 'guardian', guardian, sol, total);
  rollout(codexSessionsDir, 'internal', { ...legacy, source: { memory: {} } }, sol, total);
  rollout(codexSessionsDir, 'child', { ...legacy, session_id: 'legacy' }, sol, total);
  rollout(codexSessionsDir, 'legacy', legacy, sol, total);
  const report = collectCodexStats(opts).codex_sessions;
  assert.equal(report.direct_codex_exec.session_count, 1);
  assert.equal(report.other_codex_sessions.session_count, 3);
});

test('compressed rollouts are counted or surfaced as skipped', (t) => {
  const opts = sessionOptions(t);
  const { codexSessionsDir } = opts;
  const file = rollout(codexSessionsDir, 'zstd', { source: 'exec' }, sol, usage(10, 0, 1, 0));
  const bytes = fs.readFileSync(file);
  const supported = typeof zlib.zstdCompressSync === 'function';
  write(file + '.zst', supported ? zlib.zstdCompressSync(bytes) : bytes);
  write(path.join(codexSessionsDir, 'broken.jsonl.zst'), 'invalid zstandard data');
  fs.unlinkSync(file);
  const stats = collectCodexStats(opts);
  assert.equal(stats.codex_sessions.skipped_compressed, supported ? 1 : 2);
  assert.equal(stats.codex_sessions.direct_codex_exec.session_count, supported ? 1 : 0);
  assert.equal(stats.codex_sessions.combined.total_tokens, supported ? 11 : 0);
  assert.match(formatStatsReport(stats), /skipped [12].*\.jsonl\.zst/u);
});

test('failed or unstarted jobs add no sessions and metered orphan jobs stay separate', (t) => {
  const opts = sessionOptions(t);
  const { cospanHome } = opts;
  const jobs = [
    job('1', cospanHome, { status: 'error' }),
    job('2', cospanHome, { status: 'running', started_at: null, finished_at: null }),
    job('3', cospanHome, { status: 'error', usage: usage(0) }),
    job('4', cospanHome, { usage: usage(25, 15, 3, 1) }),
    job('5', cospanHome, { usage: usage(10, 15, 3, 1) }),
  ];
  writeState(cospanHome, 'project', jobs);
  const stats = collectCodexStats(opts);
  assert.equal(stats.total_jobs, 5);
  assert.equal(stats.tokens.input_tokens, 25);
  assert.equal(stats.tokens.cache_hit_pct, 60);
  assert.equal(stats.codex_sessions.combined.session_count, 0);
  assert.equal(stats.codex_sessions.combined.total_tokens, 0);
  assert.equal(stats.codex_sessions.unattributed_usage.job_count, 1);
  assert.equal(stats.codex_sessions.unattributed_usage.total_tokens, 28);
  assert.match(formatStatsReport(stats), /Usage without a session ID — 1 job/u);
});

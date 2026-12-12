import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  boundBatchRunningSummary,
  buildBatchRunningSummary,
  collectUniqueWaitIds,
  computeBatchExitCode,
  waitForBatchJobs,
} from '../../src/runtime/jobs/batch-wait.mjs';
import { MAX_RETAINED_JOBS } from '../../src/runtime/jobs/contract.mjs';
import {
  finishJob,
  listBatchCaches,
  loadState,
  updateState,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { runCospanInHome, withTempWorkspace } from '../helpers/sidebar.mjs';
import { rmTree, spawnTracked } from '../helpers/windows.mjs';

const { agy: FAKE_AGY, codex: FAKE_CODEX } = FAKE_FILES;

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-batch-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# batch wait repo\n');
  spawnSync('git', ['add', 'README.md'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function runCospan(args, { cwd, env = {} } = {}) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      AGY_BIN: FAKE_AGY,
      CODEX_BIN: FAKE_CODEX,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function sendJson(cwd, args, env = {}) {
  const res = runCospan(['send', '--json', ...args], { cwd, env });
  assert.equal(res.code, 0, res.stderr);
  return JSON.parse(res.stdout).job_id;
}

test('batch wait helpers: deduplication, severity precedence, and <= 8 KiB summary bound', () => {
  assert.deepEqual(collectUniqueWaitIds({ _: ['a', 'b', 'a', 'c', 'b'] }), ['a', 'b', 'c']);
  assert.deepEqual(collectUniqueWaitIds({ id: 'x', _: ['x', 'y'] }), ['x', 'y']);

  assert.equal(computeBatchExitCode(['done', 'done']), 0);
  assert.equal(computeBatchExitCode(['done', 'attention']), 5);
  assert.equal(computeBatchExitCode(['attention', 'canceled']), 4);
  assert.equal(computeBatchExitCode(['done', 'canceled']), 4);
  assert.equal(computeBatchExitCode(['canceled', 'error']), 3);
  assert.equal(computeBatchExitCode(['attention', 'crashed']), 3);

  const hugeJobs = Array.from({ length: 250 }, (_, i) => ({
    job_id: `agy-202611230000-${String(i).padStart(4, '0')}-extra-long-identifier`,
    target: 'agy',
    readonly: true,
    status: i % 2 === 0 ? 'running' : 'done',
    resume_command: `agy --conversation session-${i}`,
    started_at: new Date().toISOString(),
    elapsed_seconds: 42,
    phase: 'responding',
  }));
  const bounded = boundBatchRunningSummary({
    status: 'running',
    observed_at: new Date().toISOString(),
    completed_ids: hugeJobs.filter((j) => j.status !== 'running').map((j) => j.job_id),
    pending_ids: hugeJobs.filter((j) => j.status === 'running').map((j) => j.job_id),
    jobs: hugeJobs,
    hint: 'Still waiting...',
  });
  assert.equal(bounded.status, 'running');
  assert.equal(bounded.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded) + '\n', 'utf8') <= 8192);
});

test('batch timeout includes exact resume commands only for known conversations', () => {
  const entries = [
    { job: { id: 'a', target: 'codex', conversation_id: 'live-id' }, status: 'running' },
    { job: { id: 'b', target: 'codex', conversation_id: 'done-id' }, status: 'done' },
    { job: { id: 'c', target: 'codex' }, status: 'running' },
  ];
  const summary = buildBatchRunningSummary(entries);
  assert.equal(summary.jobs[0].resume_command, 'codex resume live-id');
  assert.equal(summary.jobs[1].resume_command, 'codex resume done-id');
  assert.ok(!Object.hasOwn(summary.jobs[2], 'resume_command'));
  summary.jobs[0].phase = 'render'.repeat(2000);
  const compact = boundBatchRunningSummary(summary);
  assert.equal(compact.truncated, true);
  assert.equal(compact.jobs[0].resume_command, 'codex resume live-id');
  assert.ok(Buffer.byteLength(JSON.stringify(compact) + '\n') <= 8192);
});

test('batch WaitAll orders slow+fast outputs, deduplicates IDs, fails fast on unknown', () => {
  const repo = makeTempGitRepo();
  try {
    const slowId = sendJson(repo, ['--to', 'codex', '--readonly', '--prompt', 'BATCH_SLOW_FIRST'], {
      FAKE_CODEX_DELAY_MS: '450',
    });
    const fastId = sendJson(repo, ['--to', 'agy', '--readonly', '--prompt', 'BATCH_FAST_SECOND']);

    // Unknown ID fails fast with exit 1 before waiting
    const missing = runCospan(['wait', slowId, 'nonexistent-job-id', '--timeout', '5s'], {
      cwd: repo,
    });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no job "nonexistent-job-id"/);

    // Caller order [slowId, fastId, slowId] is preserved & deduplicated, separated by \n---\n\n
    const waitRes = runCospan(['wait', slowId, fastId, slowId, '--timeout', '15s'], { cwd: repo });
    assert.equal(waitRes.code, 0, waitRes.stderr);
    const sections = waitRes.stdout.split('\n---\n\n');
    assert.equal(sections.length, 2, `expected 2 deliverables, got:\n${waitRes.stdout}`);
    assert.match(sections[0], new RegExp(`# Job ${slowId}`));
    assert.match(sections[0], /BATCH_SLOW_FIRST/);
    assert.match(sections[1], new RegExp(`# Job ${fastId}`));
    assert.match(sections[1], /BATCH_FAST_SECOND/);
  } finally {
    rmTree(repo);
    rmTree(`${repo}-cospan-cfg`);
  }
});

test('batch WaitAll uses allSettled (early failure never cancels slow sibling, exit 3)', () => {
  const repo = makeTempGitRepo();
  try {
    const failFastId = sendJson(repo, ['--to', 'agy', '--readonly', '--prompt', 'EARLY_FAIL_JOB'], {
      FAKE_AGY_FAIL: '1',
    });
    const slowOkId = sendJson(
      repo,
      ['--to', 'codex', '--readonly', '--prompt', 'SLOW_SURVIVOR_JOB'],
      { FAKE_CODEX_DELAY_MS: '500' }
    );

    const waitRes = runCospan(['wait', failFastId, slowOkId, '--timeout', '15s'], { cwd: repo });
    assert.equal(waitRes.code, 3, waitRes.stdout);
    const sections = waitRes.stdout.split('\n---\n\n');
    assert.equal(sections.length, 2);
    assert.match(sections[0], new RegExp(`# Job ${failFastId}.*status=error`));
    assert.match(sections[1], new RegExp(`# Job ${slowOkId}.*status=done`));
    assert.match(sections[1], /SLOW_SURVIVOR_JOB/);
  } finally {
    rmTree(repo);
    rmTree(`${repo}-cospan-cfg`);
  }
});

test('batch WaitAll partial timeout returns bounded <= 8 KiB JSON (exit 2) without bodies', () => {
  const repo = makeTempGitRepo();
  let hangId = null;
  try {
    const fastId = sendJson(repo, [
      '--to',
      'agy',
      '--readonly',
      '--prompt',
      'COMPLETED_SECRET_MARKER_BODY',
    ]);
    assert.equal(runCospan(['wait', fastId, '--timeout', '10s'], { cwd: repo }).code, 0);

    hangId = sendJson(repo, ['--to', 'codex', '--readonly', '--prompt', 'LONG_PENDING_JOB'], {
      FAKE_CODEX_HANG: '1',
    });

    const partial = runCospan(['wait', fastId, hangId, '--timeout', '150ms'], { cwd: repo });
    assert.equal(partial.code, 2, partial.stderr);
    assert.ok(Buffer.byteLength(partial.stdout, 'utf8') <= 8192);
    assert.ok(!partial.stdout.includes('COMPLETED_SECRET_MARKER_BODY'));

    const summary = JSON.parse(partial.stdout);
    assert.equal(summary.status, 'running');
    assert.deepEqual(summary.completed_ids, [fastId]);
    assert.deepEqual(summary.pending_ids, [hangId]);
    assert.equal(summary.jobs.find((j) => j.job_id === fastId).status, 'done');
    assert.match(
      summary.jobs.find((j) => j.job_id === fastId).resume_command,
      /^agy --conversation /
    );
    assert.equal(summary.jobs.find((j) => j.job_id === hangId).status, 'running');

    // Cancel hanging job -> subsequent batch wait settles with canceled precedence (exit 4)
    assert.equal(runCospan(['cancel', hangId], { cwd: repo }).code, 0);
    const settled = runCospan(['wait', fastId, hangId, '--timeout', '5s'], { cwd: repo });
    assert.equal(settled.code, 4, settled.stdout);
    assert.match(settled.stdout, /COMPLETED_SECRET_MARKER_BODY/);
    assert.match(settled.stdout, new RegExp(`# Job ${hangId}.*status=canceled`));
  } finally {
    if (hangId) runCospan(['cancel', hangId], { cwd: repo });
    rmTree(repo);
    rmTree(`${repo}-cospan-cfg`);
  }
});

test('batch WaitAll resolves mixed main + sibling worktree job IDs together', () => {
  const repo = makeTempGitRepo();
  const wtDir = `${repo}-wt`;
  try {
    const wtAdd = spawnSync('git', ['worktree', 'add', '-q', '-b', 'wt-batch', wtDir], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(wtAdd.status, 0, wtAdd.stderr);
    const sharedHome = `${repo}-cospan-cfg`;
    const env = { COSPAN_HOME: sharedHome, COSPAN_CONFIG_DIR: sharedHome };
    const mainId = sendJson(repo, ['--to', 'agy', '--readonly', '--prompt', 'MAIN_BATCH_WT'], env);
    const wtId = sendJson(wtDir, ['--to', 'codex', '--readonly', '--prompt', 'SIBLING_BATCH_WT'], {
      ...env,
      FAKE_CODEX_DELAY_MS: '250',
    });

    const res = runCospan(['wait', mainId, wtId, '--timeout', '15s'], { cwd: repo, env });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /MAIN_BATCH_WT/);
    assert.match(res.stdout, /SIBLING_BATCH_WT/);
  } finally {
    rmTree(wtDir);
    rmTree(repo);
    rmTree(`${repo}-cospan-cfg`);
  }
});

test('batch wait retains answers pruned after a poll and between polls by 51 completions', (t) =>
  withTempWorkspace(async ({ repo }) => {
    const dir = workspaceStateDir(repo);
    const makeJob = (id) => ({
      id,
      target: 'agy',
      status: 'running',
      pid: process.pid,
      result_file: path.join(dir, 'jobs', `${id}.result.md`),
    });
    const early = makeJob('early');
    const burst = makeJob('burst');
    const late = makeJob('late');
    updateState((state) => state.jobs.push(early, burst, late), repo);
    const previousCode = process.exitCode;
    let output = '';
    const write = process.stdout.write.bind(process.stdout);
    const capture = t.mock.method(process.stdout, 'write', (chunk, ...args) => {
      if (typeof chunk !== 'string') return write(chunk, ...args);
      output += String(chunk);
      return true;
    });
    try {
      const options = { root: repo, budget: 5000, pollMs: 1 };
      const waiting = waitForBatchJobs([late.id, early.id, burst.id], options);
      finishJob(early.id, 'EARLY_BODY', { status: 'attention' }, repo);
      // The first poll timer was queued before this one, while both jobs were running.
      await new Promise((resolve) => setTimeout(resolve, 1));
      // No poll can run between this synchronous completion and eviction.
      const second = finishJob(burst.id, 'BURST_BODY\n', { status: 'done' }, repo);
      updateState((state) => {
        for (let i = 0; i <= MAX_RETAINED_JOBS; i++) {
          state.jobs.push({
            id: `other-${i}`,
            status: 'done',
            finished_at: second.finished_at,
            completed_seq: ++state.completed_seq,
          });
        }
      }, repo);
      const retained = loadState(repo).jobs;
      for (const removed of [early, burst]) {
        assert.ok(!retained.some((job) => job.id === removed.id));
        assert.equal(fs.existsSync(removed.result_file), false);
        assert.equal(fs.existsSync(`${removed.result_file}.status.json`), false);
      }
      finishJob(late.id, 'LATE_BODY\n', { status: 'done' }, repo);
      await waiting;
      assert.equal(process.exitCode, 5);
      const sections = output.split('\n---\n\n');
      assert.equal(sections.length, 3);
      assert.match(sections[0], /# Job late .*status=done\)\n\nLATE_BODY/);
      assert.match(sections[1], /# Job early .*status=attention\)\n\nEARLY_BODY\n$/);
      assert.match(sections[2], /# Job burst .*status=done\)\n\nBURST_BODY/);
      assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith('wait-')));
    } finally {
      capture.mock.restore();
      process.exitCode = previousCode;
    }
  }));

async function withPendingBatch({ repo, home }, timeout, run, crashedIds = []) {
  const dir = workspaceStateDir(repo);
  const ids = ['completed', 'pending', ...crashedIds];
  const jobs = ids.map((id) => ({
    id,
    target: 'agy',
    status: 'running',
    pid: crashedIds.includes(id) ? 0 : process.pid,
    result_file: path.join(dir, 'jobs', `${id}.result.md`),
  }));
  updateState((state) => state.jobs.push(...jobs), repo);
  const first = finishJob('completed', 'CACHED_ANSWER\n', { status: 'attention' }, repo);
  const args = [BIN, 'wait', ...ids, '--timeout', timeout];
  const { child, exited } = spawnTracked(process.execPath, args, {
    cwd: repo,
    windowsHide: true,
    env: { ...process.env, COSPAN_HOME: home, COSPAN_CONFIG_DIR: home },
  });
  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && child.exitCode === null) {
      const name = fs.readdirSync(dir).find((item) => item.startsWith(`wait-${child.pid}-`));
      if (name && fs.existsSync(path.join(dir, name, '0.json'))) {
        return await run({ dir, first, child, exited, cache: path.join(dir, name) });
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail('CLI did not cache the completed answer');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
}

test('eviction then timeout preserves answers across CLI retries and cleans up on delivery', () =>
  withTempWorkspace(async (workspace) => {
    const { repo, home } = workspace;
    const retry = () =>
      runCospanInHome(['wait', 'completed', 'pending', '--timeout', '0s'], { cwd: repo, home });
    await withPendingBatch(workspace, '1s', async ({ dir, first, exited }) => {
      updateState((state) => {
        for (let i = 0; i <= MAX_RETAINED_JOBS; i++) {
          state.jobs.push({
            id: `newer-${i}`,
            status: 'done',
            finished_at: first.finished_at,
            completed_seq: ++state.completed_seq,
          });
        }
      }, repo);
      assert.equal(fs.existsSync(first.result_file), false);
      assert.ok(!loadState(repo).jobs.some((job) => job.id === first.id));
      const timedOut = await exited;
      assert.equal(timedOut.code, 2, timedOut.stderr);
      assert.deepEqual(JSON.parse(timedOut.stdout).completed_ids, ['completed']);
      assert.doesNotMatch(timedOut.stdout, /CACHED_ANSWER/);
      const again = retry();
      assert.equal(again.code, 2, again.stderr);
      assert.deepEqual(JSON.parse(again.stdout).pending_ids, ['pending']);
      const caches = () => fs.readdirSync(dir).filter((name) => name.startsWith('wait-'));
      assert.equal(caches().length, 1);
      finishJob('pending', 'LATE_ANSWER\n', { status: 'done' }, repo);
      const delivered = retry();
      assert.equal(delivered.code, 5, delivered.stderr);
      assert.match(delivered.stdout, /# Job completed .*status=attention\)\n\nCACHED_ANSWER/);
      assert.match(delivered.stdout, /# Job pending .*status=done\)\n\nLATE_ANSWER/);
      assert.equal(caches().length, 0);
    });
  }));

test('evicted crash survives repeated timeout handoffs until its sibling finishes (exit 3)', () =>
  withTempWorkspace(async (workspace) => {
    const { repo, home } = workspace;
    const args = ['wait', 'completed', 'pending', 'crash', 'recovered', '--timeout', '20ms'];
    const retry = () => runCospanInHome(args, { cwd: repo, home });
    const run = async ({ dir, first, exited }) => {
      updateState((state) => {
        for (let i = 0; i < MAX_RETAINED_JOBS; i++) {
          state.jobs.push({ id: `other-${i}`, status: 'done', finished_at: first.finished_at });
        }
      }, repo);
      assert.ok(!loadState(repo).jobs.some((job) => ['crash', 'recovered'].includes(job.id)));
      const timedOut = await exited;
      assert.equal(timedOut.code, 2, timedOut.stderr);
      const again = retry();
      assert.equal(again.code, 2, again.stderr);
      const summary = JSON.parse(again.stdout);
      assert.deepEqual(summary.pending_ids, ['pending']);
      assert.equal(summary.jobs.find((job) => job.job_id === 'crash').status, 'crashed');

      // A later authoritative record must supersede the cached crash inference.
      const recovered = {
        id: 'recovered',
        target: 'agy',
        status: 'running',
        pid: process.pid,
        result_file: path.join(dir, 'jobs', 'recovered.result.md'),
      };
      updateState((state) => state.jobs.push(recovered), repo);
      finishJob('recovered', 'RECOVERED_ANSWER\n', { status: 'done' }, repo);
      finishJob('pending', 'SIBLING_ANSWER\n', { status: 'done' }, repo);
      const delivered = retry();
      assert.equal(delivered.code, 3, delivered.stderr);
      assert.match(delivered.stdout, /Job crash .*finished with status crashed/);
      assert.match(delivered.stdout, /# Job recovered .*status=done\)\n\nRECOVERED_ANSWER/);
      assert.match(delivered.stdout, /# Job pending .*status=done\)\n\nSIBLING_ANSWER/);
    };
    await withPendingBatch(workspace, '1s', run, ['crash', 'recovered']);
  }));

test('cleanup bounds retry caches by age and count without expiring live waits', () =>
  withTempWorkspace(({ repo }) => {
    const dir = workspaceStateDir(repo);
    const makeCache = () => fs.mkdtempSync(path.join(dir, `wait-${process.pid}-`));
    const active = makeCache();
    fs.utimesSync(active, 1, 1);
    const retries = Array.from({ length: 17 }, (_, index) => {
      const cache = makeCache();
      const marker = path.join(cache, 'retry');
      fs.writeFileSync(marker, '');
      const at = new Date(Date.now() - index * 1000);
      fs.utimesSync(marker, at, at);
      return cache;
    });
    const retained = listBatchCaches(dir);
    assert.deepEqual(retained.active, [active]);
    assert.deepEqual(retained.retries, retries.slice(0, 16));
    assert.equal(fs.existsSync(retries[16]), false);
    fs.utimesSync(path.join(retries[0], 'retry'), 1, 1);
    assert.equal(listBatchCaches(dir).retries.length, 15);
    assert.equal(fs.existsSync(retries[0]), false);
    assert.equal(fs.existsSync(active), true);
  }));

test(
  'SIGTERM releases only the interrupted batch and a later wait sweeps abandoned caches',
  { skip: process.platform === 'win32' },
  () =>
    withTempWorkspace(async (workspace) => {
      const { repo, home } = workspace;
      await withPendingBatch(workspace, '10s', async ({ dir, child, exited, cache }) => {
        const active = fs.mkdtempSync(path.join(dir, `wait-${process.pid}-`));
        fs.writeFileSync(path.join(active, '0'), 'active');
        child.kill('SIGTERM');
        await exited;
        assert.equal(child.signalCode, 'SIGTERM');
        assert.equal(fs.existsSync(cache), false);
        const abandoned = fs.mkdtempSync(path.join(dir, `wait-${child.pid}-`));
        fs.writeFileSync(path.join(abandoned, '0'), 'abandoned');
        finishJob('pending', 'finished\n', { status: 'done' }, repo);
        const res = runCospanInHome(['wait', 'completed', 'pending'], { cwd: repo, home });
        assert.equal(res.code, 5, res.stderr);
        assert.equal(fs.existsSync(abandoned), false);
        assert.equal(fs.readFileSync(path.join(active, '0'), 'utf8'), 'active');
      });
    })
);

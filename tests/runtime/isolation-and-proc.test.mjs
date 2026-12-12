import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { cmdCancel } from '../../src/cli/lifecycle.mjs';
import { listGlobalRepos } from '../../src/hosts/sidebar/global-index.mjs';
import { deleteBoardJob, listWorkspaceBoard } from '../../src/hosts/sidebar/state.mjs';
import { getDriver } from '../../src/runtime/drivers/index.mjs';
import { parseLinuxProcStat } from '../../src/runtime/jobs/linux-proc.mjs';
import {
  isProcessIdentityAlive,
  processTable,
  stopExecution,
} from '../../src/runtime/jobs/process-tree.mjs';
import { isJobAlive, liveJobStatus, pidAlive } from '../../src/runtime/jobs/store.mjs';
import { runStreaming } from '../../src/runtime/jobs/stream-worker.mjs';
import { buildJobArtifactPaths } from '../../src/runtime/jobs/worker-shared.mjs';
import { seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';

const pid = process.pid;
const identity = { pid, born: 'ticks:123' };

function statLine(state, start) {
  return `${pid} (worker) ${state} 1 ${pid} ${Array(16).fill('0').join(' ')} ${start}\n`;
}

test('Linux zombie and reused workers leave the running board and allow deletion', async (t) => {
  await withTempWorkspace(async ({ repo }) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const read = fs.readFileSync;
    let stat = statLine('Z', 123);
    assert.equal(parseLinuxProcStat(stat).state, 'Z');
    assert.equal(pidAlive(pid), true);
    const mock = t.mock.method(fs, 'readFileSync', (file, ...args) =>
      file === `/proc/${pid}/stat` ? stat : read(file, ...args)
    );
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      for (const [id, state, start, worker] of [
        ['zombie', 'Z', 123, identity],
        ['legacy-zombie', 'Z', 123, null],
        ['reused', 'S', 124, identity],
      ]) {
        stat = statLine(state, start);
        const job = { id, status: 'running', pid, worker_identity: worker, cwd: repo };
        seedTrajectory(repo, [job]);
        assert.equal(isJobAlive(job), false, id);
        assert.equal(liveJobStatus(job), 'crashed', id);
        assert.equal(listWorkspaceBoard(repo).jobs[0].status, 'crashed', id);
        assert.equal(listWorkspaceBoard(repo, { limit: 0 }).jobs.length, 0, id);
        const [summary] = listGlobalRepos(repo).repos;
        assert.equal(summary.running, 0, id);
        assert.deepEqual(summary.counts.job, { total: 1, running: 0 }, id);
        assert.equal(deleteBoardJob(repo, id).ok, true, id);
      }
      stat = statLine('S', 123);
      assert.equal(isJobAlive({ pid, worker_identity: identity }), true);
      const active = { status: 'running', pid, worker_identity: identity, cwd: repo };
      seedTrajectory(repo, [{ ...active, id: 'flow', target: 'flow' }]);
      const [live] = listGlobalRepos(repo).repos;
      assert.equal(live.running, 1);
      assert.equal(live.counts.flow.running, 1);
      stat = statLine('S', 124);
      const [stale] = listGlobalRepos(repo).repos;
      assert.equal(stale.running, 0);
      assert.equal(stale.counts.flow.running, 0);
      assert.equal(listWorkspaceBoard(repo).jobs[0].status, 'crashed');
    } finally {
      Object.defineProperty(process, 'platform', platform);
      mock.mock.restore();
    }
  });
});

function partialProcessTable(t) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const read = fs.readFileSync;
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...args) =>
    dir === '/proc' ? [String(pid)] : list(dir, ...args)
  );
  t.mock.method(fs, 'readFileSync', (file, ...args) =>
    file === `/proc/${pid}/stat` ? statLine('S', 123) : read(file, ...args)
  );
  assert.equal(processTable().length, 1);
}

test('stream cancellation reports a missing root in a nonempty process table', async (t) => {
  await withTempWorkspace(async ({ repo, home }) => {
    partialProcessTable(t);
    const job = { id: 'missing-root', ...buildJobArtifactPaths(home, 'missing-root') };
    const controller = new AbortController();
    const run = runStreaming({
      binary: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      driver: getDriver('codex'),
      signal: controller.signal,
      env: { ...process.env, COSPAN_CONFIG_DIR: home, COSPAN_STARTUP_GATE: '0' },
      budget: 5000,
      job,
      cwd: repo,
      update({ target_pid }) {
        assert.ok(target_pid && target_pid !== pid);
        controller.abort();
      },
    });
    let cleanupWarning;
    await assert.rejects(run, (error) => {
      assert.equal(error.reason, 'canceled');
      cleanupWarning = error.native?.cleanup_warning;
      assert.ok(cleanupWarning);
      return true;
    });
    const snapshot = JSON.parse(fs.readFileSync(job.progress_file, 'utf8'));
    assert.equal(snapshot.cleanup_verified, false);
    assert.ok(snapshot.warnings.includes(cleanupWarning));
  });
});

async function checkCancelReport(t, { native, progress, expectWarning }) {
  await withTempWorkspace(async ({ repo, home }) => {
    partialProcessTable(t);
    const cwd = process.cwd();
    const job = { id: 'marker', status: 'running', pid, ...buildJobArtifactPaths(home, 'marker') };
    seedTrajectory(repo, [job]);
    const stderr = t.mock.method(process.stderr, 'write', () => true);
    // Node's test runner also writes binary protocol records to stdout.
    const stdout = t.mock.method(process.stdout, 'write');
    try {
      process.chdir(repo);
      const cancel = cmdCancel({ _: [job.id] });
      if (progress) fs.writeFileSync(job.progress_file, JSON.stringify(progress));
      else assert.equal(fs.existsSync(job.progress_file), false);
      fs.writeFileSync(
        job.result_file + '.status.json',
        JSON.stringify({ status: 'canceled', native })
      );
      seedTrajectory(repo, [{ ...job, pid: null }]);
      await cancel;
      assert.equal(stderr.mock.callCount(), expectWarning ? 1 : 0);
      const output = stdout.mock.calls.filter((call) => typeof call.arguments[0] === 'string');
      assert.equal(output.length, expectWarning ? 0 : 1);
    } finally {
      process.chdir(cwd);
    }
  });
}

test('cancel reads worker cleanup warnings even without a progress snapshot', (t) =>
  checkCancelReport(t, { native: { cleanup_warning: 'missing_root' }, expectWarning: true }));

test('cancel uses the structured cleanup result when only progress reports it', (t) =>
  checkCancelReport(t, { progress: { cleanup_verified: false }, expectWarning: true }));

test('unrelated warning text cannot override verified cleanup', (t) =>
  checkCancelReport(t, {
    progress: { cleanup_verified: true, warnings: ['Descendant cleanup could not be verified.'] },
    expectWarning: false,
  }));

test('missing inspection preserves liveness but cannot authorize a signal', async (t) => {
  assert.equal(isProcessIdentityAlive(pid, identity, { getProcessIdentity: () => null }), true);
  const kill = t.mock.method(process, 'kill', () => {});
  const group = t.mock.fn();
  const root = { pid: pid + 1, born: 'ticks:10', group: pid + 1 };
  const child = { pid: pid + 2, born: 'ticks:11', group: root.pid, parent: root.pid };
  for (const rows of [null, [{ ...root, born: 'unknown' }]]) {
    const result = await stopExecution(root, [child], () => rows, 0, group);
    assert.equal(result.verified, false);
  }
  assert.equal(kill.mock.callCount(), 0);
  assert.equal(group.mock.callCount(), 0);

  const reused = { ...child, born: 'ticks:99' };
  const snapshots = [[root, reused], [root, reused], [reused]];
  const result = await stopExecution(root, [child], () => snapshots.shift(), 0, group);
  assert.equal(result.verified, true);
  assert.equal(group.mock.callCount(), 0);
  assert.deepEqual(
    kill.mock.calls.map((c) => c.arguments),
    [
      [root.pid, 'SIGTERM'],
      [root.pid, 'SIGKILL'],
    ]
  );
});

test('cancel warns about unverified cleanup after worker settlement', async (t) => {
  await withTempWorkspace(async ({ repo, home }) => {
    const cwd = process.cwd();
    const job = { id: 'test-cancel', status: 'running', pid, spec_file: path.join(home, 'spec') };
    fs.writeFileSync(job.spec_file, '{}');
    seedTrajectory(repo, [job]);
    const stderr = t.mock.method(process.stderr, 'write', () => true);
    try {
      process.chdir(repo);
      // Fail the current inspection, independently of earlier calls in this process.
      const list = fs.readdirSync;
      t.mock.method(fs, 'readdirSync', (dir, ...args) =>
        dir === '/proc' ? [] : list(dir, ...args)
      );
      const spawn = childProcess.spawnSync;
      const mock = t.mock.method(childProcess, 'spawnSync', (cmd, ...args) =>
        ['ps', 'powershell', 'wmic'].includes(cmd) ? { status: 1 } : spawn(cmd, ...args)
      );
      syncBuiltinESMExports();
      t.after(() => {
        mock.mock.restore();
        syncBuiltinESMExports();
      });
      assert.equal(processTable(), null);
      stderr.mock.resetCalls();
      const cancel = cmdCancel({ _: [job.id] });
      assert.equal(fs.existsSync(job.spec_file + '.cancel'), true);
      // The numeric PID is still live, but no longer belongs to this worker.
      seedTrajectory(repo, [
        { ...job, status: 'canceled', worker_identity: { ...identity, pid: pid + 1 } },
      ]);
      await cancel;
      assert.equal(stderr.mock.callCount(), 1);
    } finally {
      process.chdir(cwd);
    }
  });
});

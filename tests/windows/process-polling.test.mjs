import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { MAX_RETAINED_JOBS } from '../../src/runtime/jobs/contract.mjs';
import { processIdentity, stopExecution } from '../../src/runtime/jobs/process-tree.mjs';
import {
  liveJobStatus,
  updateTrajectoryState,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import { requestSafeJobCancellation } from '../../src/runtime/jobs/tree.mjs';
import { wireWorkerCancelSignal } from '../../src/runtime/jobs/worker-shared.mjs';
import { withTempWorkspace } from '../helpers/sidebar.mjs';

const born = '2026-12-12T10:00:00.0000000Z';
const reused = '2026-12-12T10:00:01.0000000Z';

function mockWindows(t, snapshot) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const original = childProcess.spawnSync;
  let queries = 0;
  const runner = t.mock.method(childProcess, 'spawnSync', (cmd, args, opts) => {
    if (cmd !== 'powershell') return original(cmd, args, opts);
    assert.equal(opts.windowsHide, true);
    queries++;
    return { status: 0, stdout: snapshot(queries) };
  });
  Object.defineProperty(process, 'platform', { value: 'win32' });
  syncBuiltinESMExports();
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    runner.mock.restore();
    syncBuiltinESMExports();
  });
  return () => queries;
}

test('Windows state writes, polling and owner checks avoid repeated CIM queries', async (t) => {
  await withTempWorkspace(({ repo }) => {
    const dir = workspaceStateDir(repo);
    const pid = process.pid;
    const job = {
      id: 'active',
      status: 'running',
      pid,
      worker_identity: { pid, born },
      spec_file: path.join(dir, 'jobs', 'active.spec.json'),
      result_file: path.join(dir, 'jobs', 'active.result.md'),
    };
    let current = born;
    let clock = 0;
    t.mock.method(performance, 'now', () => clock);
    const queries = mockWindows(t, () => {
      assert.equal(fs.existsSync(path.join(dir, 'state.lock')), false);
      clock += 4000;
      return `${pid} 1 ${current}`;
    });
    updateTrajectoryState(dir, (s) => s.jobs.push(job));
    updateTrajectoryState(dir, (s) => {
      for (let i = 0; i < MAX_RETAINED_JOBS; i++) s.jobs.push({ id: String(i), status: 'done' });
    });
    assert.equal(queries(), 0);
    const ownerIdentity = processIdentity(pid);
    const guard = wireWorkerCancelSignal(job.spec_file, null, { ownerPid: pid, ownerIdentity });
    try {
      for (let i = 0; i < 25; i++) {
        guard.checkCancel();
        assert.equal(liveJobStatus(job), 'running');
        clock += 100;
      }
      assert.equal(guard.controller.signal.aborted, false);
      assert.equal(queries(), 1);
      const gone = t.mock.method(process, 'kill', () => {
        throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      });
      assert.equal(liveJobStatus(job), 'crashed', 'a cached match cannot mask a dead PID');
      gone.mock.restore();
      assert.equal(queries(), 1);
      clock += 6000;
      assert.equal(liveJobStatus(job), 'running');
      assert.equal(queries(), 2, 'a passive match must expire');
      current = reused;
      const refusal = requestSafeJobCancellation(job.id, repo);
      assert.match(refusal.error, /reused PID/u);
      assert.equal(fs.existsSync(job.spec_file + '.cancel'), false);
      assert.equal(queries(), 3, 'cancellation must use one fresh pre-lock snapshot');
      assert.equal(liveJobStatus(job), 'crashed');
      assert.equal(queries(), 4, 'confirm a mismatched birth time before reporting a crash');
      fs.writeFileSync(job.result_file + '.status.json', '{"status":"done"}');
      assert.equal(liveJobStatus(job), 'done');
      assert.equal(queries(), 4);
    } finally {
      guard.dispose();
    }
  });
});

test('Windows stopExecution polls PIDs and rechecks birth before escalation', async (t) => {
  const pid = process.pid + 100;
  const queries = mockWindows(t, (n) => `${pid} 1 ${n === 1 ? born : reused}`);
  const signals = [];
  const realKill = process.kill;
  t.mock.method(process, 'kill', (target, signal) => {
    if (target !== pid) return realKill(target, signal);
    if (signal) signals.push(signal);
    return true;
  });
  const group = t.mock.fn();
  const result = await stopExecution({ pid, born }, [], undefined, 100, group);
  assert.equal(result.verified, true);
  assert.equal(queries(), 2);
  assert.deepEqual(signals, ['SIGTERM']);
  assert.equal(group.mock.callCount(), 1);
});

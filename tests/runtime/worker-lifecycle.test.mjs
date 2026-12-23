import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getDriver } from '../../src/runtime/drivers/index.mjs';
import { readGitDiff } from '../../src/runtime/flow/git-delta.mjs';
import { JOB_EXIT_CODES } from '../../src/runtime/jobs/contract.mjs';
import { readObservation } from '../../src/runtime/jobs/diagnostics.mjs';
import { gitPorcelain } from '../../src/runtime/jobs/envelope.mjs';
import { loadState, repoRoot, workspaceStateDir } from '../../src/runtime/jobs/store.mjs';
import { runStreaming } from '../../src/runtime/jobs/stream-worker.mjs';
import {
  buildJobArtifactPaths,
  recordWorkerFailure,
  runWorkerLifecycle,
} from '../../src/runtime/jobs/worker-shared.mjs';
import { cmdWorker } from '../../src/runtime/jobs/worker.mjs';
import { COSPAN_BIN, FAKE_FILES, rmTree } from '../helpers/windows.mjs';

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-worker-'));
  const cwd = process.cwd();
  const { env, exitCode } = process;
  t.after(() => {
    process.chdir(cwd);
    process.env = env;
    process.exitCode = exitCode;
    rmTree(dir);
  });
  process.env = {
    ...env,
    COSPAN_HOME: dir,
    COSPAN_CONFIG_DIR: dir,
    COSPAN_STARTUP_GATE: '0',
    ...Object.fromEntries(
      Object.entries(FAKE_FILES).map(([k, v]) => [k.toUpperCase() + '_BIN', v])
    ),
  };
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace);
  process.chdir(workspace);
  const root = repoRoot();
  const stateDir = workspaceStateDir(root);
  const id = 'worker-test';
  const job = {
    id,
    target: 'codex',
    pid: process.pid,
    status: 'running',
    ...buildJobArtifactPaths(path.join(stateDir, 'jobs'), id),
  };
  const spec = {
    id,
    target: job.target,
    binary: FAKE_FILES.codex,
    root,
    cwd: root,
    prompt: 'hello',
    timeout: '10s',
    ...overrides,
  };
  fs.writeFileSync(job.spec_file, JSON.stringify(spec));
  const stateFile = path.join(stateDir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ jobs: [job], sessions: {} }));
  return { root, job, stateFile, marker: job.result_file + '.status.json' };
}

function mockSpawnSync(t, intercept) {
  const original = childProcess.spawnSync;
  const mock = t.mock.method(
    childProcess,
    'spawnSync',
    (cmd, args, options) => intercept(cmd, args, options, original) ?? original(cmd, args, options)
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
}

// Keep cleanup verification independent of host ps permissions and short-lived CIM queries.
function mockVerifiedCleanup(t) {
  const spawn = t.mock.method(childProcess, 'spawn');
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  mockSpawnSync(t, (cmd) => {
    if (cmd !== 'ps' && cmd !== 'powershell') return;
    const child = spawn.mock.calls.at(-1)?.result;
    const pids = [process.pid];
    if (child?.pid && child.exitCode === null) pids.push(child.pid);
    const born = '2026-12-01T00:00:00Z';
    const rows = pids.map((pid) =>
      cmd === 'ps' ? `${pid} 1 ${pid} S ${born}` : `${pid} 1 ${born}`
    );
    return { status: 0, stdout: rows.join('\n') };
  });
}

for (const readonly of [false, true]) {
  test(`non-Git workspace finishes cleanly with readonly=${readonly}`, async (t) => {
    const { job, root, marker } = fixture(t, { readonly, permissions: 'restricted' });
    mockVerifiedCleanup(t);
    const logs = t.mock.method(process.stderr, 'write', () => true);
    await cmdWorker(job.id);
    const [finished] = loadState(root).jobs;
    assert.equal(finished.status, 'done');
    assert.equal(finished.warnings, false);
    assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).warnings, false);
    assert.equal(Object.hasOwn(finished, 'changed_files_count'), false);
    assert.equal(fs.existsSync(job.progress_file), false);
    const result = fs.readFileSync(job.result_file, 'utf8');
    assert.match(result, /Status: DONE/);
    assert.doesNotMatch(result, /\[cospan (warning|workspace delta)\]/);
    assert.ok(!logs.mock.calls.some(({ arguments: [s] }) => /git status failed/.test(s)));
  });
}

test('a command exit 1 stays visible until clean completion removes progress', async (t) => {
  const { job, root } = fixture(t, { env: { FAKE_CODEX_NO_MATCH: '1' } });
  childProcess.execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  mockVerifiedCleanup(t);
  let snapshot;
  const unlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', (file) => {
    if (file === job.progress_file) snapshot = readObservation(job);
    return unlink(file);
  });
  await cmdWorker(job.id);
  const [finished] = loadState(root).jobs;
  assert.equal(finished.status, 'done');
  assert.equal(finished.warnings, false);
  assert.equal(finished.changed_files_count, 0);
  assert.equal(fs.existsSync(job.progress_file), false);
  assert.deepEqual(snapshot.warnings, []);
  const [activity] = snapshot.recent_activities;
  assert.equal(activity.status, 'error');
  assert.equal(activity.input_preview, 'rg missing');
  assert.equal(activity.output_preview, 'exit 1');
});

test('a failed file_change keeps diagnostics after turn.completed and exit 0', async (t) => {
  const { job, root, marker } = fixture(t, {
    env: { FAKE_CODEX_NO_MATCH: '1', FAKE_CODEX_FAILED_EDIT: '1' },
  });
  mockVerifiedCleanup(t);
  await cmdWorker(job.id);
  const [finished] = loadState(root).jobs;
  assert.equal(finished.status, 'done');
  assert.equal(finished.native.exit_code, 0);
  assert.equal(finished.warnings, true);
  assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).warnings, true);
  assert.match(fs.readFileSync(job.events_file, 'utf8'), /"turn.completed"/);
  assert.ok(fs.existsSync(job.progress_file));
  const snapshot = readObservation(job);
  assert.equal(snapshot.warnings.length, 1);
  assert.match(snapshot.warnings[0], /File change failed/);
  const [command, edit] = snapshot.recent_activities;
  assert.equal(command.output_preview, 'exit 1');
  assert.equal(edit.tool, 'file_change');
  assert.equal(edit.status, 'error');
  assert.match(edit.input_preview, /example\.mjs/);
  assert.equal(edit.output_preview, 'Patch context did not match');
});

test('a recovered stream error still flags the job and keeps diagnostics', async (t) => {
  const { job, root } = fixture(t, {
    env: { FAKE_CODEX_NO_MATCH: '1', FAKE_CODEX_RECONNECT: '1' },
  });
  mockVerifiedCleanup(t);
  await cmdWorker(job.id);
  const [finished] = loadState(root).jobs;
  assert.equal(finished.status, 'done');
  assert.equal(finished.warnings, true);
  assert.deepEqual(readObservation(job).warnings, ['Reconnecting... 1/5']);
});

test('readonly delta warns about unexpected writes and concurrent edits', async (t) => {
  const { job, root } = fixture(t, {
    readonly: true,
    permissions: 'restricted',
    env: { FAKE_CODEX_TOUCH_FILE: 'changed.txt' },
  });
  childProcess.execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  mockVerifiedCleanup(t);
  await cmdWorker(job.id);
  const [finished] = loadState(root).jobs;
  assert.equal(finished.status, 'done');
  assert.equal(finished.warnings, true);
  assert.ok(fs.existsSync(job.progress_file));
  const result = fs.readFileSync(job.result_file, 'utf8');
  assert.match(result, /Job ran with --readonly.*unexpected write.*concurrent edits/);
  assert.match(result, /--worktree or separate checkouts/);
  assert.match(result, /- \?\? changed\.txt/);
});

test('Git launch failures and status errors remain actionable', (t) => {
  const { root } = fixture(t);
  let failure;
  mockSpawnSync(t, () => failure);
  const logs = t.mock.method(process.stderr, 'write', () => true);
  for (const [cause, result, expectWorktree = false] of [
    ['ENOENT', { error: { code: 'ENOENT' } }],
    ['exit 128', { status: 128, stderr: 'fatal: Unable to create index.lock' }],
    ['exit 1', { status: 1, stderr: 'fatal: not a git repository' }],
    ['exit 128', { status: 128, stderr: 'fatal: not a git repository' }, true],
  ]) {
    failure = result;
    assert.equal(gitPorcelain(root, { expectWorktree }), null);
    assert.ok(logs.mock.calls.at(-1).arguments[0].includes(`git status failed (${cause})`));
  }
});

test('startup failure disposes guards even when onFinally throws', async (t) => {
  const { job, stateFile, marker } = fixture(t);
  const term = process.listeners('SIGTERM');
  const interrupt = process.listeners('SIGINT');
  const poll = t.mock.method(globalThis, 'setInterval', () => ({}));
  const clear = t.mock.method(globalThis, 'clearInterval');
  const write = fs.writeFileSync;
  let fail = true;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (fail && file === `${stateFile}.tmp-${process.pid}`) {
      fail = false;
      throw Object.assign(new Error('startup disk full'), { code: 'ENOSPC' });
    }
    return write(file, ...rest);
  });
  const run = t.mock.fn();
  await assert.rejects(
    runWorkerLifecycle(job.id, {
      run,
      onFinally() {
        throw new Error('finalizer failed');
      },
    }),
    /finalizer failed/
  );
  assert.equal(run.mock.callCount(), 0);
  assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).status, 'error');
  assert.match(fs.readFileSync(job.result_file, 'utf8'), /startup disk full/);
  assert.equal(poll.mock.callCount(), 1);
  assert.ok(clear.mock.calls.some(({ arguments: [timer] }) => timer === poll.mock.calls[0].result));
  assert.deepEqual(process.listeners('SIGTERM'), term);
  assert.deepEqual(process.listeners('SIGINT'), interrupt);
});

test('late failure preserves the committed answer, marker and exit code', (t) => {
  const { job, root, marker } = fixture(t);
  fs.writeFileSync(job.result_file, 'original answer');
  for (const status of ['done', 'attention', 'canceled', 'error']) {
    const original = JSON.stringify({ status, native: { original: true } });
    fs.writeFileSync(marker, original);
    assert.equal(loadState(root).jobs[0].status, 'running');
    recordWorkerFailure(job.id, new Error('index failed'), root);
    assert.equal(fs.readFileSync(job.result_file, 'utf8'), 'original answer');
    assert.equal(fs.readFileSync(marker, 'utf8'), original);
    assert.equal(process.exitCode, JOB_EXIT_CODES[status]);
  }
});

for (const [status, reason] of [
  ['error', 'target_error'],
  ['canceled', 'canceled'],
  ['attention', 'hard_timeout'],
]) {
  test(`index failure after publishing ${status} retains its exit code`, (t) => {
    const { job, root, stateFile, marker } = fixture(t);
    if (status === 'attention') {
      job.conversation_id = 'resumable';
      fs.writeFileSync(stateFile, JSON.stringify({ jobs: [job], sessions: {} }));
    }
    const rename = fs.renameSync;
    let published;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (to !== stateFile) return rename(from, to);
      published = fs.readFileSync(marker, 'utf8');
      throw Object.assign(new Error('index disk full'), { code: 'ENOSPC' });
    });
    recordWorkerFailure(job.id, Object.assign(new Error('run failed'), { reason }), root);
    assert.equal(JSON.parse(published).status, status);
    assert.equal(fs.readFileSync(marker, 'utf8'), published);
    assert.equal(loadState(root).jobs[0].status, 'running');
    assert.equal(process.exitCode, JOB_EXIT_CODES[status]);
  });
}

test('failure before marker publication still propagates', (t) => {
  const { job, root, marker } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === marker) throw new Error('cannot commit marker');
    return rename(from, to);
  });
  assert.throws(() => recordWorkerFailure(job.id, new Error('run failed'), root), /cannot commit/);
});

const largePrompt = 'x'.repeat(2 * 1024 * 1024);

test('background worker rejects a valid turn.completed after an early stdin close', async (t) => {
  const { job, marker } = fixture(t, {
    prompt: largePrompt,
    env: { FAKE_CODEX_CLOSE_STDIN_EARLY: '1' },
  });
  await cmdWorker(job.id);
  const final = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.match(fs.readFileSync(job.events_file, 'utf8'), /"turn.completed"/);
  assert.equal(final.status, 'error');
  assert.equal(final.reason, 'stdin_error');
  assert.match(fs.readFileSync(job.result_file, 'utf8'), /failed to write prompt to codex/);
  assert.equal(process.exitCode, JOB_EXIT_CODES.error);
});

function streamOptions(job, controller) {
  return {
    binary: process.execPath,
    args: [FAKE_FILES.codex, 'exec', '--json', '-'],
    cwd: process.cwd(),
    job,
    driver: getDriver('codex'),
    signal: controller.signal,
    budget: 5000,
    stdinText: largePrompt,
    env: { ...process.env, FAKE_CODEX_CLOSE_STDIN_EARLY: '1' },
    update() {},
    conversation() {},
  };
}

for (const reason of ['canceled', 'hard_timeout']) {
  test(`${reason} takes precedence over a truncated prompt`, async (t) => {
    const { job } = fixture(t);
    const controller = new AbortController();
    const opts = streamOptions(job, controller);
    // Keep the target alive after it has written a complete reply.
    opts.args.unshift('--import', 'data:text/javascript,setTimeout(()=>{},10000)');
    if (reason === 'canceled') opts.conversation = () => controller.abort();
    else opts.budget = 1000;
    await assert.rejects(runStreaming(opts), { reason });
    if (reason === 'hard_timeout') {
      assert.match(fs.readFileSync(job.events_file, 'utf8'), /"turn.completed"/);
    }
  });
}

test('git status timeout is bounded and warns about unverified changes', async (t) => {
  const { job, marker } = fixture(t);
  mockSpawnSync(t, (cmd, args, options, spawnSync) => {
    if (cmd !== 'git' || !args.includes('status')) return;
    assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 4 * 1024 * 1024);
    const started = Date.now();
    const result = spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},8000)'], options);
    assert.equal(result.error?.code, 'ETIMEDOUT');
    assert.ok(Date.now() - started < 5000);
    return result;
  });
  const logs = t.mock.method(process.stderr, 'write', () => true);
  await cmdWorker(job.id);
  assert.ok(
    logs.mock.calls.some(({ arguments: [line] }) => /git status failed.*ETIMEDOUT/.test(line))
  );
  assert.match(fs.readFileSync(job.result_file, 'utf8'), /Workspace changes could not be verified/);
  assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).warnings, true);
});

test('flow retains a truncated summary when git diff exceeds 4 MiB', (t) => {
  const { root } = fixture(t);
  const git = (...args) =>
    childProcess.execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  const emptyTree = git('write-tree').trim();
  fs.writeFileSync('large.txt', 'large diff line\n'.repeat(270000));
  git('add', '--', 'large.txt');
  const summary = readGitDiff(root, emptyTree, ['large.txt']);
  assert.match(summary, /^diff --git a\/large\.txt b\/large\.txt/);
  assert.match(summary, /\+large diff line/);
  assert.match(summary, /\.\.\. \[diff truncated\]$/);
  assert.ok(Buffer.byteLength(summary) < 25 * 1024);
});

for (const channel of ['signal', 'marker']) {
  test(`pending ${channel} cancellation prevents spawn without a startup gate`, async (t) => {
    const { job } = fixture(t);
    const controller = new AbortController();
    const opts = streamOptions(job, controller);
    opts.update = t.mock.fn();
    if (channel === 'signal') controller.abort();
    else fs.writeFileSync(job.spec_file + '.cancel', 'cancel');
    await assert.rejects(runStreaming(opts), { reason: 'canceled' });
    assert.equal(opts.update.mock.callCount(), 0);
  });
}

for (const cancelAt of [1, 2]) {
  test(
    `SIGTERM during synchronous git status #${cancelAt} cancels the worker`,
    { skip: process.platform === 'win32' },
    (t) => {
      const { job, root, marker } = fixture(t);
      // Only the isolated CLI worker sees this shim. No cancel file or AbortController injection.
      const script = [
        '#!/bin/sh',
        'if [ "$2" != status ]; then PATH="$REAL_PATH" exec git "$@"; fi',
        'if [ -f first-status ]; then n=2; else n=1; touch first-status; fi',
        `if [ "$n" = ${cancelAt} ]; then kill -TERM "$PPID"; fi`,
        'exit 0',
      ];
      fs.writeFileSync(path.join(root, 'git'), script.join('\n') + '\n', { mode: 0o755 });
      const worker = childProcess.spawnSync(process.execPath, [COSPAN_BIN, '_worker', job.id], {
        cwd: root,
        env: { ...process.env, REAL_PATH: process.env.PATH, PATH: `${root}:${process.env.PATH}` },
        windowsHide: true,
        timeout: 15000,
        encoding: 'utf8',
      });
      assert.equal(worker.status, JOB_EXIT_CODES.canceled, worker.stderr);
      assert.equal(fs.existsSync(job.spec_file + '.cancel'), false);
      assert.equal(Boolean(loadState(root).jobs[0].target_pid), cancelAt === 2);
      assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).status, 'canceled');
    }
  );

  test(`cancel during git status #${cancelAt} prevents spawn or commit`, async (t) => {
    const { job, root, marker } = fixture(t);
    let calls = 0;
    mockSpawnSync(t, (cmd, args) => {
      if (cmd !== 'git' || !args.includes('status')) return;
      if (++calls === cancelAt) fs.writeFileSync(job.spec_file + '.cancel', 'cancel');
      return { status: 0, stdout: '' };
    });
    await cmdWorker(job.id);
    assert.equal(calls, cancelAt);
    assert.equal(Boolean(loadState(root).jobs[0].target_pid), cancelAt === 2);
    assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).status, 'canceled');
    assert.equal(process.exitCode, JOB_EXIT_CODES.canceled);
  });
}

test(
  'unavailable inspection signals only a live owned POSIX group and reports uncertainty',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { job } = fixture(t);
    const controller = new AbortController();
    const opts = streamOptions(job, controller);
    const readDir = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (dir, ...rest) =>
      dir === '/proc' ? [] : readDir(dir, ...rest)
    );
    mockSpawnSync(t, (cmd) => (cmd === 'ps' ? { status: 1 } : undefined));
    const kill = t.mock.method(process, 'kill');
    let pid;
    opts.update = ({ target_pid }) => {
      pid = target_pid;
      controller.abort();
    };
    await assert.rejects(runStreaming(opts), (error) => {
      assert.equal(error.reason, 'canceled');
      assert.match(error.native.cleanup_warning, /could not be verified/);
      return true;
    });
    const groups = () => kill.mock.calls.filter((call) => call.arguments[0] < 0);
    assert.equal(groups()[0].arguments[0], -pid);
    assert.equal(groups()[0].arguments[1], 'SIGTERM');
    const signaled = groups().length;
    const normal = streamOptions(job, new AbortController());
    normal.env = process.env;
    normal.stdinText = 'hello';
    const result = await runStreaming(normal);
    assert.equal(groups().length, signaled);
    assert.match(result.observationWarnings.join(' '), /could not be verified/);
  }
);

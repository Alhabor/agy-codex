import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { boundSnapshot } from '../../src/runtime/observation.mjs';
import { timeoutRecovery } from '../../src/runtime/jobs/diagnostics.mjs';
import { loadState } from '../../src/runtime/jobs/store.mjs';
import { launchDetachedJob } from '../../src/runtime/jobs/worker.mjs';
import { seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';
import {
  buildChildEnv,
  COSPAN_BIN,
  FAKE_FILES,
  runCospan,
  spawnTracked,
} from '../helpers/windows.mjs';

const send = ['send', '--to', 'codex'];
const fork = ['fork', '--id', 'parent'];
const network = 'sandbox_workspace_write.network_access=true';
const parent = {
  id: 'parent',
  target: 'codex',
  status: 'done',
  conversation_id: 'original-thread',
  model: 'astra', // A resolved slug can also be a shortcut in the current configuration.
  effort: 'high',
  permissions: 'restricted',
  timeout: '15s',
};

function withJobs(check) {
  return withTempWorkspace(({ repo, home }) => {
    const env = buildChildEnv({
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      COSPAN_NO_UPDATE_CHECK: '1',
      GIT_CEILING_DIRECTORIES: path.dirname(repo),
      ...Object.fromEntries(
        Object.entries(FAKE_FILES).map(([id, bin]) => [id.toUpperCase() + '_BIN', bin])
      ),
    });
    const run = (args, code = 0, extra = {}, cwd = repo) => {
      const result = runCospan(args, { cwd, env: { ...env, ...extra } });
      assert.equal(result.code, code, args.join(' ') + '\n' + result.stderr + result.stdout);
      return result;
    };
    const jobs = () => loadState(repo).jobs;
    const read = (command, id, code = 0) => JSON.parse(run([command, id], code).stdout);
    return check({ repo, home, env, run, jobs, read });
  });
}

test('two overlapping forks get independent threads and continue resumes only the child', () =>
  withJobs(async ({ repo, env, run, jobs, read }) => {
    const plan = run([...send, '--readonly', '--restricted', '--wait', '--prompt', 'Compare']);
    const source = jobs().at(-1);
    assert.ok(plan.stdout.includes('codex resume ' + source.conversation_id));
    const start = (prompt) => {
      const args = [
        'fork',
        '--id',
        source.id,
        '--writable',
        '--worktree',
        '--json',
        '--prompt',
        prompt,
      ];
      return spawnTracked(process.execPath, [COSPAN_BIN, ...args], {
        cwd: repo,
        env: { ...env, FAKE_CODEX_DELAY_MS: '1250' },
        windowsHide: true,
      }).exited;
    };
    const launched = await Promise.all([start('Design A'), start('Design B')]);
    const ids = launched.filter((r) => r.code === 0).map((r) => JSON.parse(r.stdout).job_id);
    const receipts = ids.length ? run(['wait', ...ids, '--timeout', '30s']).stdout : '';
    for (const result of launched) {
      assert.equal(result.code, 0, result.stderr);
      const info = JSON.parse(result.stdout);
      assert.equal(info.conversation_id, null);
      assert.equal(info.resume_command, undefined);
      assert.equal(info.forked_from, source.id);
      assert.equal(info.forked_from_conversation, source.conversation_id);
      assert.equal(info.worktree, true);
    }
    const children = ids.map((id) => read('status', id));
    assert.equal(new Set([source, ...children].map((job) => job.conversation_id)).size, 3);
    const laterStart = Math.max(...children.map((job) => Date.parse(job.execution_started_at)));
    const firstFinish = Math.min(...children.map((job) => Date.parse(job.finished_at)));
    assert.ok(laterStart < firstFinish, 'both fork workers should execute concurrently');
    for (const child of children) {
      const spec = JSON.parse(fs.readFileSync(child.spec_file, 'utf8'));
      const observation = read('observe', child.id);
      assert.equal(spec.conversation_id, null);
      assert.match(child.conversation_id, /^codex-fork-/u);
      for (const info of [spec, child, observation]) {
        assert.equal(info.forked_from, source.id);
        assert.equal(info.forked_from_conversation, source.conversation_id);
        assert.ok(!info.continued_from);
        assert.equal(info.worktree, true);
        assert.equal(info.readonly, false);
        assert.equal(info.permissions, 'restricted');
      }
      assert.equal(observation.resume_command, 'codex resume ' + child.conversation_id);
      assert.ok(receipts.includes(observation.resume_command));
    }
    assert.match(receipts, /independent branch forked from a prior session/);
    assert.match(receipts, /Codex-managed Git worktree/);
    assert.doesNotMatch(receipts, /codex resume codex-thread-999/);
    const [child] = children;
    const follow = run([
      'continue',
      '--id',
      child.id,
      '--worktree',
      '--wait',
      '--prompt',
      'Refine A',
    ]);
    assert.ok(follow.stdout.includes('resumed=true thread=' + child.conversation_id));
    assert.match(follow.stdout, /worktree=true/);
    assert.match(follow.stderr, /worktree=managed/);
    assert.equal(jobs().at(-1).continued_from, child.id);
    assert.equal(jobs().at(-1).forked_from, undefined);
    assert.equal(read('status', source.id).conversation_id, source.conversation_id);
  }));

test('fork by ID, last and restart reject a live continuation of the source thread', () =>
  withJobs(({ repo, run, jobs }) => {
    seedTrajectory(repo, [parent]);
    run([...fork, '--wait', '--prompt', 'Branch']);
    const branch = jobs().at(-1);
    // Make the parent thread the most recent finished session again.
    const resume = ['continue', '--id', parent.id, '--prompt', 'Follow up'];
    run([...resume, '--wait']);
    const start = run([...resume, '--json'], 0, { FAKE_CODEX_DELAY_MS: '2500' });
    const owner = JSON.parse(start.stdout).job_id;
    try {
      const busy = new RegExp(owner + '.*running.*' + parent.conversation_id);
      const before = jobs().length;
      for (const args of [
        [...fork, '--prompt', 'Too early'],
        ['fork', '--last', '--prompt', 'Still too early'],
        ['restart', branch.id],
      ]) {
        assert.match(run(args, 1).stderr, busy);
      }
      // Direct worker registration must recheck under the lock, even without CLI preflight.
      assert.throws(
        () =>
          launchDetachedJob({
            cwd: repo,
            target: 'codex',
            forkFromConversationId: parent.conversation_id,
            forkedFrom: parent.id,
            explicitConfigPath: path.join(repo, 'must-not-be-read.json'),
          }),
        busy
      );
      assert.equal(jobs().length, before);
    } finally {
      run(['wait', owner, '--timeout', '30s']);
    }
    run(['restart', branch.id, '--wait']);
    assert.equal(jobs().at(-1).forked_from_conversation, parent.conversation_id);
  }));

test('fork retains the answer but fails without a distinct nonempty child ID', () =>
  withJobs(({ repo, run, jobs, read }) => {
    seedTrajectory(repo, [parent]);
    for (const id of ['missing', '   ', parent.conversation_id]) {
      const result = run([...fork, '--wait', '--prompt', 'Keep this answer'], 3, {
        FAKE_CODEX_FORK_THREAD: id,
      });
      const job = jobs().at(-1);
      assert.equal(job.status, 'error');
      assert.equal(job.reason, 'invalid_fork_session');
      assert.equal(job.conversation_id, null);
      assert.equal(loadState(repo).sessions[job.id], undefined);
      assert.equal(job.usage.output_tokens, 30);
      assert.match(result.stdout, /did not yield a distinct child session ID/);
      assert.match(result.stdout, /Assistant response:[\s\S]*Keep this answer/);
      assert.doesNotMatch(result.stdout, /codex resume original-thread/);
      const observation = read('observe', job.id, 3);
      assert.equal(observation.recovery.continue, null);
      assert.equal(observation.resume_command, undefined);
      assert.equal(observation.reason, job.reason);
    }
  }));

test('bare fork --last skips newer unsupported jobs and restart replays the failed branch', () =>
  withJobs(({ repo, run, jobs, read }) => {
    seedTrajectory(repo, [
      parent,
      { ...parent, id: 'in-flight', status: 'running', pid: process.pid, conversation_id: 'other' },
      { ...parent, id: 'no-thread', conversation_id: null },
      { ...parent, id: 'other-target', target: 'agy' },
    ]);
    const file = path.join(repo, 'original view.png');
    fs.writeFileSync(file, 'original');
    const flags = ['--worktree', '--image', 'original view.png', '--allow-network', '--goal-only'];
    const failed = run(
      [
        'fork',
        '--last',
        ...flags,
        '--effort',
        'persistent',
        '--timeout',
        '12h',
        '--wait',
        '--prompt',
        'Keep  exact\nwording',
      ],
      3,
      { FAKE_CODEX_FAIL: '1' }
    );
    assert.match(failed.stdout, /Simulated codex turn failure/);
    const first = jobs().at(-1);
    assert.equal(first.status, 'error');
    assert.match(first.conversation_id, /^codex-fork-/);
    for (const hint of [read('observe', first.id, 3).recovery, timeoutRecovery(first)]) {
      assert.ok(hint.continue.startsWith('cospan continue --id ' + first.id));
      assert.doesNotMatch(hint.continue, /--worktree/);
      assert.match(hint.note, /Partial edits.*managed Git worktree.*Inspect it before continuing/);
      assert.match(hint.note, /--worktree.*continue.*brand-new checkout/);
      assert.ok(hint.restart.startsWith('cospan restart ' + first.id));
    }
    assert.match(timeoutRecovery(first).continue, /--effort persistent --timeout 12h/);
    const replay = run(['restart', first.id, '--wait']);
    const second = jobs().at(-1);
    assert.equal(second.restarted_from, first.id);
    assert.notEqual(second.conversation_id, first.conversation_id);
    for (const job of [first, second]) {
      const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
      assert.equal(spec.conversation_id, null);
      assert.equal(spec.model, parent.model);
      for (const info of [job, spec, read('observe', job.id, job === first ? 3 : 0)]) {
        assert.equal(info.forked_from, parent.id);
        assert.equal(info.forked_from_conversation, parent.conversation_id);
        assert.equal(info.worktree, true);
        assert.equal(info.allow_network, true);
        assert.equal(info.creative, true);
        assert.deepEqual(info.images, [fs.realpathSync.native(file)]);
        assert.equal(info.persistent_lane, true);
        assert.equal(info.timeout, '12h');
      }
      assert.equal(job.model, parent.model);
      assert.equal(job.effort, 'persistent');
    }
    assert.match(replay.stderr, /worktree=managed, timeout=12h \(persistent lane\)/);
    assert.match(replay.stdout, /forked_from=original-thread/);
    assert.match(replay.stdout, /worktree=true/);
    assert.match(replay.stdout, /images=.*original view.png/);
    assert.ok(replay.stdout.includes(network));
    assert.match(replay.stdout, /independent branch forked from a prior session/);
    assert.match(replay.stdout, /creative and architectural autonomy/);
    assert.ok(replay.stdout.includes('[Goal]\nKeep  exact\nwording'));
    assert.doesNotMatch(replay.stdout, /delegation context|Pre-existing dirty workspace paths/);
    assert.match(run(['restart', first.id, '--readonly'], 1).stderr, /--worktree.*--readonly/);
  }));

test('Guardian forces restricted sends, survives restart and never leaks to a later turn', () =>
  withJobs(({ repo, home, run, read, jobs }) => {
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ permissions: 'unrestricted' })
    );
    fs.writeFileSync(path.join(repo, 'view.png'), 'original');
    const flags = [
      '--approve-for-me',
      '--worktree',
      '--allow-network',
      '--add-dir',
      '.',
      '-i',
      'view.png',
    ];
    const launched = run([...send, ...flags, '--json', '--prompt', 'Render'], 0, {
      FAKE_CODEX_DELAY_MS: '1500',
    });
    const info = JSON.parse(launched.stdout);
    const id = info.job_id;
    let receipt;
    try {
      const live = read('observe', id, 2);
      assert.equal(live.approve_for_me, true);
      assert.equal(live.worktree, true);
      const active = run(['fork', '--id', id, '--prompt', 'Too early'], 1);
      assert.match(active.stderr, /still running/);
    } finally {
      receipt = run(['wait', id, '--timeout', '30s']);
    }
    assert.equal(info.approve_for_me, true);
    assert.equal(info.permissions, 'restricted');
    assert.match(run(['status']).stdout, /worktree=managed, approval=guardian/);
    const replay = run(['restart', id, '--wait']);
    assert.match(replay.stderr, /worktree=managed, approval=guardian/);
    for (const [job, output] of [
      [jobs()[0], receipt.stdout],
      [jobs()[1], replay.stdout],
    ]) {
      const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
      for (const record of [job, spec, read('status', job.id), read('observe', job.id)]) {
        assert.equal(record.permissions, 'restricted');
        assert.equal(record.approve_for_me, true);
        assert.equal(record.worktree, true);
      }
      assert.match(output, /bypass=false sandbox=workspace-write/);
      assert.match(output, /approve_for_me=true/);
      assert.match(output, /worktree=true/);
      assert.match(output, /Codex-managed Git worktree, separate from the main checkout/);
      assert.ok(output.includes(network));
      assert.match(output, /add_dirs=/);
      assert.doesNotMatch(output, /approval_policy|Pre-existing dirty workspace paths/);
    }
    for (const flag of ['--readonly', '--unrestricted']) {
      assert.match(run(['restart', id, flag], 1).stderr, /--approve-for-me/);
    }
    for (const command of ['continue', 'fork']) {
      const next = run([command, '--id', id, '--wait', '--prompt', 'Next pass']);
      assert.match(next.stdout, /approval_policy="never"/);
      assert.doesNotMatch(
        next.stdout,
        /worktree=true|approve_for_me=true|add_dirs=|network_access/
      );
      assert.equal(jobs().at(-1).worktree, false);
      assert.equal(jobs().at(-1).approve_for_me, false);
    }
    // No network, creative or directory flags to incidentally force restricted permissions.
    const guardian = run([...send, '--approve-for-me', '--wait', '--prompt', 'Run local tools']);
    assert.match(guardian.stderr, /permissions=restricted.*approval=guardian/);
    assert.match(guardian.stdout, /bypass=false sandbox=workspace-write/);
    assert.doesNotMatch(guardian.stdout, /approval_policy=/);
  }));

test('read-only Codex sends and inherited turns never bypass the sandbox', () =>
  withJobs(({ repo, home, run, jobs }) => {
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ permissions: 'unrestricted' })
    );
    const review = [...send, '--readonly', '--prompt', 'Review'];
    const initial = run([...review, '--wait']);
    assert.match(initial.stdout, /bypass=false sandbox=read-only/);
    const [source] = jobs();
    assert.equal(source.permissions, 'restricted');
    const resume = ['continue', '--id', source.id, '--prompt', 'Inspect'];
    const branch = ['fork', '--id', source.id, '--prompt', 'Compare'];
    const replay = ['restart', source.id];
    for (const args of [review, resume, branch, replay]) {
      assert.match(run([...args, '--unrestricted'], 1).stderr, /--readonly.*--unrestricted/);
    }
    assert.equal(jobs().length, 1);
    // Legacy records may have persisted the old unrestricted config alongside readonly.
    const saved = JSON.parse(fs.readFileSync(source.spec_file, 'utf8'));
    fs.writeFileSync(source.spec_file, JSON.stringify({ ...saved, permissions: 'unrestricted' }));
    seedTrajectory(repo, [{ ...source, permissions: 'unrestricted' }]);
    for (const args of [resume, branch, replay]) {
      const { stdout } = run([...args, '--wait']);
      assert.match(stdout, /bypass=false/);
      assert.match(stdout, args === replay ? /sandbox=read-only/ : /sandbox_mode="read-only"/);
      const result = jobs().at(-1);
      for (const item of [result, JSON.parse(fs.readFileSync(result.spec_file, 'utf8'))]) {
        assert.equal(item.readonly, true);
        assert.equal(item.permissions, 'restricted');
      }
    }
  }));

test('fork inherits read-only access, supports model overrides and honors raw prompts', () =>
  withJobs(({ repo, run, jobs }) => {
    seedTrajectory(repo, [{ ...parent, readonly: true }]);
    const review = run([
      ...fork,
      '--model',
      'custom/new',
      '--effort',
      'low',
      '--raw',
      '--wait',
      '--prompt',
      'Review only',
    ]);
    assert.match(review.stdout, /codex_model=custom\/new.*sandbox_mode="read-only"/);
    assert.match(review.stdout, /model_reasoning_effort="low"/);
    assert.match(review.stdout, /prompt_echo=Review only/);
    assert.doesNotMatch(review.stdout, /delegation context|independent branch/);
    assert.match(run([...fork, '--worktree', '--prompt', 'Oops'], 1).stderr, /--readonly/);
    const implement = run([
      'continue',
      '--id',
      parent.id,
      '--writable',
      '--wait',
      '--prompt',
      'Implement the agreed design',
    ]);
    assert.match(implement.stdout, /sandbox_mode="workspace-write"/);
    assert.equal(jobs().at(-1).readonly, false);
    assert.equal(jobs().at(-1).permissions, 'restricted');
  }));

test('unsupported commands, incompatible grants and unstable sources fail before dispatch', () =>
  withJobs(({ run, repo, jobs, home }) => {
    const seeded = [
      parent,
      { ...parent, id: 'no-thread', conversation_id: null },
      { ...parent, id: 'other', target: 'agy' },
      { ...parent, id: 'flow', target: 'flow', conversation_id: null },
    ];
    seedTrajectory(repo, seeded);
    const ask = ['ask', '--to', 'codex'];
    const resume = ['continue', '--id', parent.id];
    const agy = ['send', '--to', 'agy'];
    for (const [args, error] of [
      [['fork'], /--id.*--last/],
      [[...fork, '--last'], /--id.*--last/],
      [[...fork, '--to', 'codex'], /--to.*--last/],
      [['fork', '--id', 'no-thread'], /no recorded session.*fork/],
      [['fork', '--id', 'other'], /agy.*does not support fork.*Codex/],
      [['fork', '--id', 'flow'], /Cannot fork a flow.*Codex child job/],
      [['fork', '--last', '--to', 'agy', '--effort', 'persistent'], /persistent.*codex.*agy/],
      [[...fork, '--add-dir', '.'], /--add-dir.*codex exec fork.*cospan send/],
      [[...fork, '--goal-only', '--raw'], /--creative.*--raw/],
      [[...fork, '--restricted', '--unrestricted'], /--restricted.*--unrestricted/],
      [[...fork, '--readonly', '--unrestricted'], /--readonly.*--unrestricted/],
      [[...fork, '--writable', '--readonly'], /--writable.*--readonly/],
      [[...fork, '--writable', '--unrestricted'], /--writable.*--unrestricted/],
      [[...fork, '--readonly', '--allow-network'], /--allow-network.*--readonly/],
      [[...fork, '--timeout', '121m'], /maximum 120m/],
      [[...fork, '--effort', 'persistent', '--timeout', '13h'], /maximum 12h/],
      [[...ask, '--worktree'], /--worktree.*ask/],
      [[...agy, '--worktree'], /agy.*does not support --worktree/],
      [[...agy, '--approve-for-me'], /agy.*does not support --approve-for-me/],
      [[...send, '--approve-for-me', '--readonly'], /--approve-for-me.*--readonly/],
      [[...send, '--approve-for-me', '--unrestricted'], /--approve-for-me.*--unrestricted/],
      [[...send, '--approve-for-me', '--full-access'], /--approve-for-me.*--unrestricted/],
    ]) {
      const rejected = run([...args, '--prompt', 'test'], 1);
      assert.match(rejected.stderr, error);
    }
    for (const command of [fork, resume, ask]) {
      const result = run([...command, '--approve-for-me', '--prompt', 'test'], 1);
      assert.match(result.stderr, /--approve-for-me.*initial.*cospan send/);
    }
    for (const command of [fork, resume, send]) {
      const result = run([...command, '--worktree', '--readonly', '--prompt', 'test'], 1);
      assert.match(result.stderr, /--worktree.*--readonly/);
    }
    const outside = run([...send, '--worktree', '--prompt', 'test'], 1, {}, home);
    assert.match(outside.stderr, /--worktree requires a Git repository/);
    assert.deepEqual(jobs(), seeded);
  }));

test('bounded observations retain turn settings with oversized diagnostics', () => {
  const snapshot = boundSnapshot({
    worktree: true,
    approve_for_me: true,
    service_tier: 'fast',
    native: Array(2000).fill('large'),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot) + '\n') <= 8192);
  assert.equal(snapshot.approve_for_me, true);
  assert.equal(snapshot.worktree, true);
  assert.equal(snapshot.service_tier, 'fast');
});

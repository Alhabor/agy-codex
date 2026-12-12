import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadState } from '../../src/runtime/jobs/store.mjs';
import { runFlowCospan } from '../helpers/flow.mjs';
import { seedTrajectory, withTempWorkspace, withTempWorkspaces } from '../helpers/sidebar.mjs';
import {
  buildChildEnv,
  COSPAN_BIN,
  FAKE_FILES,
  runCospan,
  spawnTracked,
} from '../helpers/windows.mjs';

function withRecoveryJobs(extraJobs, check) {
  return withTempWorkspace(({ repo, home }) => {
    const env = buildChildEnv({
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      COSPAN_NO_UPDATE_CHECK: '1',
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    });
    const spec = {
      target: 'codex',
      prompt: 'Original task',
      cwd: repo,
      readonly: false,
      permissions: 'unrestricted',
      timeout: '15s',
    };
    const specFile = path.join(home, 'job-A.spec.json');
    fs.writeFileSync(specFile, JSON.stringify(spec));
    const source = {
      ...spec,
      id: 'job-A',
      status: 'done',
      conversation_id: 'conv-1',
      spec_file: specFile,
    };
    const file = seedTrajectory(repo, [source, ...extraJobs]);
    const run = (args) => runCospan(args, { cwd: repo, env });
    const jobs = () => JSON.parse(fs.readFileSync(file, 'utf8')).jobs;
    return check({ run, jobs, file, repo, env });
  });
}

const running = {
  id: 'job-B',
  target: 'codex',
  status: 'running',
  pid: process.pid,
  conversation_id: 'conv-1',
};

test('continue --last and --id reject a busy conversation without writing state or spawning', () =>
  withRecoveryJobs([running], ({ run, file }) => {
    const before = fs.readFileSync(file, 'utf8');
    for (const selector of [['--last'], ['--id', 'job-A']]) {
      const result = run(['continue', ...selector, '--prompt', 'Follow up', '--wait']);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /job-B.*running.*conv-1/);
      assert.equal(fs.readFileSync(file, 'utf8'), before);
    }
    assert.deepEqual(fs.readdirSync(path.join(path.dirname(file), 'jobs')), []);
  }));

test('racing continues admit one worker and apply tighter access to the resumed driver', () =>
  withRecoveryJobs(
    [
      { ...running, id: 'other-target', target: 'agy' },
      { ...running, id: 'other-session', conversation_id: 'conv-2' },
      { ...running, id: 'stale', pid: 0 },
    ],
    async ({ jobs, repo, env }) => {
      const start = () => {
        const args = ['continue', '--id', 'job-A', '--prompt', 'Follow up', '--wait'];
        return spawnTracked(process.execPath, [COSPAN_BIN, ...args, '--readonly', '--restricted'], {
          cwd: repo,
          env: { ...env, FAKE_CODEX_DELAY_MS: '750' },
          windowsHide: true,
        }).exited;
      };
      const results = await Promise.all([start(), start()]);
      const [accepted, rejected] = results.sort((a, b) => a.code - b.code);
      assert.equal(accepted.code, 0, accepted.stderr);
      assert.equal(rejected.code, 1, rejected.stderr);
      const resumed = jobs().filter((job) => job.continued_from === 'job-A');
      assert.equal(resumed.length, 1);
      assert.ok(rejected.stderr.includes(resumed[0].id), rejected.stderr);
      assert.match(rejected.stderr, /conv-1/);
      assert.equal(resumed[0].readonly, true);
      assert.equal(resumed[0].permissions, 'restricted');
      assert.match(accepted.stdout, /bypass=false.*resumed=true.*sandbox_mode="read-only"/);
    }
  ));

function runFlowRace(repo, home, firstCwd, secondCwd) {
  const flow = path.join(repo, 'race.mjs');
  fs.writeFileSync(
    flow,
    `import { agent } from 'cospan/flow';
export default async ({ prompt }) => {
  const turn = await agent('codex/sol', { readonly: true }).run(prompt);
  const results = await Promise.allSettled([
    turn.continue('first', ${JSON.stringify({ cwd: firstCwd })}),
    turn.continue('second', ${JSON.stringify({ cwd: secondCwd })}),
  ]);
  return results.map(r => r.status === 'fulfilled'
    ? 'completed ' + r.value.jobId
    : 'rejected ' + r.reason.message).join('\\n');
};`
  );
  const result = runFlowCospan(['flow', flow, '--foreground', '--prompt', 'Start'], {
    cwd: repo,
    env: {
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    },
  });
  assert.equal(result.code, 0, result.stderr);
  return result;
}

test('concurrent flow turn.continue() calls admit exactly one resumed worker', () =>
  withTempWorkspace(({ repo, home }) => {
    const result = runFlowRace(repo, home);
    const jobs = loadState(repo).jobs.filter((job) => job.target === 'codex');
    const [source, resumed] = jobs;
    assert.equal(jobs.length, 2, result.stdout);
    assert.ok(source.conversation_id);
    assert.equal(resumed.continued_from, source.id);
    assert.equal(resumed.conversation_id, source.conversation_id);
    assert.equal(resumed.status, 'done');
    assert.ok(result.stdout.includes(`completed ${resumed.id}`), result.stdout);
    assert.ok(result.stdout.includes(`rejected job ${resumed.id}`), result.stdout);
    assert.ok(result.stdout.includes(source.conversation_id), result.stdout);
  }));

test('concurrent flow continuations cannot move a session to a different repository root', () =>
  withTempWorkspaces(2, ({ repos: [repo, other], home }) => {
    const local = path.join(repo, 'subdir');
    fs.mkdirSync(local);
    const result = runFlowRace(repo, home, other, local);
    const jobs = loadState(repo).jobs.filter((job) => job.target === 'codex');
    assert.equal(loadState(other).jobs.length, 0, result.stdout);
    assert.equal(jobs.length, 2, result.stdout);
    const [source, resumed] = jobs;
    assert.equal(resumed.cwd, local);
    assert.equal(resumed.continued_from, source.id);
    assert.equal(resumed.conversation_id, source.conversation_id);
    assert.equal(resumed.status, 'done');
    assert.ok(result.stdout.includes(`completed ${resumed.id}`), result.stdout);
    assert.match(result.stdout, /rejected .*different repository root/);
    assert.ok(result.stdout.includes(source.conversation_id), result.stdout);
  }));

test('restart tightens both access settings and inherits both when flags are omitted', () =>
  withRecoveryJobs([], ({ run, jobs }) => {
    function restart(id, ...flags) {
      const result = run(['restart', id, '--wait', ...flags]);
      assert.equal(result.code, 0, result.stderr);
      const job = jobs().at(-1);
      assert.equal(job.restarted_from, id);
      return { job, stdout: result.stdout };
    }

    const tightened = restart('job-A', '--readonly', '--restricted');
    assert.equal(tightened.job.readonly, true);
    assert.equal(tightened.job.permissions, 'restricted');
    assert.match(tightened.stdout, /bypass=false sandbox=read-only resumed=false/);
    assert.match(tightened.stdout, /Access mode: READ-ONLY/);

    const inherited = restart(tightened.job.id);
    assert.equal(inherited.job.readonly, true);
    assert.equal(inherited.job.permissions, 'restricted');
    assert.match(inherited.stdout, /bypass=false sandbox=read-only/);

    const original = restart('job-A');
    assert.equal(original.job.readonly, false);
    assert.equal(original.job.permissions, 'unrestricted');
    assert.match(original.stdout, /bypass=true sandbox=default/);
  }));

test('continue and restart reject conflicting permissions before launching', () =>
  withRecoveryJobs([], ({ run, jobs }) => {
    for (const args of [
      ['restart', 'job-A'],
      ['continue', '--last', '--prompt', 'Follow up'],
    ]) {
      const result = run([...args, '--restricted', '--unrestricted', '--wait']);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /cannot combine .*--restricted.*--unrestricted/);
    }
    assert.equal(jobs().length, 1);
  }));

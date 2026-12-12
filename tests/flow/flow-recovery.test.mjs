import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { diagnosticPacket, timeoutRecovery } from '../../src/runtime/jobs/diagnostics.mjs';
import { loadState } from '../../src/runtime/jobs/store.mjs';
import { runFlowCospan } from '../helpers/flow.mjs';
import { withTempWorkspace } from '../helpers/sidebar.mjs';
import { FAKE_FILES } from '../helpers/paths.mjs';

function withFlowWorkspace(check) {
  return withTempWorkspace(({ repo, home }) => {
    const env = {
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      COSPAN_PARENT_JOB_ID: '',
      COSPAN_FLOW_ID: '',
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    };
    const run = (args) => runFlowCospan(args, { cwd: repo, env });
    return check({ repo, home, env, run });
  });
}

test('flow spawn tightens worker access and rejects conflicting or looser permissions', () =>
  withFlowWorkspace(({ repo, home, env, run }) => {
    env.COSPAN_FLOW_ROSTER = path.join(home, 'test.roster.json');
    const roster = (permissions) =>
      fs.writeFileSync(
        env.COSPAN_FLOW_ROSTER,
        JSON.stringify({
          repo_root: repo,
          permissions,
          workers: { coder: { name: 'coder', target: 'agy', readonly: false } },
        })
      );
    const spawn = (...flags) =>
      run(['flow', 'spawn', 'coder', '--json', '--prompt', 'PROSE_TASK', ...flags]);
    roster('unrestricted');
    const start = spawn('--restricted', '--readonly');
    assert.equal(start.code, 0, start.stderr);
    const result = JSON.parse(start.stdout);
    const wait = run(['wait', result.job_id, '--timeout', '15s']);
    assert.equal(wait.code, 0, wait.stdout + wait.stderr);
    assert.equal(result.permissions, 'restricted');
    assert.equal(result.readonly, true);
    const [job] = loadState(repo).jobs;
    const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
    assert.equal(spec.permissions, 'restricted');
    assert.equal(spec.readonly, true);

    const conflict = spawn('--restricted', '--unrestricted');
    assert.equal(conflict.code, 1);
    assert.match(conflict.stderr, /cannot combine/);
    roster('restricted');
    const loosen = spawn('--unrestricted');
    assert.equal(loosen.code, 1);
    assert.match(loosen.stderr, /unrestricted.*restricted/);
    roster(null);
    const config = path.join(home, 'restricted.json');
    fs.writeFileSync(config, JSON.stringify({ permissions: 'restricted' }));
    assert.equal(spawn('--config', config, '--unrestricted').code, 1);
    assert.equal(loadState(repo).jobs.length, 1);
  }));

test('child --config cannot loosen the parent COSPAN_CONFIG permission ceiling', () =>
  withFlowWorkspace(({ repo, home, env, run }) => {
    env.COSPAN_CONFIG = path.join(home, 'parent.json');
    env.COSPAN_FLOW_ROSTER = path.join(home, 'roster.json');
    const child = path.join(home, 'child.json');
    fs.writeFileSync(env.COSPAN_CONFIG, JSON.stringify({ permissions: 'restricted' }));
    fs.writeFileSync(child, JSON.stringify({ permissions: 'unrestricted' }));
    fs.writeFileSync(
      env.COSPAN_FLOW_ROSTER,
      JSON.stringify({
        repo_root: repo,
        workers: { coder: { name: 'coder', target: 'agy' } },
      })
    );
    const args = ['flow', 'spawn', 'coder', '--json', '--prompt', 'PROSE_TASK', '--config', child];
    const results = [run(args), run([...args, '--unrestricted'])];
    for (const res of results) {
      if (!res.code) run(['wait', JSON.parse(res.stdout).job_id, '--timeout', '15s']);
    }
    assert.equal(results[0].code, 0, results[0].stderr);
    assert.equal(JSON.parse(results[0].stdout).permissions, 'restricted');
    assert.equal(results[1].code, 1, results[1].stdout);
    assert.match(results[1].stderr, /unrestricted.*restricted/);
    assert.equal(loadState(repo).jobs.length, 1);
  }));

test('flow recovery preserves explicit permissions, config and a reserved flow name', () =>
  withFlowWorkspace(({ repo, run }) => {
    const dir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'list.mjs'), 'export default () => ({ blocked: true });');
    const config = path.join(repo, 'custom config.json');
    fs.writeFileSync(config, '{}');
    const res = run([
      'flow',
      'run',
      '--restricted',
      '--config',
      'custom config.json',
      '--foreground',
      '--prompt',
      'go',
      '--',
      'list',
    ]);
    assert.equal(res.code, 5, res.stdout + res.stderr);
    const [job] = loadState(repo).jobs;
    const observe = run(['observe', job.id]);
    assert.equal(observe.code, 5, observe.stderr);
    assert.equal(
      JSON.parse(observe.stdout).recovery.rerun,
      `cospan flow run --restricted --config '${fs.realpathSync(config)}' --prompt "..." -- list`
    );
    const fromSpec = diagnosticPacket({ id: job.id, target: 'flow', spec_file: job.spec_file });
    assert.equal(fromSpec.recovery.rerun, JSON.parse(observe.stdout).recovery.rerun);
    const restart = run(['restart', job.id]);
    assert.equal(restart.code, 1);
    assert.ok(restart.stderr.includes(fromSpec.recovery.rerun), restart.stderr);
    for (const flow_specifier of ['list', 'trace', 'spawn', 'run', 'start', '--help']) {
      const recovery = timeoutRecovery({
        id: 'flow-demo',
        target: 'flow',
        flow_specifier,
        permissions: 'unrestricted',
      });
      assert.equal(
        recovery.rerun,
        `cospan flow run --unrestricted --prompt "..." -- ${flow_specifier}`
      );
    }
  }));

test('timeout recovery keeps millisecond precision and caps the suggested budget', () => {
  const job = {
    id: 'flow-timeout',
    target: 'flow',
    flow_specifier: 'trace',
    reason: 'hard_timeout',
    timeout: '200ms',
    permissions: 'restricted',
  };
  const hint = timeoutRecovery(job);
  assert.equal(hint.suggested_timeout, '400ms');
  assert.match(hint.rerun, /flow run --restricted --timeout 400ms .* -- trace$/);
  assert.equal(timeoutRecovery({ ...job, timeout: '750ms' }).suggested_timeout, '1500ms');
  const capped = timeoutRecovery({ ...job, timeout: '120m' });
  assert.equal(capped.suggested_timeout, '120m');
  assert.equal(capped.at_timeout_ceiling, true);
  assert.match(timeoutRecovery({ ...job, target: 'agy' }).restart, /--timeout 400ms$/);
});

test('child timeout diagnostics identify the step and never enlarge the parent flow budget', () =>
  withFlowWorkspace(({ repo, run }) => {
    const file = path.join(repo, 'slow-step.mjs');
    fs.writeFileSync(
      file,
      `
      import { agent } from 'cospan/flow';
      const worker = agent('agy/gemini-4-neon', { readonly: true, timeout: '200ms' });
      export default () => worker.run('TRIGGER_HANG_STEP');
    `
    );
    const result = run(['flow', file, '--foreground', '--timeout', '30s', '--prompt', 'go']);
    assert.equal(result.code, 3, result.stdout + result.stderr);
    const jobs = loadState(repo).jobs;
    const parent = jobs.find((j) => j.target === 'flow');
    const step = jobs.find((j) => j.parent_job_id === parent.id);
    assert.equal(step.timeout, '200ms');
    assert.equal(parent.reason, 'step_timeout', result.stdout);
    assert.ok(result.stdout.includes(`Flow step ${step.id} (agy) timed out after 200ms`));
    const obs = run(['observe', parent.id]);
    assert.equal(obs.code, 3, obs.stderr);
    const { recovery } = JSON.parse(obs.stdout);
    assert.equal(recovery.step_job_id, step.id);
    assert.equal(recovery.step_timeout, step.timeout);
    assert.equal(recovery.suggested_timeout, '400ms');
    assert.equal(recovery.at_timeout_ceiling, false);
    assert.ok(recovery.inspect.includes(`cospan result ${step.id}`));
    assert.doesNotMatch(recovery.rerun, /--unrestricted/);
    assert.doesNotMatch(recovery.note, /120m/);
    const [, ...args] = recovery.rerun.match(/'[^']*'|"[^"]*"|\S+/gu);
    const retry = run([
      ...args.slice(0, 2),
      '--json',
      ...args.slice(2).map((arg) => arg.replace(/^['"]|['"]$/gu, '')),
    ]);
    assert.equal(retry.code, 0, retry.stderr);
    const retried = JSON.parse(retry.stdout);
    assert.equal(run(['wait', retried.job_id, '--timeout', '15s']).code, 3);
    assert.equal(retried.timeout, '30s');
  }));

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../../src/cli/args.mjs';
import {
  diagnosticPacket,
  readObservation,
  timeoutRecovery,
} from '../../src/runtime/jobs/diagnostics.mjs';
import { boundSnapshot } from '../../src/runtime/observation.mjs';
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
    const run = (args, overrides = {}) =>
      runCospan(args, { cwd: repo, env: { ...env, ...overrides } });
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

const codexSend = ['send', '--to', 'codex', '--prompt', 'Match the references'];
const network = 'sandbox_workspace_write.network_access=true';

function checked(run, args, expected = 0) {
  const result = run(args);
  assert.equal(result.code, expected, result.stderr + result.stdout);
  return result;
}

function checkReceipt(output, id) {
  const takeover = 'Take over interactively: codex resume ' + id;
  assert.equal(output.split(takeover).length, 2, output);
  assert.ok(output.includes('<!-- interactive_resume: codex resume ' + id + ' -->'));
}

test('creative jobs replay original images and scoped grants only on restart', () =>
  withRecoveryJobs([], ({ run, jobs, repo, env }) => {
    const root = fs.realpathSync.native(repo);
    const images = ['front view.png', '侧面.jpg'].map((name) => path.join(root, name));
    for (const file of images) fs.writeFileSync(file, 'original');
    const dirs = [
      path.join(root, 'out'),
      path.join(fs.realpathSync.native(env.COSPAN_HOME), 'more files'),
    ];
    for (const dir of dirs) fs.mkdirSync(dir);
    const flags = [
      '-i',
      'front view.png',
      '--image=侧面.jpg',
      '--add-dir',
      'out',
      '--add-dir',
      dirs[1],
      '--allow-network',
    ];
    assert.equal(parseCliArgs(['send', '--creative']).opts.creative, true);
    const first = checked(run, [...codexSend, '--goal-only', ...flags, '--wait']);
    const original = jobs().at(-1);
    const replay = checked(run, ['restart', original.id, '--wait']);
    const restarted = jobs().at(-1);
    assert.equal(restarted.restarted_from, original.id);
    for (const [job, receipt] of [
      [original, first],
      [restarted, replay],
    ]) {
      const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
      const status = checked(run, ['status', job.id]);
      assert.match(status.stderr, /Take over interactively: codex resume codex-thread-999/);
      const record = JSON.parse(status.stdout);
      assert.equal(record.resume_command, 'codex resume codex-thread-999');
      const snapshot = JSON.parse(checked(run, ['observe', job.id]).stdout);
      assert.equal(snapshot.resume_command, record.resume_command);
      for (const info of [job, spec, record, snapshot, diagnosticPacket(job)]) {
        assert.deepEqual(info.images, images);
        assert.deepEqual(info.add_dirs, dirs);
        assert.equal(info.allow_network, true);
        assert.equal(info.creative, true);
        assert.equal(info.permissions, 'restricted');
      }
      assert.ok(receipt.stdout.includes('images=' + JSON.stringify(images)));
      assert.ok(receipt.stdout.includes('add_dirs=' + JSON.stringify(dirs)));
      assert.ok(receipt.stdout.includes(network));
      assert.match(receipt.stdout, /bypass=false sandbox=workspace-write/);
      assert.match(receipt.stdout, /Pre-existing dirty workspace paths/);
      assert.match(receipt.stdout, /creative and architectural autonomy/);
      assert.match(receipt.stdout, /\[Goal\]\nMatch the references/);
      assert.doesNotMatch(receipt.stdout, /delegation context|Safety guardrails|Begin your final/);
      checkReceipt(receipt.stdout, 'codex-thread-999');
    }

    const next = ['continue', '--id', original.id, '--prompt', 'Refine', '--wait'];
    const followup = checked(run, next);
    assert.doesNotMatch(followup.stdout, /images=|add_dirs=|network_access/);
    assert.deepEqual(jobs().at(-1).images, []);
    assert.deepEqual(jobs().at(-1).add_dirs, []);
    assert.equal(jobs().at(-1).allow_network, false);
    const added = checked(run, [...next, '--image', images[1], '-i', images[0], '--allow-network']);
    assert.ok(added.stdout.includes('images=' + JSON.stringify([...images].reverse())));
    assert.match(added.stdout, /resumed=true.*sandbox_mode="workspace-write"/);
    assert.ok(added.stdout.includes(network));
    const ask = checked(run, [
      'ask',
      '--to',
      'codex',
      '--prompt',
      'Compare',
      '--image',
      images[0],
      '-i',
      images[1],
    ]);
    assert.ok(ask.stdout.includes('images=' + JSON.stringify(images)));
    assert.match(ask.stdout, /bypass=false sandbox=read-only/);
    assert.doesNotMatch(ask.stdout, /network_access|add_dirs=/);

    fs.unlinkSync(images[0]);
    const missing = checked(run, ['restart', original.id], 1);
    assert.match(missing.stderr, /--image.*existing file/);
    assert.equal(jobs().length, 5);
  }));

test('restart pins both images and writable directories when a symlink changes', () =>
  withRecoveryJobs([], ({ run, jobs, repo }) => {
    const firstDir = path.join(repo, 'dirA');
    const secondDir = path.join(repo, 'dirB');
    for (const dir of [firstDir, secondDir]) {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'ref.png'), dir);
    }
    const link = path.join(repo, 'output');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(firstDir, link, type);
    const original = checked(run, [
      ...codexSend,
      '--add-dir',
      'output',
      '--image',
      path.join('output', 'ref.png'),
      '--wait',
    ]);
    const initial = jobs().at(-1);
    fs.unlinkSync(link);
    fs.symlinkSync(secondDir, link, type);
    const replay = checked(run, ['restart', initial.id, '--wait']);
    const dirs = [fs.realpathSync.native(firstDir)];
    const images = [fs.realpathSync.native(path.join(firstDir, 'ref.png'))];
    for (const [job, receipt] of [
      [initial, original],
      [jobs().at(-1), replay],
    ]) {
      const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
      for (const record of [job, spec]) {
        assert.deepEqual(record.add_dirs, dirs);
        assert.deepEqual(record.images, images);
      }
      assert.ok(receipt.stdout.includes('add_dirs=' + JSON.stringify(dirs)));
      assert.ok(receipt.stdout.includes('images=' + JSON.stringify(images)));
    }
  }));

test('unsupported capabilities, invalid paths and conflicting flags fail before dispatch', () =>
  withRecoveryJobs([], ({ run, jobs, repo }) => {
    fs.writeFileSync(path.join(repo, 'file.png'), 'original');
    const resume = ['continue', '--id', 'job-A', '--prompt', 'Follow up'];
    const ask = ['ask', '--to', 'codex', '--prompt', 'Check'];
    for (const [args, error] of [
      [[...codexSend, '--image', 'file.png', '-i', 'gone'], /--image.*existing file.*gone/],
      [[...ask, '--image', '.'], /--image.*existing file/],
      [[...resume, '--image', 'gone'], /--image.*existing file/],
      [[...codexSend, '--image='], /--image.*non-empty/],
      [[...codexSend, '--add-dir', 'none'], /--add-dir.*existing directory/],
      [[...codexSend, '--add-dir', 'file.png'], /--add-dir.*existing directory/],
      [[...resume, '--add-dir', '.'], /codex exec resume.*cospan send.*--add-dir/],
      [[...codexSend, '--creative', '--raw'], /--creative.*--raw/],
      [[...codexSend, '--readonly', '--add-dir', '.'], /--add-dir.*--readonly/],
      [[...codexSend, '--readonly', '--allow-network'], /--allow-network.*--readonly/],
      [[...ask, '--restricted', '--allow-network'], /ask.*read-only.*cospan send --allow-network/],
      [[...ask, '--add-dir', '.'], /ask.*read-only.*cospan send --add-dir/],
      [[...ask, '--unrestricted'], /ask.*read-only.*--unrestricted/],
      [[...resume, '--readonly', '--allow-network'], /--allow-network.*--readonly/],
    ]) {
      assert.match(checked(run, args, 1).stderr, error);
    }
    for (const flags of [['--image', 'file.png'], ['--add-dir', '.'], ['--allow-network']]) {
      const args = ['send', '--to', 'agy', '--prompt', 'test', ...flags];
      const { stderr } = checked(run, args, 1);
      assert.match(stderr, /agy.*does not support.*--to codex/);
      assert.ok(stderr.includes(flags[0]));
    }
    assert.equal(jobs().length, 1);
  }));

test('persistent effort is Codex-only even for custom models and recovery turns', () =>
  withRecoveryJobs([], ({ run, jobs }) => {
    const flags = ['--model', 'custom/model', '--prompt', 'check'];
    const persistent = ['--effort', 'persistent'];
    for (const target of ['agy', 'claude', 'dsh', 'grok']) {
      for (const command of ['send', 'ask']) {
        const args = [command, '--to', target, ...flags, ...persistent];
        const result = checked(run, args, 1);
        assert.match(result.stderr, /--effort persistent.*codex/);
        assert.ok(result.stderr.includes(target));
      }
    }
    checked(run, ['send', '--to', 'agy', ...flags, '--wait']);
    const { id } = jobs().at(-1);
    for (const args of [
      ['continue', '--id', id, '--prompt', 'again'],
      ['restart', id],
    ]) {
      const result = checked(run, [...args, ...persistent], 1);
      assert.match(result.stderr, /--effort persistent.*codex.*agy/);
    }
    assert.equal(jobs().length, 2);
  }));

test('only explicit Codex persistent effort extends the background timeout ceiling', () =>
  withRecoveryJobs([], ({ run, jobs, env, repo }) => {
    const base = [...codexSend, '--model', 'astra'];
    const optIn = [...base, '--effort', 'persistent'];
    const ordinary = checked(run, [...base, '--wait']);
    assert.doesNotMatch(ordinary.stderr, /persistent lane/);
    assert.equal(jobs().at(-1).timeout, '60m');
    checked(run, [...base, '--effort', 'ultra', '--timeout', '120m', '--wait']);
    assert.match(checked(run, [...base, '--timeout', '121m'], 1).stderr, /maximum 120m/);
    assert.match(checked(run, [...optIn, '--timeout', '721m'], 1).stderr, /maximum 12h/);
    const started = checked(run, optIn);
    assert.match(started.stdout, /timeout=4h \(persistent lane\)/);
    const long = jobs().at(-1);
    checked(run, ['wait', long.id, '--timeout', '15s']);
    assert.equal(long.persistent_lane, true);
    assert.equal(long.timeout, '4h');
    const recovery = timeoutRecovery({ ...long, conversation_id: 'session' });
    assert.equal(recovery.suggested_timeout, '8h');
    assert.match(recovery.continue, /--effort persistent --timeout 8h/);

    const resume = ['continue', '--id', long.id, '--prompt', 'Another pass'];
    checked(run, [...resume, '--wait']);
    assert.equal(jobs().at(-1).persistent_lane, false);
    assert.equal(jobs().at(-1).timeout, '60m');
    assert.match(checked(run, [...resume, '--timeout', '4h'], 1).stderr, /maximum 120m/);
    const max = checked(run, [...resume, '--effort', 'persistent', '--timeout', '12h', '--json']);
    const info = JSON.parse(max.stdout);
    checked(run, ['wait', info.job_id, '--timeout', '15s']);
    assert.equal(info.timeout, '12h');
    assert.equal(info.persistent_lane, true);
    assert.equal(info.resume_command, 'codex resume codex-thread-999');
    const rerun = JSON.parse(checked(run, ['restart', info.job_id, '--json']).stdout);
    checked(run, ['wait', rerun.job_id, '--timeout', '15s']);
    assert.equal(rerun.restarted_from, info.job_id);
    assert.equal(rerun.persistent_lane, true);
    const replay = JSON.parse(fs.readFileSync(jobs().at(-1).spec_file, 'utf8'));
    assert.equal(replay.timeout, '12h');
    assert.equal(replay.persistent_lane, true);
    checked(run, ['restart', info.job_id, '--effort', 'max', '--wait']);
    assert.equal(jobs().at(-1).timeout, '60m');

    const defaults = { codex: { effort: 'persistent' } };
    fs.writeFileSync(path.join(env.COSPAN_HOME, 'config.json'), JSON.stringify({ defaults }));
    assert.match(checked(run, [...base, '--timeout', '3h'], 1).stderr, /maximum 120m/);
    const cache = { models: [{ slug: 'gpt-6.3-astra', supported_reasoning_levels: ['max'] }] };
    fs.writeFileSync(path.join(repo, 'models_cache.json'), JSON.stringify(cache));
    const invalid = run(optIn, { CODEX_HOME: repo });
    assert.equal(invalid.code, 1, invalid.stderr);
    assert.match(invalid.stderr, /invalid --effort "persistent".*expected max/);
  }));

test('status on a TTY keeps stdout pure JSON and prints the handoff only on stderr', () =>
  withRecoveryJobs([], ({ run }) => {
    const setup = "Object.defineProperty(process.stdout, 'isTTY', { value: true });";
    const env = {
      NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(setup).toString('base64'),
    };
    for (const flags of [[], ['--json']]) {
      const status = run(['status', 'job-A', ...flags], env);
      assert.equal(status.code, 0, status.stderr);
      const job = JSON.parse(status.stdout);
      assert.equal(job.resume_command, 'codex resume conv-1');
      if (flags.length) assert.equal(status.stderr, '');
      else assert.match(status.stderr, /Take over interactively: codex resume conv-1/);
    }
  }));

test('running, canceled, failed and timed-out jobs retain an actionable native handoff', () =>
  withRecoveryJobs([], ({ run }) => {
    const resume = ['continue', '--id', 'job-A', '--prompt', 'Check', '--json', '--restricted'];
    for (const [status, exit, timeout] of [
      ['canceled', 4, '15s'],
      ['error', 3, '15s'],
      ['attention', 5, '500ms'],
    ]) {
      const env = status === 'error' ? { FAKE_CODEX_FAIL: '1' } : { FAKE_CODEX_HANG: '1' };
      const launch = run([...resume, '--timeout', timeout, '--allow-network'], env);
      assert.equal(launch.code, 0, launch.stderr);
      const { job_id: id, resume_command: command } = JSON.parse(launch.stdout);
      assert.equal(command, 'codex resume conv-1');
      if (status === 'canceled') {
        const live = checked(run, ['status', id], 2);
        assert.ok(live.stderr.includes('Take over interactively: ' + command));
        assert.equal(JSON.parse(live.stdout).resume_command, command);
        const snap = JSON.parse(checked(run, ['observe', id], 2).stdout);
        assert.equal(snap.resume_command, command);
        assert.equal(snap.allow_network, true);
        const cancel = checked(run, ['cancel', id]);
        assert.ok((cancel.stdout + cancel.stderr).includes('Take over interactively: ' + command));
      }
      const wait = checked(run, ['wait', id, '--timeout', '20s'], exit);
      checkReceipt(wait.stdout, 'conv-1');
      const result = checked(run, ['result', id], status === 'attention' ? 5 : 0);
      checkReceipt(result.stdout, 'conv-1');
      const json = checked(run, ['status', id, '--json'], exit);
      assert.equal(json.stderr, '');
      assert.equal(JSON.parse(json.stdout).resume_command, command);
      const snapshot = JSON.parse(checked(run, ['observe', id], exit).stdout);
      assert.equal(snapshot.status, status);
      assert.equal(snapshot.resume_command, command);
    }
  }));

test('large observations retain the exact handoff and omit incomplete grants', () => {
  const command = 'codex resume ' + 'a'.repeat(256);
  const bounded = boundSnapshot({
    resume_command: command,
    add_dirs: Array(300).fill('/some/long/authorized/directory/'),
    warnings: Array(400).fill('long warning'.repeat(50)),
    status: 'done',
  });
  assert.equal(bounded.resume_command, command);
  assert.equal(bounded.add_dirs_count, 300);
  assert.equal(bounded.add_dirs, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) + 1 <= 8192);
  const unsafe = readObservation({ target: 'codex', status: 'done', conversation_id: 'id\ncmd' });
  assert.equal(unsafe.resume_command, undefined);
});

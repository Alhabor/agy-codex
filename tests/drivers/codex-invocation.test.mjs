import assert from 'node:assert/strict';
import test from 'node:test';
import { codexDriver } from '../../src/runtime/drivers/codex.mjs';
import {
  CLI_CONTRACT_SPECS,
  checkTargetCliContract,
} from '../../src/runtime/drivers/contract-check.mjs';
import { FAKE_FILES } from '../helpers/paths.mjs';

const restricted = { prompt: 'compare', permissions: 'restricted', workspace: '/repo' };
const network = 'sandbox_workspace_write.network_access=true';

test('Codex checks all three help contracts including exec-only grants', () => {
  assert.equal(codexDriver.supportsImages, true);
  assert.equal(codexDriver.supportsAddDir, true);
  assert.equal(codexDriver.supportsAllowNetwork, true);
  assert.equal(codexDriver.supportsFork, true);
  assert.equal(codexDriver.supportsWorktree, true);
  assert.equal(codexDriver.supportsApproveForMe, true);
  assert.deepEqual(
    CLI_CONTRACT_SPECS.codex.map(({ args }) => args.join(' ')),
    ['exec --help', 'exec resume --help', 'exec fork --help']
  );
  for (const probe of CLI_CONTRACT_SPECS.codex) {
    for (const flag of ['--image', '--worktree', '--json', '--skip-git-repo-check']) {
      assert.ok(probe.requiredFlags.includes(flag));
    }
    for (const flag of ['--add-dir', '--approve-for-me']) {
      assert.equal(probe.requiredFlags.includes(flag), probe.args[1] === '--help');
    }
  }
  const report = checkTargetCliContract('codex', FAKE_FILES.codex);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.probes_checked, 3);
});

test('send, ask and resume delimit --image pairs before session and stdin positionals', () => {
  const images = ['/repo/one two.png', '/repo/三.jpg'];
  for (const options of [{ kind: 'send' }, { kind: 'ask' }, { conversationId: 'thread-1' }]) {
    const { args, stdinText } = codexDriver.buildInvocation({ ...restricted, ...options, images });
    const prefix = options.conversationId ? ['exec', 'resume'] : ['exec'];
    assert.deepEqual(args.slice(0, prefix.length + 5), [
      ...prefix,
      '--image',
      images[0],
      '--image',
      images[1],
      '--json',
    ]);
    assert.equal(args.at(-1), '-');
    if (options.conversationId) assert.equal(args.at(-2), options.conversationId);
    if (options.kind === 'ask') {
      assert.ok(args.includes('--ephemeral'));
      assert.equal(args[args.indexOf('-s') + 1], 'read-only');
    }
    assert.equal(stdinText, restricted.prompt);
    assert.ok(!args.includes(network));
  }
});

test('ask forces read-only even under unrestricted defaults and rejects writable grants', () => {
  const ask = { ...restricted, kind: 'ask', permissions: 'unrestricted', images: ['/frame.png'] };
  const { args } = codexDriver.buildInvocation(ask);
  assert.equal(args[args.indexOf('-s') + 1], 'read-only');
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!args.includes(network));
  for (const grant of [{ addDirs: ['/out'] }, { allowNetwork: true }]) {
    assert.throws(
      () => codexDriver.buildInvocation({ ...ask, ...grant }),
      /ask is read-only.*cospan send/
    );
  }
});

test('directory and network grants retain restricted sandbox and approval settings', () => {
  const addDirs = ['/out one', '/out-two'];
  const sent = codexDriver.buildInvocation({
    ...restricted,
    kind: 'send',
    readonly: false,
    addDirs,
    images: ['/frame.png'],
    allowNetwork: true,
  });
  assert.deepEqual(sent.args.slice(1, sent.args.indexOf('--json')), [
    '--add-dir',
    addDirs[0],
    '--add-dir',
    addDirs[1],
    '--image',
    '/frame.png',
  ]);
  assert.equal(sent.args[sent.args.indexOf('-s') + 1], 'workspace-write');
  assert.equal(sent.args[sent.args.indexOf(network) - 1], '-c');
  assert.ok(sent.args.includes('approval_policy="never"'));
  assert.ok(!sent.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  const resumed = { ...restricted, conversationId: 'thread-1', allowNetwork: true };
  const { args } = codexDriver.buildInvocation(resumed);
  assert.equal(args[args.indexOf(network) - 1], '-c');
  assert.ok(args.includes('sandbox_mode="workspace-write"'));
  assert.ok(!args.includes('-s'));
  assert.throws(() => codexDriver.buildInvocation({ ...resumed, addDirs }), /resume.*--add-dir/);
  for (const grant of [{ addDirs }, { allowNetwork: true }]) {
    assert.throws(
      () => codexDriver.buildInvocation({ ...restricted, readonly: true, ...grant }),
      /--readonly/
    );
  }
  const bypass = codexDriver.buildInvocation({ ...resumed, permissions: 'unrestricted' });
  assert.ok(!bypass.args.includes(network));
});

test('Guardian selects workspace-write itself without bypass or approval policy overrides', () => {
  const { args } = codexDriver.buildInvocation({
    ...restricted,
    approveForMe: true,
    worktree: true,
    addDirs: ['/assets dir'],
    images: ['/input image.png'],
    allowNetwork: true,
    effort: null,
  });
  assert.deepEqual(args, [
    'exec',
    '--worktree',
    '--add-dir',
    '/assets dir',
    '--image',
    '/input image.png',
    '--json',
    '-C',
    '/repo',
    '--skip-git-repo-check',
    '--approve-for-me',
    '-c',
    network,
    '-',
  ]);
  const implicit = codexDriver.buildInvocation({ workspace: '/repo', approveForMe: true });
  assert.ok(implicit.args.includes('--approve-for-me'));
  assert.ok(!implicit.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!implicit.args.includes(network));
});

test('Guardian applies only to an initial writable, sandboxed send', () => {
  for (const options of [
    { readonly: true },
    { permissions: 'unrestricted' },
    { kind: 'ask' },
    { conversationId: 'thread-1' },
    { forkFromConversationId: 'thread-1' },
  ]) {
    assert.throws(
      () => codexDriver.buildInvocation({ ...restricted, ...options, approveForMe: true }),
      /--approve-for-me/
    );
  }
});

test('fork and resume pass worktree, delimited images and config overrides before the ID', () => {
  const parent = 'thread-1';
  for (const [command, session] of [
    ['fork', { forkFromConversationId: parent }],
    ['resume', { conversationId: parent }],
  ]) {
    const options = { ...restricted, ...session };
    const inv = codexDriver.buildInvocation({
      ...options,
      worktree: true,
      images: ['/first image.png', '/second.png'],
      allowNetwork: true,
      model: 'custom',
      effort: 'low',
      disableNotify: true,
    });
    assert.equal(inv.cwd, restricted.workspace);
    assert.equal(inv.stdinText, restricted.prompt);
    assert.deepEqual(inv.args, [
      'exec',
      command,
      '--worktree',
      '--image',
      '/first image.png',
      '--image',
      '/second.png',
      '--json',
      '--skip-git-repo-check',
      '-c',
      'sandbox_mode="workspace-write"',
      '-c',
      'approval_policy="never"',
      '-c',
      network,
      '-m',
      'custom',
      '-c',
      'model_reasoning_effort="low"',
      '-c',
      'notify=[]',
      parent,
      '-',
    ]);
    const ro = codexDriver.buildInvocation({ ...options, readonly: true });
    assert.ok(ro.args.includes('sandbox_mode="read-only"'));
    assert.ok(ro.args.includes('approval_policy="never"'));
    const bypass = codexDriver.buildInvocation({ ...options, permissions: 'unrestricted' });
    assert.ok(bypass.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.throws(
      () => codexDriver.buildInvocation({ ...options, addDirs: ['/out'] }),
      new RegExp(`${command}.*--add-dir`)
    );
  }
});

test('explicit unrestricted access conflicts with read-only Codex send, resume and fork', () => {
  for (const opts of [{}, { conversationId: 'thread' }, { forkFromConversationId: 'parent' }]) {
    assert.throws(
      () => codexDriver.buildInvocation({ ...opts, readonly: true, permissions: 'unrestricted' }),
      /--readonly.*--unrestricted/
    );
  }
});

test('worktree requires writable access and fork cannot also resume', () => {
  const fork = { forkFromConversationId: 'parent', readonly: true };
  const { args } = codexDriver.buildInvocation(fork);
  assert.ok(args.includes('sandbox_mode="read-only"'));
  for (const options of [
    { kind: 'ask' },
    { readonly: true },
    { readonly: true, conversationId: 'thread-1' },
    { readonly: true, forkFromConversationId: 'thread-1' },
  ]) {
    assert.throws(
      () => codexDriver.buildInvocation({ ...restricted, ...options, worktree: true }),
      /--worktree/
    );
  }
  assert.throws(
    () =>
      codexDriver.buildInvocation({
        ...restricted,
        conversationId: 'child',
        forkFromConversationId: 'parent',
      }),
    /fork.*resume/
  );
});

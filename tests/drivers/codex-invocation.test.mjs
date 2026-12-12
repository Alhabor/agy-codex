import assert from 'node:assert/strict';
import test from 'node:test';
import { codexDriver } from '../../src/runtime/drivers/codex.mjs';
import { CLI_CONTRACT_SPECS } from '../../src/runtime/drivers/contract-check.mjs';

const restricted = { prompt: 'compare', permissions: 'restricted', workspace: '/repo' };
const network = 'sandbox_workspace_write.network_access=true';

test('Codex probes require native image support for both commands and add-dir only on exec', () => {
  assert.equal(codexDriver.supportsImages, true);
  assert.equal(codexDriver.supportsAddDir, true);
  assert.equal(codexDriver.supportsAllowNetwork, true);
  for (const probe of CLI_CONTRACT_SPECS.codex) {
    assert.ok(probe.requiredFlags.includes('--image'));
    assert.equal(probe.requiredFlags.includes('--add-dir'), !probe.args.includes('resume'));
  }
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

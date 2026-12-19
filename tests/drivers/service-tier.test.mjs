import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../../src/cli/args.mjs';
import { TOOLS } from '../../src/mcp/tools.mjs';
import { codexDriver } from '../../src/runtime/drivers/codex.mjs';

test('CLI and MCP expose per-turn Codex speed on all five dispatch commands', () => {
  for (const cmd of ['send', 'ask', 'continue', 'fork', 'restart']) {
    const schema = TOOLS.find((t) => t.name === 'cospan_' + cmd).inputSchema.properties;
    assert.deepEqual(schema.service_tier.enum, ['fast', 'standard', 'inherit']);
    for (const value of schema.service_tier.enum) {
      assert.equal(parseCliArgs([cmd, '--service-tier', value]).opts.serviceTier, value);
    }
    assert.equal(parseCliArgs([cmd]).opts.serviceTier, undefined);
  }
});

test('speed overrides preserve all other Codex arguments and never leak to later turns', () => {
  for (const session of [
    {},
    { kind: 'ask' },
    { conversationId: 'a' },
    { forkFromConversationId: 'b' },
  ]) {
    const invoke = (serviceTier) =>
      codexDriver.buildInvocation({
        prompt: 'ok',
        workspace: '/repo',
        model: 'test',
        effort: 'medium',
        serviceTier,
        ...session,
      }).args;
    const baseline = invoke();
    for (const [tier, expected] of [
      ['fast', 'fast'],
      ['standard', 'default'],
    ]) {
      const args = invoke(tier);
      const index = args.indexOf('service_tier="' + expected + '"');
      assert.ok(index > 0);
      assert.equal(args[index - 1], '-c');
      args.splice(index - 1, 2);
      assert.deepEqual(args, baseline);
    }
    assert.deepEqual(invoke('inherit'), baseline);
    assert.ok(!invoke().some((s) => s.startsWith('service_tier=')));
    assert.throws(() => invoke('oops'), /Unsupported Codex service tier/u);
  }
});

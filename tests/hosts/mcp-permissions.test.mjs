import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { callTool, TOOLS } from '../../src/mcp/tools.mjs';
import { COSPAN_BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const tools = ['cospan_send', 'cospan_continue', 'cospan_ask', 'cospan_flow'];

function fixture(t, permissions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-mcp-permissions-'));
  t.after(() => rmTree(root));
  const cwd = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  const config = path.join(cwd, '.cospan');
  fs.mkdirSync(path.join(config, 'flows'), { recursive: true });
  fs.writeFileSync(path.join(config, 'config.json'), JSON.stringify({ permissions }));
  fs.writeFileSync(
    path.join(config, 'flows', 'check.mjs'),
    "import { agent } from 'cospan/flow';\n" +
      "export default ({ prompt }) => agent('codex', { readonly: true }).run(prompt);\n"
  );

  // Record the MCP boundary before handing the same argv and stdin to the real CLI.
  const cli = path.join(root, 'cli.mjs');
  const capture = path.join(root, 'argv.json');
  fs.writeFileSync(
    cli,
    [
      "import fs from 'node:fs';",
      'fs.writeFileSync(process.env.MCP_ARGV, JSON.stringify(process.argv.slice(2)));',
      `await import(${JSON.stringify(pathToFileURL(COSPAN_BIN).href)});`,
    ].join('\n')
  );
  const env = {
    MCP_ARGV: capture,
    COSPAN_BIN,
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_CONFIG: '',
    COSPAN_NO_UPDATE_CHECK: '1',
    CODEX_HOME: path.join(root, 'codex'),
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  };
  return { cwd, cli, capture, env };
}

async function runTool({ cwd, cli, capture, env }, name, args, flags) {
  const result = await callTool(cli, name, { cwd, prompt: 'check', ...args }, { env });
  const text = result.content[0].text;
  assert.equal(result.isError, false, text);
  const argv = JSON.parse(fs.readFileSync(capture, 'utf8'));
  let output = text;
  let id;
  if (name !== 'cospan_ask') {
    id = JSON.parse(text).job_id;
    const wait = await callTool(COSPAN_BIN, 'cospan_wait', { cwd, id, timeout: '30s' }, { env });
    output = wait.content[0].text;
    if (output.includes('exit_code=2 status=running')) {
      await callTool(COSPAN_BIN, 'cospan_cancel', { cwd, id }, { env });
    }
    assert.match(output, /exit_code=0 status=done/);
  }
  assert.deepEqual(
    argv.filter((arg) => ['--restricted', '--unrestricted'].includes(arg)),
    flags,
    name
  );
  return { id, output, argv };
}

function assertCodexPermissions(name, output, expected, mode = 'read-only') {
  // fake-codex reports the actual bypass flag, -s, and -c values, including on resume.
  const resumed = name === 'cospan_continue';
  assert.ok(output.includes(`resumed=${resumed}`), `${name}: ${output}`);
  if (expected === 'unrestricted') {
    assert.match(output, /bypass=true sandbox=default/);
    assert.doesNotMatch(output, /sandbox_mode=|approval_policy=/);
    return;
  }
  assert.match(output, /bypass=false/);
  assert.match(output, /approval_policy="never"/);
  assert.ok(output.includes(resumed ? `sandbox_mode="${mode}"` : `sandbox=${mode}`), output);
}

const scenarios = [
  ['restricted', {}, [], 'restricted'],
  ['restricted', { restricted: false }, [], 'restricted'],
  ['restricted', { unrestricted: false }, [], 'restricted'],
  ['restricted', { unrestricted: 'false' }, [], 'restricted'],
  ['restricted', { restricted: true }, ['--restricted'], 'restricted'],
  ['unrestricted', { restricted: true }, ['--restricted'], 'restricted'],
  ['restricted', { unrestricted: true }, ['--unrestricted'], 'unrestricted'],
];

for (const [config, args, flags, expected] of scenarios) {
  test(`MCP permissions: config=${config}, args=${JSON.stringify(args)}`, async (t) => {
    const ctx = fixture(t, config);
    const send = { to: 'codex' };
    const first = await runTool(ctx, 'cospan_send', { ...send, ...args }, flags);
    assertCodexPermissions('cospan_send', first.output, expected, 'workspace-write');

    // Resume a job with the configured permissions so an override must change the prior mode.
    const prev = config === expected ? first : await runTool(ctx, 'cospan_send', send, []);
    const next = await runTool(ctx, 'cospan_continue', { id: prev.id, ...args }, flags);
    assertCodexPermissions('cospan_continue', next.output, expected, 'workspace-write');

    if (args.unrestricted !== true) {
      const ask = await runTool(ctx, 'cospan_ask', { ...send, ...args }, ['--restricted']);
      assertCodexPermissions('cospan_ask', ask.output, 'restricted');
    }
    const flow = await runTool(ctx, 'cospan_flow', { flow: 'check', ...args }, flags);
    assertCodexPermissions('cospan_flow', flow.output, expected);
  });
}

test('MCP readonly overrides unrestricted config and an unrestricted prior job', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const prior = await runTool(ctx, 'cospan_send', { to: 'codex' }, []);
  assertCodexPermissions('cospan_send', prior.output, 'unrestricted');
  for (const name of ['cospan_send', 'cospan_continue', 'cospan_ask']) {
    const target = name === 'cospan_continue' ? { id: prior.id } : { to: 'codex' };
    const result = await runTool(ctx, name, { ...target, readonly: true }, ['--restricted']);
    assert.ok(result.argv.includes('--readonly'), name);
    assertCodexPermissions(name, result.output, 'restricted');
  }
});

test('MCP rejects unrestricted conflicts and writable ask grants before launch', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const base = { cwd: ctx.cwd, prompt: 'check', to: 'codex' };
  for (const name of ['cospan_send', 'cospan_continue', 'cospan_ask']) {
    for (const conflict of [{ permissions: 'unrestricted' }, { unrestricted: true }]) {
      const args = { ...base, last: true, readonly: true, ...conflict };
      const result = await callTool(ctx.cli, name, args, ctx);
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, /readonly.*restricted.*unrestricted/);
    }
  }
  for (const grant of [{ add_dirs: ['.'] }, { allow_network: true }, { allow_network: false }]) {
    const result = await callTool(ctx.cli, 'cospan_ask', { ...base, ...grant }, ctx);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /read-only.*cospan_send/);
  }
  const resume = { ...base, last: true, add_dirs: ['.'] };
  const result = await callTool(ctx.cli, 'cospan_continue', resume, ctx);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /cospan_continue.*cospan_send.*add_dirs/);
  assert.equal(fs.existsSync(ctx.capture), false);
});

test('MCP tools expose both booleans and reject conflicts before CLI launch', async (t) => {
  const { cwd, cli, capture, env } = fixture(t, 'restricted');
  for (const name of tools) {
    const props = TOOLS.find((tool) => tool.name === name).inputSchema.properties;
    assert.equal(props.restricted.type, 'boolean');
    assert.equal(props.unrestricted.type, 'boolean');
    const args = { cwd, prompt: 'check', restricted: true, unrestricted: true };
    if (name === 'cospan_flow') args.flow = 'check';
    else if (name === 'cospan_continue') args.last = true;
    else args.to = 'codex';
    const result = await callTool(cli, name, args, { env });
    assert.equal(fs.existsSync(capture), false, name);
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /\brestricted\b.*\bunrestricted\b/);
  }
});

test('MCP forwards originals, grants, creative mode and persistent effort', async (t) => {
  const ctx = fixture(t, 'restricted');
  const images = ['sample one.png', 'second.png'];
  const dirs = ['renders', 'output two'];
  for (const file of images) fs.writeFileSync(path.join(ctx.cwd, file), 'original');
  for (const dir of dirs) fs.mkdirSync(path.join(ctx.cwd, dir));
  const cwd = fs.realpathSync.native(ctx.cwd);
  const resolveAll = (paths) => paths.map((file) => path.resolve(cwd, file));
  const common = { images, allow_network: true };
  const send = await runTool(
    ctx,
    'cospan_send',
    {
      ...common,
      to: 'codex',
      creative: true,
      add_dirs: dirs,
      model: 'astra',
      effort: 'persistent',
    },
    []
  );
  assert.match(send.output, /\[Goal\]/);
  assert.ok(send.output.includes('add_dirs=' + JSON.stringify(resolveAll(dirs))));
  const status = await callTool(COSPAN_BIN, 'cospan_status', { cwd, id: send.id }, ctx);
  const record = JSON.parse(status.content[0].text);
  assert.equal(record.persistent_lane, true);
  assert.equal(record.timeout, '4h');
  assert.equal(record.resume_command, 'codex resume codex-thread-999');
  const continued = await runTool(ctx, 'cospan_continue', { ...common, id: send.id }, []);
  assert.match(continued.output, /resumed=true.*sandbox_mode="workspace-write"/);
  assert.doesNotMatch(continued.output, /add_dirs=/);
  const ask = await runTool(ctx, 'cospan_ask', { images, to: 'codex' }, ['--restricted']);
  assertCodexPermissions('cospan_ask', ask.output, 'restricted');
  assert.doesNotMatch(ask.output, /network_access|add_dirs=/);
  for (const { output } of [send, continued, ask]) {
    assert.ok(output.includes('images=' + JSON.stringify(resolveAll(images))));
  }
  for (const { output } of [send, continued]) {
    assert.ok(output.includes('sandbox_workspace_write.network_access=true'));
  }
});

test('MCP rejects malformed path arrays before invoking the CLI', async (t) => {
  const ctx = fixture(t, 'restricted');
  for (const name of ['cospan_send', 'cospan_continue', 'cospan_ask']) {
    const props = TOOLS.find((tool) => tool.name === name).inputSchema.properties;
    assert.equal(props.images.type, 'array');
    assert.equal(props.images.minItems, 1);
    assert.equal(props.images.items.type, 'string');
    if (name === 'cospan_ask') assert.equal(props.allow_network, undefined);
    else assert.equal(props.allow_network.type, 'boolean');
    if (name === 'cospan_send') {
      assert.equal(props.creative.type, 'boolean');
      assert.equal(props.add_dirs.items.type, 'string');
      assert.equal(props.add_dirs.minItems, 1);
      assert.match(props.timeout.description, /4h.*12h/);
    }
    if (name !== 'cospan_send') assert.equal(props.add_dirs, undefined);
    for (const key of ['images', 'add_dirs']) {
      for (const paths of [[], 'img', ['ok', '   '], [42], [null]]) {
        const args = { cwd: ctx.cwd, to: 'codex', prompt: 'check', [key]: paths };
        const res = await callTool(ctx.cli, name, args, ctx);
        assert.equal(res.isError, true);
        assert.ok(res.content[0].text.includes(key));
        assert.match(res.content[0].text, /non-empty/);
      }
    }
  }
  assert.equal(fs.existsSync(ctx.capture), false);
});

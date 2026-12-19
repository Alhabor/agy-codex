import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { callTool, TOOLS } from '../../src/mcp/tools.mjs';
import { COSPAN_BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const turns = ['cospan_send', 'cospan_continue', 'cospan_fork', 'cospan_ask'];
const tools = [...turns, 'cospan_flow'];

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
  let launch;
  if (name !== 'cospan_ask' && !args.wait) {
    launch = JSON.parse(text);
    const id = launch.job_id;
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
  return { id: launch?.job_id, launch, output, argv };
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
  assert.ok(
    output.includes(
      resumed || name === 'cospan_fork' ? `sandbox_mode="${mode}"` : `sandbox=${mode}`
    ),
    output
  );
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
    // The flow explicitly declares a read-only Codex agent, even under an unrestricted flow.
    assertCodexPermissions('cospan_flow', flow.output, 'restricted');
  });
}

test('MCP readonly overrides unrestricted config and an unrestricted prior job', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const prior = await runTool(ctx, 'cospan_send', { to: 'codex' }, []);
  assertCodexPermissions('cospan_send', prior.output, 'unrestricted');
  for (const name of turns) {
    const target =
      name === 'cospan_fork'
        ? { job_id: prior.id }
        : name === 'cospan_continue'
          ? { id: prior.id }
          : { to: 'codex' };
    const result = await runTool(ctx, name, { ...target, readonly: true }, ['--restricted']);
    assert.ok(result.argv.includes('--readonly'), name);
    assertCodexPermissions(name, result.output, 'restricted');
  }
});

test('MCP rejects unrestricted conflicts and writable ask grants before launch', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const base = { cwd: ctx.cwd, prompt: 'check', to: 'codex' };
  for (const name of turns) {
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
    else if (name === 'cospan_continue' || name === 'cospan_fork') args.last = true;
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

test('MCP rejects non-string, blank or unknown service tiers before launch', async (t) => {
  const ctx = fixture(t, 'restricted');
  const args = { cwd: ctx.cwd, to: 'codex', prompt: 'check' };
  for (const service_tier of [
    false,
    1,
    null,
    {},
    ['fast'],
    '',
    '  ',
    ' fast ',
    'default',
    'flex',
  ]) {
    const result = await callTool(ctx.cli, 'cospan_send', { ...args, service_tier }, ctx);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /service_tier.*fast.*standard.*inherit/u);
  }
  assert.equal(fs.existsSync(ctx.capture), false);
});

test('MCP reports an explicit speed override only on the requested Codex turn', async (t) => {
  const ctx = fixture(t, 'restricted');
  const send = await runTool(ctx, 'cospan_send', { to: 'codex', service_tier: 'standard' }, []);
  assert.equal(send.launch.service_tier, 'standard');
  assert.match(send.output, /configs=.*service_tier="default"/u);
  const args = { cwd: ctx.cwd, id: send.id };
  for (const name of ['cospan_status', 'cospan_observe']) {
    const result = await callTool(COSPAN_BIN, name, args, ctx);
    const record = JSON.parse(result.content[0].text);
    assert.equal(record.service_tier, 'standard');
    if (name === 'cospan_status') {
      const log = fs.readFileSync(record.log_file, 'utf8');
      assert.match(log, /\[cospan\] target=codex .*service_tier=standard .*duration=/u);
    }
  }
  for (const [name, options] of [
    ['cospan_continue', { id: send.id }],
    ['cospan_fork', { job_id: send.id }],
    ['cospan_restart', { id: send.id }],
    ['cospan_restart', { id: send.id, service_tier: 'inherit' }],
  ]) {
    const { launch, output } = await runTool(ctx, name, options, []);
    assert.equal(Object.hasOwn(launch, 'service_tier'), false, name);
    assert.doesNotMatch(output, /service_tier=/u);
  }
});

test('MCP rejects malformed path arrays before invoking the CLI', async (t) => {
  const ctx = fixture(t, 'restricted');
  for (const name of turns) {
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
        const args = { cwd: ctx.cwd, to: 'codex', last: true, prompt: 'check', [key]: paths };
        const res = await callTool(ctx.cli, name, args, ctx);
        assert.equal(res.isError, true);
        assert.ok(res.content[0].text.includes(key));
        assert.match(res.content[0].text, /non-empty/);
      }
    }
  }
  assert.equal(fs.existsSync(ctx.capture), false);
});

test('MCP advertises Guardian on send and worktrees on writable Codex turns only', () => {
  for (const {
    name,
    inputSchema: { properties },
  } of TOOLS) {
    const canEdit = ['cospan_send', 'cospan_continue', 'cospan_fork'].includes(name);
    assert.equal(properties.worktree?.type, canEdit ? 'boolean' : undefined, name);
    assert.equal(
      properties.approve_for_me?.type,
      name === 'cospan_send' ? 'boolean' : undefined,
      name
    );
    assert.equal(
      properties.writable?.type,
      canEdit && name !== 'cospan_send' ? 'boolean' : undefined,
      name
    );
  }
  const { properties, required } = TOOLS.find((tool) => tool.name === 'cospan_fork').inputSchema;
  assert.deepEqual(required, ['cwd', 'prompt']);
  for (const key of ['job_id', 'target', 'prompt', 'model', 'effort', 'timeout', 'config']) {
    assert.equal(properties[key].type, 'string', key);
  }
  for (const key of ['last', 'wait', 'readonly', 'creative', 'allow_network']) {
    assert.equal(properties[key].type, 'boolean', key);
  }
  assert.deepEqual(properties.permissions.enum, ['restricted', 'unrestricted']);
  assert.deepEqual(properties.target.enum, ['codex']);
});

test('MCP rejects conflicting grants and ambiguous forks before launch', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const invalid = [
    ['send', { approve_for_me: true, permissions: 'unrestricted' }, /approve_for_me.*unrestricted/],
    ['send', { approve_for_me: true, unrestricted: true }, /approve_for_me.*unrestricted/],
    ['send', { approve_for_me: true, readonly: true }, /readonly.*approve_for_me/],
    ['send', { approve_for_me: 'true' }, /approve_for_me.*boolean/],
    ['send', { writable: true }, /writable/],
    ['ask', { worktree: true }, /worktree/],
    ['ask', { approve_for_me: true }, /approve_for_me/],
    ['flow', { worktree: true }, /worktree/],
    ['continue', { approve_for_me: true }, /approve_for_me/],
    ['continue', { writable: true, unrestricted: true }, /writable.*unrestricted/],
    ['continue', { worktree: true, readonly: true }, /readonly.*worktree/],
    ['fork', { last: true, add_dirs: ['.'] }, /cospan_fork.*add_dirs/],
    ['fork', { last: true, approve_for_me: true }, /approve_for_me/],
    ['fork', { last: true, worktree: true, readonly: true }, /readonly.*worktree/],
    ['fork', { last: true, writable: true, readonly: true }, /readonly.*writable/],
    ['fork', { last: true, writable: true, permissions: 'unrestricted' }, /writable.*unrestricted/],
    ['fork', { last: true, allow_network: true, readonly: true }, /readonly.*allow_network/],
    ['fork', { last: true, creative: true, raw: true }, /creative.*raw/],
    ['fork', { last: true, worktree: 'false' }, /worktree.*boolean/],
    ['fork', { last: true, permissions: 'other' }, /permissions.*restricted/],
    [
      'fork',
      { last: true, permissions: 'restricted', unrestricted: true },
      /restricted.*unrestricted/,
    ],
    ['fork', { last: true, target: 'agy' }, /target.*codex/],
    ['fork', { last: true, job_id: 'parent' }, /job_id.*last/],
    ['fork', { last: true, wait: 'no' }, /wait.*boolean/],
    ['fork', { job_id: 'parent', target: 'codex' }, /target.*last/],
    ['fork', {}, /job_id.*last/],
  ];
  for (const [name, args, pattern] of invalid) {
    const result = await callTool(
      ctx.cli,
      'cospan_' + name,
      { cwd: ctx.cwd, prompt: 'check', ...args },
      ctx
    );
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, pattern);
    assert.equal(fs.existsSync(ctx.capture), false);
  }
});

test('MCP Guardian send, fork by ID or last and resume the new thread', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const init = spawnSync('git', ['init', '-q'], { cwd: ctx.cwd, windowsHide: true });
  assert.equal(init.status, 0, String(init.stderr));
  const image = 'original one.png';
  fs.writeFileSync(path.join(ctx.cwd, image), 'original');
  const initial = await runTool(
    ctx,
    'cospan_send',
    {
      to: 'codex',
      approve_for_me: true,
      worktree: true,
      add_dirs: ['.'],
    },
    ['--restricted']
  );
  assert.match(initial.output, /approve_for_me=true/);
  assert.match(initial.output, /worktree=true/);
  assert.match(initial.output, /bypass=false/);
  assert.doesNotMatch(initial.output, /approval_policy=/);
  const config = path.join(ctx.cwd, '.cospan', 'config.json');
  const fork = await runTool(
    ctx,
    'cospan_fork',
    {
      job_id: initial.id,
      permissions: 'restricted',
      images: [image],
      worktree: true,
      creative: true,
      model: 'astra',
      effort: 'persistent',
      timeout: '12h',
      allow_network: true,
      config,
    },
    ['--restricted']
  );
  assert.equal(fork.argv[0], 'fork');
  for (const [flag, value] of [
    ['--id', initial.id],
    ['--model', 'astra'],
    ['--effort', 'persistent'],
    ['--timeout', '12h'],
    ['--config', config],
    ['--image', image],
  ]) {
    assert.equal(fork.argv[fork.argv.indexOf(flag) + 1], value, flag);
  }
  assert.match(fork.output, /forked_from=codex-thread-999/);
  assert.match(fork.output, /worktree=true/);
  assert.match(fork.output, /sandbox_workspace_write.network_access=true/);
  assert.match(fork.output, /original one.png/);
  assert.match(fork.output, /\[Goal\]/);
  assert.doesNotMatch(fork.output, /approve_for_me=true|add_dirs=/);
  const child = fork.output.match(/thread=(\S+)/)[1];
  assert.notEqual(child, 'codex-thread-999');
  const resume = await runTool(ctx, 'cospan_continue', { id: fork.id, worktree: true }, []);
  assert.ok(resume.output.includes('resumed=true thread=' + child));
  assert.match(resume.output, /worktree=true/);

  const waited = await runTool(
    ctx,
    'cospan_fork',
    {
      last: true,
      target: 'codex',
      wait: true,
      readonly: true,
    },
    ['--restricted']
  );
  for (const flag of ['--wait', '--last', '--to', 'codex']) assert.ok(waited.argv.includes(flag));
  assert.ok(!waited.argv.includes('--json'));
  assert.ok(waited.output.includes('forked_from=' + child), waited.output);
  assertCodexPermissions('cospan_fork', waited.output, 'restricted');
});

test('MCP requires explicit writable opt-in to implement from a read-only Codex job', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const plan = await runTool(ctx, 'cospan_send', { to: 'codex', readonly: true }, ['--restricted']);
  for (const name of ['cospan_continue', 'cospan_fork']) {
    const parent = name === 'cospan_fork' ? { job_id: plan.id } : { id: plan.id };
    const edit = await runTool(ctx, name, { ...parent, writable: true }, ['--restricted']);
    assert.ok(edit.argv.includes('--writable'));
    assertCodexPermissions(name, edit.output, 'restricted', 'workspace-write');
  }
});

test('MCP rejects unrestricted overrides of inherited read-only access', async (t) => {
  const ctx = fixture(t, 'unrestricted');
  const plan = await runTool(ctx, 'cospan_send', { to: 'codex', readonly: true }, ['--restricted']);
  for (const name of ['cospan_continue', 'cospan_restart', 'cospan_fork']) {
    const parent = name === 'cospan_fork' ? { job_id: plan.id } : { id: plan.id };
    const request = { cwd: ctx.cwd, ...parent, permissions: 'unrestricted', prompt: 'Review' };
    const rejected = await callTool(ctx.cli, name, request, ctx);
    assert.equal(rejected.isError, true, name);
    assert.match(rejected.content[0].text, /--readonly.*--unrestricted/);
    const next = await runTool(ctx, name, parent, []);
    assertCodexPermissions(name, next.output, 'restricted');
  }
});

test('MCP fork last without a target skips a newer finished AGY session', async (t) => {
  const ctx = fixture(t, 'restricted');
  await runTool(ctx, 'cospan_send', { to: 'codex' }, []);
  await runTool(ctx, 'cospan_send', { to: 'agy' }, []);
  const child = await runTool(ctx, 'cospan_fork', { last: true }, []);
  assert.match(child.output, /forked_from=codex-thread-999/);
});

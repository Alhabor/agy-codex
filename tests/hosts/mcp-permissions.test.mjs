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
  return { id, output };
}

function assertCodexPermissions(name, output, expected) {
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
  assert.match(output, resumed ? /sandbox_mode="read-only"/ : /sandbox=read-only/);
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
    const send = { to: 'codex', readonly: true };
    const first = await runTool(ctx, 'cospan_send', { ...send, ...args }, flags);
    assertCodexPermissions('cospan_send', first.output, expected);

    // Resume a job with the configured permissions so an override must change the prior mode.
    const prev = config === expected ? first : await runTool(ctx, 'cospan_send', send, []);
    const next = await runTool(ctx, 'cospan_continue', { id: prev.id, ...args }, flags);
    assertCodexPermissions('cospan_continue', next.output, expected);

    const ask = await runTool(ctx, 'cospan_ask', { to: 'codex', ...args }, flags);
    assertCodexPermissions('cospan_ask', ask.output, expected);
    const flow = await runTool(ctx, 'cospan_flow', { flow: 'check', ...args }, flags);
    assertCodexPermissions('cospan_flow', flow.output, expected);
  });
}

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

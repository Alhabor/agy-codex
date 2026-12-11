import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { renderAgyHostTargetSkill } from '../../src/hosts/install/templates.mjs';
import {
  buildChildEnv,
  FAKE_FILES,
  rmTree,
  ROOT_DIR,
  writeNpmCmdShim,
} from '../helpers/windows.mjs';

const BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');
const windows = process.platform === 'win32';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-readiness-'));
  t.after(() => rmTree(dir));
  const home = path.join(dir, 'home');
  const cospanHome = path.join(home, '.cospan');
  const plugin = path.join(home, '.gemini', 'config', 'plugins', 'cospan');
  const env = buildChildEnv(
    {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      CODEX_HOME: path.join(home, '.codex'),
      COSPAN_HOME: cospanHome,
      COSPAN_CONFIG_DIR: cospanHome,
      AGY_CODEX_BIN_DIR: path.join(home, 'bin'),
      COSPAN_NO_UPDATE_CHECK: '1',
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
    },
    ['COSPAN_CONFIG', 'COSPAN_AGY_PLUGINS_DIR']
  );
  const run = (nodeArgs, cwd = dir) =>
    spawnSync(process.execPath, nodeArgs, { cwd, env, encoding: 'utf8', windowsHide: true });
  return {
    dir,
    home,
    cospanHome,
    plugin,
    env,
    cli: (...args) => run([BIN, ...args]),
    node: run,
  };
}

function resultJson(result, status = 0) {
  assert.equal(result.status, status, result.error?.message || result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('install without a discoverable Codex creates no user files unless forced', (t) => {
  const f = fixture(t);
  f.env.PATH = path.join(f.dir, 'empty-path');
  f.env.CODEX_BIN = path.join(f.dir, 'missing-codex');
  // Hide system fallbacks so hosts with Codex installed still exercise the missing-binary path.
  const preload = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    'const stat = fs.statSync;',
    'fs.statSync = (file, ...args) => {',
    '  const isCodex = /^codex(?:\\.(?:exe|cmd|bat))?$/i;',
    '  if (typeof file === "string" && isCodex.test(path.basename(file))) {',
    '    throw Object.assign(new Error("Codex fixture missing"), { code: "ENOENT" });',
    '  }',
    '  return stat(file, ...args);',
    '};',
  ].join('\n');
  const run = (...args) =>
    f.node(['--import', `data:text/javascript,${encodeURIComponent(preload)}`, BIN, ...args]);
  const refused = run('install');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /OpenAI Codex CLI \(codex\) was not found\./u);
  assert.match(refused.stderr, /codex login.*agy-codex install.*--force/u);
  assert.ok(!fs.existsSync(path.join(f.home, '.gemini')) && !fs.existsSync(f.cospanHome));
  const forced = resultJson(run('install', '--force', '--no-bin-link', '--json'));
  assert.equal(forced.discovered.codex.installed, false);
  assert.ok(forced.results[0].skills.includes('cospan-codex'));
  assert.equal(run('install', '--no-bin-link').status, 1);
});

test('doctor --check requires the plugin, rule and Codex skill even with a compatible CLI', (t) => {
  const f = fixture(t);
  const checkMissing = (reason) => {
    const report = resultJson(f.cli('doctor', '--check', '--offline', '--json'), 1);
    assert.equal(report.contractCheck.ok, true);
    assert.equal(report.plugin.ready, false);
    assert.ok(f.cli('doctor', '--check', '--offline').stdout.includes(reason));
  };
  checkMissing('Plugin ready no (missing plugin');
  assert.equal(f.cli('install', '--no-bin-link').status, 0);
  assert.match(f.cli('doctor', '--check', '--offline').stdout, /Plugin ready yes/u);

  fs.unlinkSync(path.join(f.plugin, 'skills', 'cospan-codex', 'SKILL.md'));
  checkMissing('Plugin ready no (missing cospan-codex skill)');
  fs.unlinkSync(path.join(f.plugin, 'rules', 'AGENTS.md'));
  checkMissing('Plugin ready no (missing rule, missing cospan-codex skill)');
});

test('doctor reports effective workspace settings from a nested repository directory', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link', '--model-map', 'sol=corp-model').status, 0);
  const repo = path.join(f.dir, 'repo');
  const nested = path.join(repo, 'nested');
  const repoConfigDir = path.join(repo, '.cospan');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(repoConfigDir);
  const init = spawnSync('git', ['init', '--quiet'], {
    cwd: repo,
    env: f.env,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(init.status, 0, init.error?.message || init.stderr);
  const defaults = { codex: { permissions: 'unrestricted', model: 'workspace-model' } };
  fs.writeFileSync(path.join(repoConfigDir, 'config.json'), JSON.stringify({ defaults }));
  const report = resultJson(f.node([BIN, 'doctor', '--offline', '--json'], nested));
  assert.equal(report.workspaceConfigOverridden, true);
  assert.equal(report.globalConfig.permissions, 'restricted');
  assert.equal(report.globalConfig.model, 'corp-model');
  assert.equal(report.effectiveConfig.permissions, 'unrestricted');
  assert.equal(report.effectiveConfig.model, 'workspace-model');
});

test('install sets restricted guidance and routes unqualified Codex work to mapped Sol', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('install', '--no-bin-link', '--model-map', 'sol=corp-model').status, 0);
  const config = readJson(path.join(f.cospanHome, 'config.json'));
  assert.deepEqual(config.mappings.codex, { sol: 'corp-model' });
  assert.equal(config.defaults.codex.model, 'corp-model');
  assert.equal(config.defaults.codex.askModel, 'corp-model');
  assert.equal(config.permissions, undefined);
  const manifest = readJson(path.join(f.plugin, 'plugin.json'));
  assert.equal(
    manifest.suggestedPrompts[0],
    'Use cospan-codex in --readonly --restricted mode to review our current git diff'
  );
  const skill = fs.readFileSync(path.join(f.plugin, 'skills', 'cospan-codex', 'SKILL.md'), 'utf8');
  assert.match(skill, /Runs `restricted` by default.*`workspace-write` for builds/u);
  assert.match(skill, /Always pass `--readonly --restricted` for audits/u);

  const report = resultJson(f.cli('doctor', '--offline', '--json'));
  assert.equal(report.effectiveConfig.model, 'corp-model');
  assert.equal(report.effectiveConfig.askModel, 'corp-model');
  assert.equal(report.effectiveConfig.effort, 'medium');
  assert.equal(report.workspaceConfigOverridden, false);
});

test('generated Windows skill has a runnable one-line PowerShell launch example', () => {
  const skill = renderAgyHostTargetSkill({
    targetId: 'codex',
    cospanBin: String.raw`C:\Program Files\AGY's Tools\cospan.mjs`,
    platform: 'win32',
    defaultPermissions: 'restricted',
  });
  assert.match(
    skill,
    /```powershell\n {2}node 'C:\/Program Files\/AGY''s Tools\/cospan\.mjs' send --to codex --wait --readonly --restricted --prompt "Review this diff"\n {2}```/u
  );
  assert.match(skill, /In PowerShell, write prompt files with `-Encoding utf8`/u);
});

test('ask reads Chinese prompt files with UTF-16LE and UTF-8 byte order marks', (t) => {
  const f = fixture(t);
  const prompt = '请核对这份中文说明。';
  const file = path.join(f.dir, 'prompt.txt');
  for (const encoding of ['utf16le', 'utf8']) {
    fs.writeFileSync(file, Buffer.from('\ufeff' + prompt, encoding));
    const res = f.cli('ask', '--to', 'codex', '--prompt-file', file);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`prompt_echo=${prompt}`));
    assert.ok(!res.stdout.includes('\ufeff'));
  }
});

test('fresh install replaces a stale pin with the Codex binary on PATH', (t) => {
  const f = fixture(t);
  const bin = path.join(f.dir, 'path-bin');
  fs.mkdirSync(bin);
  const cli = path.join(bin, windows ? 'codex.mjs' : 'codex');
  fs.copyFileSync(FAKE_FILES.codex, cli);
  if (!windows) fs.chmodSync(cli, 0o755);
  const newer = windows ? writeNpmCmdShim(bin, 'codex', 'codex.mjs') : cli;
  const install = () => resultJson(f.cli('install', '--no-bin-link', '--json'));
  assert.equal(install().discovered.codex.binary, FAKE_FILES.codex);
  f.env.PATH = [bin, path.dirname(process.execPath), f.env.PATH].join(path.delimiter);
  delete f.env.CODEX_BIN;
  const doctor = () => resultJson(f.cli('doctor', '--offline', '--json'));
  assert.equal(doctor().codex.binary, FAKE_FILES.codex);
  f.env.CODEX_BIN = 'codex';
  assert.equal(doctor().codex.binary, newer);
  delete f.env.CODEX_BIN;
  assert.equal(install().discovered.codex.binary, newer);
  assert.equal(readJson(path.join(f.cospanHome, 'targets.json')).targets.codex.binary, newer);
});

test('doctor ping fails when Codex completes with an empty reply', (t) => {
  const f = fixture(t);
  const cli = path.join(f.dir, 'empty-reply.mjs');
  fs.writeFileSync(cli, 'console.log(JSON.stringify({ type: "turn.completed" }));\n');
  f.env.CODEX_BIN = cli;
  const report = resultJson(f.cli('doctor', '--ping', '--json'), 1);
  assert.equal(report.ping.ok, false);
  assert.equal(report.ping.error, 'empty response from target');
  assert.equal(report.ping.model, 'gpt-6.2-sol');
  assert.ok(Number.isFinite(report.ping.latency_ms));
});

test('doctor fails when the configured Codex binary cannot launch', (t) => {
  const f = fixture(t);
  f.env.CODEX_BIN = path.join(f.dir, 'missing-codex');
  const report = resultJson(f.cli('doctor', '--check', '--offline', '--json'), 1);
  assert.equal(report.codex.installed, false);
  assert.equal(report.contractCheck.ok, false);
  assert.ok(report.contractCheck.error);
  assert.equal(resultJson(f.cli('doctor', '--ping', '--json'), 1).ping.ok, false);
  assert.equal(resultJson(f.cli('doctor', '--ping', '--offline', '--json')).ping.skipped, true);
});

test('explicitly disabling CLI links removes only repo-owned shims', { skip: windows }, (t) => {
  const f = fixture(t);
  const installed = resultJson(f.cli('install', '--json'));
  const [product, cospan] = installed.shims.links;
  fs.unlinkSync(cospan);
  fs.writeFileSync(cospan, 'other installation');
  const disabled = resultJson(f.cli('install', '--no-bin-link', '--json'));
  assert.deepEqual(disabled.shims.removed, [product]);
  assert.ok(!fs.existsSync(product));
  assert.equal(fs.readFileSync(cospan, 'utf8'), 'other installation');
});

test(
  'existing trajectory directories are repaired to owner-only access',
  { skip: windows },
  (t) => {
    const f = fixture(t);
    const store = pathToFileURL(path.join(ROOT_DIR, 'src', 'runtime', 'jobs', 'store.mjs')).href;
    const script =
      `import { workspaceStateDir } from ${JSON.stringify(store)};\n` +
      'console.log(JSON.stringify(workspaceStateDir()));';
    const run = () => resultJson(f.node(['--input-type=module', '--eval', script]));
    const dir = run();
    const jobs = path.join(dir, 'jobs');
    for (const path of [dir, jobs]) {
      assert.equal(fs.statSync(path).mode & 0o777, 0o700);
      fs.chmodSync(path, 0o755);
    }
    assert.equal(run(), dir);
    for (const path of [dir, jobs]) assert.equal(fs.statSync(path).mode & 0o777, 0o700);
  }
);

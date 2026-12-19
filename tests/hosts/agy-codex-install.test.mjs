import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { renderCollaborationRule } from '../../src/agy-codex/rule-profiles.mjs';
import { installForAgyHost } from '../../src/hosts/install/installer.mjs';
import {
  renderCodexHostJobsSkill,
  renderCodexHostTargetSkill,
} from '../../src/hosts/install/templates.mjs';
import { codexDriver } from '../../src/runtime/drivers/codex.mjs';
import {
  buildChildEnv,
  COSPAN_BIN,
  FAKE_FILES,
  rmTree,
  ROOT_DIR,
  runCospan,
} from '../helpers/windows.mjs';

const ruleSource = path.join(ROOT_DIR, 'assets', 'agy-codex-rule.md');
const installedTargets = Object.keys(FAKE_FILES).map((id) => [id, { installed: true }]);
const discovered = Object.fromEntries(installedTargets);
const reviewPrompt = 'Use cospan-codex in --readonly mode to review our current git diff';
const taskPrompt =
  'Use cospan-codex with --model flagship --effort medium to implement a scoped backend task';
const flowPrompt = 'Use cospan-flow to list or run saved cross-harness workflows in this workspace';

function withTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-agy-codex-'));
  try {
    return run(dir);
  } finally {
    rmTree(dir);
  }
}

function cliFixture(dir, overrides = {}) {
  const home = path.join(dir, 'home');
  const cospanHome = path.join(dir, 'cospan');
  const env = buildChildEnv(
    {
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(dir, 'codex'),
      COSPAN_HOME: cospanHome,
      COSPAN_CONFIG_DIR: cospanHome,
      COSPAN_AGY_PLUGINS_DIR: path.join(dir, 'plugins'),
      AGY_CODEX_BIN_DIR: path.join(dir, 'bin'),
      COSPAN_NO_UPDATE_CHECK: '1',
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: FAKE_FILES.codex,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
      ...overrides,
    },
    ['COSPAN_CONFIG']
  );
  return {
    configFile: path.join(cospanHome, 'config.json'),
    run: (...args) => runCospan(args, { cwd: dir, env }),
  };
}

function readPrompts(pluginDir) {
  return JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).suggestedPrompts;
}

test('Antigravity target filter prunes existing skills and updates suggested prompts', () => {
  withTempDir((pluginsRoot) => {
    const opts = { discovered, pluginsRoot };
    const { pluginDir } = installForAgyHost(opts);
    assert.deepEqual(readPrompts(pluginDir), [
      reviewPrompt,
      'Use cospan-agy with --model hydrogen --effort xhigh to review this design',
      flowPrompt,
    ]);

    const { skills } = installForAgyHost({ ...opts, targets: ['codex'] });
    assert.deepEqual(skills, ['cospan-codex', 'cospan-flow', 'cospan-jobs']);
    assert.deepEqual(fs.readdirSync(path.join(pluginDir, 'skills')).sort(), skills);
    assert.deepEqual(readPrompts(pluginDir), [reviewPrompt, taskPrompt, flowPrompt]);
    const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
    assert.deepEqual(
      readme.split('\n').filter((line) => line.startsWith('- ')),
      ['- `cospan-codex`', '- `cospan-flow`', '- `cospan-jobs` (internal)']
    );
  });
});

test('direct Antigravity installs suggest the rule profile’s scoped build tier', () => {
  withTempDir((dir) => {
    const { run } = cliFixture(dir);
    for (const [profile, tier] of [
      ['astra', '--model astra --effort medium'],
      ['thorough', '--model astra --effort medium'],
      ['eco', '--model sol --effort low'],
    ]) {
      const result = run(
        'install',
        '--host',
        'agy',
        '--targets',
        'codex',
        '--with-agy-rule',
        '--profile',
        profile,
        '--json'
      );
      assert.equal(result.code, 0, result.stderr);
      const [bundle] = JSON.parse(result.stdout).results;
      const prompts = readPrompts(bundle.pluginDir);
      assert.ok(prompts[1].includes(tier), prompts[1]);
      if (profile === 'astra') assert.doesNotMatch(prompts.join('\n'), /--model sol/u);
    }
  });
});

test('Antigravity force mounts undiscovered targets within the allowlist', () => {
  withTempDir((pluginsRoot) => {
    const opts = {
      discovered: { grok: { installed: true } },
      pluginsRoot,
      targets: ['claude'],
      includeFlow: false,
    };
    const first = installForAgyHost(opts);
    assert.deepEqual(first.skills, ['cospan-jobs']);
    assert.deepEqual(readPrompts(first.pluginDir), []);

    const forced = installForAgyHost({ ...opts, force: true });
    assert.deepEqual(forced.skills, ['cospan-claude', 'cospan-jobs']);
    assert.deepEqual(readPrompts(forced.pluginDir), [
      'Use cospan-claude to inspect this workspace',
    ]);
  });
});

test('Antigravity slim reinstall drops flow and bundles or removes the rule', () => {
  withTempDir((pluginsRoot) => {
    const opts = { discovered, pluginsRoot, targets: ['codex'] };
    installForAgyHost(opts);
    const slim = { ...opts, includeFlow: false };
    const { pluginDir, rule, skills } = installForAgyHost({ ...slim, withAgyRule: true });
    assert.deepEqual(skills, ['cospan-codex', 'cospan-jobs']);
    assert.deepEqual(fs.readdirSync(path.join(pluginDir, 'skills')).sort(), skills);
    assert.deepEqual(readPrompts(pluginDir), [reviewPrompt, taskPrompt]);
    assert.equal(rule, path.join(pluginDir, 'rules', 'AGENTS.md'));
    assert.equal(fs.readFileSync(rule, 'utf8'), fs.readFileSync(ruleSource, 'utf8'));
    const skill = fs.readFileSync(
      path.join(pluginDir, 'skills', 'cospan-codex', 'SKILL.md'),
      'utf8'
    );
    assert.match(skill, /Never invoke raw `codex exec` directly.*shell scripts.*helper wrappers/u);
    assert.match(
      skill,
      /additional effort levels.*`models_cache\.json`.*`node ["'].*cospan\.mjs["'] --help`/u
    );
    assert.match(skill, /heredocs.*subprocess calls.*startup gate.*job tracking.*agy-codex stats/u);
    assert.match(skill, /through `cospan` \(`send`, `continue`, `fork`, `ask`, or `flow`\)/u);
    assert.match(skill, /node ["'].*agy-codex\.mjs["'] quota --json/u);
    for (const text of [skill, fs.readFileSync(rule, 'utf8')]) {
      assert.match(text, /--service-tier fast\|standard\|inherit.*service_tier.*one `send`/u);
      assert.match(text, /quota --json` \(read-only, zero model tokens\)/u);
      assert.match(text, /autopilot\.balance.*Never invoke or switch to AGY’s internal Claude/u);
      assert.match(text, /--agy-group 3p.*explicitly opts into using AGY Claude/u);
      assert.match(text, /conserve_both/u);
      assert.match(text, /Never automatically consume or redeem a reset credit/u);
      assert.match(text, /Pause Codex dispatch.*reset time.*reset credits/u);
      assert.match(text, /Never auto-dispatch `--effort ultra`/u);
      assert.match(text, /30–60m.*120m.*NEVER pass `--effort persistent`.*--timeout 4h.*12h/u);
      assert.match(
        text,
        /first ask Astra.*inspect the codebase.*trade-offs.*--readonly --restricted/u
      );
      assert.match(text, /--creative.*--goal-only.*prompt verbatim.*view_image/u);
      assert.match(
        text,
        /fork --id <job-id> --writable --restricted --creative(?: --wait)? --prompt/u
      );
      assert.match(text, /read_file.*key renders.*trade-offs/u);
      assert.match(text, /Codex App.*TUI.*computer_use.*codex resume <id>/u);
      assert.match(text, /cospan fork.*--writable --restricted --worktree/u);
      assert.match(text, /--approve-for-me.*Guardian.*workspace-write/u);
      assert.match(text, /MUST attach each original file via `--image <path>`/u);
      assert.match(text, /`ultra`.*cannot write workspace files.*\.result\.md/u);
      assert.match(text, /scratch file.*stdout.*<= 2 KB.*P0\/P1.*full report path/u);
    }
    assert.match(skill, /`persistent`/u);
    const readme = path.join(pluginDir, 'README.md');
    const readmeText = fs.readFileSync(readme, 'utf8');
    assert.match(readmeText, /- `rules\/AGENTS\.md` \(AGY collaboration rule\)/);
    assert.doesNotMatch(readmeText, /cospan-flow/);

    assert.throws(
      () =>
        installForAgyHost({
          ...slim,
          withAgyRule: true,
          agyRuleSource: path.join(pluginsRoot, 'missing.md'),
        }),
      /collaboration rule source not found: .*missing\.md/
    );
    assert.deepEqual(fs.readdirSync(path.join(pluginDir, 'skills')).sort(), skills);
    assert.ok(fs.existsSync(rule));

    assert.equal(installForAgyHost({ ...slim, withAgyRule: false }).rule, undefined);
    assert.ok(!fs.existsSync(rule));
    assert.doesNotMatch(fs.readFileSync(readme, 'utf8'), /rules\/AGENTS\.md/);
  });
});

test('localized audit docs and the packaged Codex skill use the supported CLI options', () => {
  for (const language of ['', '.zh-CN', '.zh-TW', '.ja', '.ko']) {
    const file = `README${language}.md`;
    const readme = fs.readFileSync(path.join(ROOT_DIR, file), 'utf8');
    for (const option of [
      '`agy-codex quota`',
      'agy-codex quota [--offline] [--json]',
      'agy-codex doctor [--check] [--ping] [--quota]',
      '--include-codex-sessions',
      '--codex-sessions-dir',
      'codex_sessions',
      'models_cache.json',
      '`auto`',
      '`autopilot.balance`',
      '`autopilot.offload_routine`',
      '`autopilot.fanout`',
      '--service-tier fast|standard|inherit',
      '--service-tier standard',
      '`service_tier`',
      'service_tier="default"',
      'agy-codex install --profile astra',
      'agy-codex profile astra',
      '--model astra --effort persistent',
      '<id>.result.md',
    ]) {
      assert.ok(readme.includes(option), `${file} is missing ${option}`);
    }
  }
  const cospanBin = '<skill-dir>/../../bin/cospan.mjs';
  const skill = renderCodexHostTargetSkill({ targetId: 'codex', cospanBin });
  assert.ok(skill.includes(`node "${cospanBin}" --help`));
  assert.ok(
    skill.includes(
      `node "${cospanBin}" fork --id <job-id> --writable --restricted --creative --prompt`
    )
  );
  assert.ok(skill.includes('node "<skill-dir>/../../bin/agy-codex.mjs" quota --json'));
  assert.match(skill, /Never automatically consume or redeem a reset credit/u);
  assert.doesNotMatch(skill, /`cospan --help`/u);
  assert.equal(fs.readFileSync(path.join(ROOT_DIR, 'skills', 'codex', 'SKILL.md'), 'utf8'), skill);
  const jobs = renderCodexHostJobsSkill();
  assert.match(jobs, /cospan_fork.*job_id.*worktree: true/);
  assert.match(jobs, /cospan_continue.*worktree: true.*fresh checkout/);
  assert.match(jobs, /cospan_restart.*Read-only Codex jobs stay restricted/);
  assert.equal(fs.readFileSync(path.join(ROOT_DIR, 'skills', 'jobs', 'SKILL.md'), 'utf8'), jobs);
});

test('restricted CLI install merges global defaults and is idempotent', () => {
  withTempDir((dir) => {
    const { configFile, run } = cliFixture(dir);
    fs.mkdirSync(path.dirname(configFile));
    const prior = {
      permissions: 'unrestricted',
      updateCheck: false,
      extra: { enabled: true },
      defaults: {
        codex: { model: 'custom-model', askEffort: 'medium', disableNotify: false },
        agy: { effort: 'low' },
      },
      mappings: { codex: { custom: 'custom-model' }, agy: { custom: 'custom-agy-model' } },
    };
    fs.writeFileSync(configFile, JSON.stringify(prior));
    const args = ['--no-flow', '--restricted', '--with-agy-rule'];
    const installed = run('install', '--host', 'agy', '--targets', 'codex', ...args, '--json');
    assert.equal(installed.code, 0, installed.stderr);
    const outcome = JSON.parse(installed.stdout);
    assert.deepEqual(outcome.configFile, { path: configFile, created: false, updated: true });
    const [bundle] = outcome.results;
    assert.deepEqual(bundle.skills, ['cospan-codex', 'cospan-jobs']);
    assert.equal(
      fs.readFileSync(bundle.rule, 'utf8'),
      renderCollaborationRule({ platform: process.platform, cospanBin: COSPAN_BIN })
    );
    const expected = structuredClone(prior);
    expected.permissions = 'restricted';
    expected.defaults.codex.disableNotify = true;
    const content = JSON.stringify(expected, null, 2) + '\n';
    assert.equal(fs.readFileSync(configFile, 'utf8'), content);

    const reinstall = run('install', '--host', 'agy', '--targets= , COdex, codex, ', ...args);
    assert.equal(reinstall.code, 0, reinstall.stderr);
    assert.match(reinstall.stdout, /Verified global config/);
    assert.ok(reinstall.stdout.includes(`  rule: ${bundle.rule}\n`));
    assert.ok(reinstall.stdout.includes('  skills: cospan-codex, cospan-jobs\n'));
    assert.equal(fs.readFileSync(configFile, 'utf8'), content);
  });
});

test('install rejects empty or unknown targets and conflicting permissions flags', () => {
  withTempDir((dir) => {
    const { configFile, run } = cliFixture(dir);
    const cases = [
      [['--targets', ''], /--targets requires at least one target/],
      [['--targets=,,,'], /--targets requires at least one target/],
      [['--targets', 'unknown'], /unknown --targets value: unknown.*agy, codex, claude, dsh, grok/],
      [['--restricted', '--unrestricted'], /cannot combine `--restricted` and `--unrestricted`/],
    ];
    for (const [args, error] of cases) {
      const result = run('install', '--host', 'agy', ...args);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, error);
      assert.ok(!fs.existsSync(configFile));
    }
  });
});

test('restricted install preserves invalid global config and reports the error', () => {
  withTempDir((dir) => {
    const { configFile, run } = cliFixture(dir);
    fs.mkdirSync(path.dirname(configFile));
    fs.writeFileSync(configFile, '{invalid\n');
    const result = run('install', '--host', 'agy', '--restricted');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /invalid JSON in global config/);
    assert.ok(result.stderr.includes(configFile));
    assert.equal(fs.readFileSync(configFile, 'utf8'), '{invalid\n');
  });
});

test('Codex ask, send and resume optionally disable native notifications', () => {
  for (const options of [{ kind: 'ask' }, { kind: 'send' }, { conversationId: 'existing' }]) {
    const base = { prompt: 'hello', workspace: ROOT_DIR, ...options };
    for (const disableNotify of [undefined, false]) {
      const { args } = codexDriver.buildInvocation({ ...base, disableNotify });
      assert.ok(!args.includes('notify=[]'));
    }
    const { args } = codexDriver.buildInvocation({ ...base, disableNotify: true });
    const index = args.indexOf('notify=[]');
    assert.ok(index > 0);
    assert.equal(args[index - 1], '-c');
    assert.equal(index, args.lastIndexOf('notify=[]'));
  }
});

test('effective disableNotify reaches foreground ask, doctor ping and detached jobs', () => {
  withTempDir((dir) => {
    const codexBin = path.join(dir, 'fake-notify-codex.mjs');
    const argvLog = path.join(dir, 'codex-argv.jsonl');
    fs.writeFileSync(
      codexBin,
      [
        "import fs from 'node:fs';",
        'const argv = process.argv.slice(2);',
        'if (argv[0] === "exec") {',
        `  fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(argv) + '\\n');`,
        '}',
        `await import(${JSON.stringify(pathToFileURL(FAKE_FILES.codex).href)});`,
      ].join('\n')
    );
    const { configFile, run } = cliFixture(dir, { CODEX_BIN: codexBin });
    const install = run('install', '--host', 'agy', '--targets', 'codex', '--restricted');
    assert.equal(install.code, 0, install.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), {
      permissions: 'restricted',
      defaults: { codex: { disableNotify: true } },
    });

    for (const args of [
      ['ask', '--to', 'codex', '--service-tier', 'standard', '--prompt', 'hello'],
      ['doctor', '--ping', '--offline', '--json'],
      ['send', '--to', 'codex', '--service-tier', 'fast', '--wait', '--prompt', 'hello'],
      ['continue', '--last', '--to', 'codex', '--wait', '--prompt', 'follow-up'],
    ]) {
      const result = run(...args);
      assert.equal(result.code, 0, result.stderr);
      if (args[0] === 'doctor') assert.equal(JSON.parse(result.stdout).pings.codex.ok, true);
      if (args[0] === 'ask')
        assert.match(result.stderr, /ask target=codex .*service_tier=standard/u);
      if (args[0] === 'send') assert.match(result.stderr, /job .*started .*service_tier=fast/u);
      if (args[0] === 'continue') assert.doesNotMatch(result.stderr, /service_tier=/u);
    }

    const workspaceConfig = { defaults: { codex: { disableNotify: false } } };
    fs.writeFileSync(path.join(dir, 'cospan.config.json'), JSON.stringify(workspaceConfig));
    const overridden = run('ask', '--to', 'codex', '--prompt', 'hello');
    assert.equal(overridden.code, 0, overridden.stderr);
    assert.doesNotMatch(overridden.stderr, /service_tier=/u);

    const calls = fs.readFileSync(argvLog, 'utf8').trim().split('\n').map(JSON.parse);
    const disabled = calls.map((args) => args.includes('notify=[]'));
    assert.deepEqual(disabled, [true, true, true, true, false]);
    assert.equal(calls[3][1], 'resume');
    assert.deepEqual(
      calls.map((args) => args.filter((arg) => arg.startsWith('service_tier='))),
      [['service_tier="default"'], [], ['service_tier="fast"'], [], []]
    );
  });
});

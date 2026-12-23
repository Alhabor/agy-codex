import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_PROFILE,
  parseRuleHeader,
  PROFILE_DETAILS,
  renderCollaborationRule,
  RULE_PROFILES,
  validateProfileName,
} from '../../src/agy-codex/rule-profiles.mjs';

test('each profile renders its routing and a round-trippable header', () => {
  assert.deepEqual(RULE_PROFILES, ['auto', 'eco', 'balanced', 'thorough', 'astra']);
  assert.equal(DEFAULT_PROFILE, 'auto');
  const expected = {
    auto: [
      'flagship/low',
      'flagship/medium',
      'flagship/medium',
      'flagship/high',
      'flagship/high',
      'flagship/high',
    ],
    eco: ['sol/low', 'sol/medium', 'sol/low', 'sol/high'],
    balanced: ['sol/low', 'sol/high', 'sol/medium', 'sol/high'],
    thorough: [
      'sol/low',
      'astra/medium',
      'sol/low',
      'sol/medium',
      'astra/low',
      'astra/high',
      'astra/high',
      'astra/xhigh',
      'astra/max',
    ],
    astra: [
      'astra/low',
      'astra/medium',
      'astra/high',
      'astra/high',
      'astra/high',
      'astra/max',
      'astra/ultra',
    ],
  };
  for (const profile of RULE_PROFILES) {
    const rule = renderCollaborationRule({ profile });
    const options = { profile, permissions: 'restricted' };
    assert.deepEqual(parseRuleHeader(rule), options);
    assert.deepEqual(parseRuleHeader(rule.replaceAll('\n', '\r\n')), options);
    assert.deepEqual(
      [...rule.matchAll(/`--model (\w+) --effort (\w+)`/gu)].map((m) => `${m[1]}/${m[2]}`),
      expected[profile]
    );
    assert.equal(PROFILE_DETAILS[profile].routing.length, expected[profile].length);
    assert.match(rule, /Never invoke raw `codex exec` directly/u);
    assert.match(rule, /shell scripts, helper wrappers, heredocs, or subprocess calls/u);
    assert.match(
      rule,
      /sandbox settings, startup gate, job tracking, and default `agy-codex stats`/u
    );
    assert.match(rule, /through `cospan` \(`send`, `continue`, `fork`, `ask`, or `flow`\)/u);
    assert.match(rule, /`agy-codex quota --json` \(read-only, zero model tokens\)/u);
    assert.match(rule, /multi-job.*`astra`.*`max`.*`ultra`/u);
    assert.match(rule, /`tight`.*`sol`.*`low`.*`medium`/u);
    assert.match(rule, /`exhausted`.*Pause Codex dispatch.*reset time.*reset credits/u);
    assert.match(rule, /Never automatically consume or redeem a reset credit/u);
    assert.match(
      rule,
      /“Update agy-codex”.*“帮我更新一下 agy-codex”, first run `agy-codex doctor`/u
    );
    assert.match(rule, /`node "<path>\/bin\/agy-codex\.mjs" doctor` using the absolute CLI path/u);
    assert.match(rule, /Git checkouts use `agy-codex upgrade` or `node .* upgrade`/u);
    assert.match(rule, /For npm installs, use the package manager update and reinstall commands/u);
    assert.match(rule, /`models_cache\.json`.*new reasoning levels.*without manual config edits/u);
    assert.match(rule, /WaitMsBeforeAsync: 500/u);
    assert.match(rule, /NotificationTimeoutSeconds: 300/u);
    assert.doesNotMatch(rule, /gpt-\d|local config defaults to max/iu);
  }
});

test('Astra separates writable implementation tiers from restricted reviews and audits', () => {
  const rule = renderCollaborationRule({ profile: ' Astra ' });
  assert.match(rule, /Quick sanity check.*`ask`.*--model astra --effort low/u);
  assert.match(rule, /Scoped logic.*interaction fixes.*`send` \(writable\).*--effort medium/u);
  assert.match(rule, /Multi-file.*default.*`send` \(writable\).*--effort high/u);
  assert.match(rule, /Adversarial.*empirical.*`send --readonly --restricted`.*--effort high/u);
  assert.match(
    rule,
    /architecture.*security.*persistence.*--readonly --restricted.*--effort high/u
  );
  assert.match(
    rule,
    /Concurrency.*state machines.*read-only review.*continue.*fork.*--effort max/u
  );
  assert.match(
    rule,
    /Repo-wide.*chaos\/fuzz.*blueprints.*--readonly --restricted.*--effort ultra/u
  );
  assert.equal(parseRuleHeader(rule.replace('profile: astra', 'profile: unknown')), null);
});

test('auto prioritizes judgment over size and gates only routine builds on pacing', () => {
  const rule = renderCollaborationRule();
  assert.match(rule, /mechanical or known-pattern edits in AGY.*across many files/u);
  assert.match(rule, /one or two files.*algorithms, parsers, state machines.*unknown root cause/u);
  assert.match(rule, /tricky logic.*one file.*--model flagship --effort medium/u);
  assert.match(rule, /non-visual module.*offload_routine.*--model flagship --effort medium/u);
  assert.match(rule, /autopilot\.balance.*autopilot\.recommended\.build.*workhorse/u);
  assert.match(
    rule,
    /Fresh writable builds default to `flagship` with `--effort medium` even in `surplus`/u
  );
  assert.match(
    rule,
    /Reserve `--effort high` for high-stakes audits, design reviews, complex architecture, concurrency or deep refactors/u
  );
  assert.doesNotMatch(rule, /<=2 files|>=3 files|80 lines|100 lines|40\+ lines/u);
  assert.match(rule, /quota pauses.*codex_only takes precedence.*eligible work/u);
  assert.match(rule, /P0\/P1 only.*1 pre-merge audit/u);
  assert.match(rule, /two failed attempts.*both failed hypotheses/u);
  assert.match(rule, /disjoint file ownership.*autopilot\.fanout/u);
  assert.match(rule, /Never split simple work or invent busywork/u);
});

test('profiles delegate verifiable frontend work and keep large reports out of context', () => {
  for (const profile of RULE_PROFILES) {
    const rule = renderCollaborationRule({ profile });
    assert.match(rule, /color palette, typography, layout\/UX direction.*real-device acceptance/u);
    if (profile === 'auto') {
      assert.match(rule, /^5\. .*`flagship`\/`high`.*Never auto-use `ultra`/mu);
      assert.match(rule, /Never auto-dispatch `--effort ultra`/u);
      assert.match(
        rule,
        /No AGY double-reading.*No double-testing.*warm-session hygiene.*One-pass delivery/su
      );
    } else {
      assert.doesNotMatch(rule, /In auto,|`auto`|codex_only|offload_routine/u);
      assert.match(rule, /interaction bug fixes.*a11y.*iOS Safari.*WeChat WebView.*BFCache/u);
      assert.match(rule, /performance.*dead-CSS pruning.*Playwright\/Node/u);
      assert.match(rule, /`abundant`.*non-visual.*>1 file or 40\+ lines.*test or command/u);
      if (profile === 'eco') assert.match(rule, /^5\. .*Sol audit tier/mu);
      else assert.match(rule, /^5\. .*`astra`\/`high`.*`astra`\/`ultra`/mu);
    }
    assert.match(rule, /Forbid unrequested visual, layout, palette, or styling drift unless/u);
    assert.match(rule, /trivial edits under two minutes.*renames.*docs.*unaligned requirements/u);
    assert.match(rule, /^5\. .*link\/reference.*query-plan.*chaos\/fuzz.*I\/O-.*compute-heavy/mu);
    assert.match(rule, /^5\. .*background.*`send --readonly --restricted`.*in-memory scripts/mu);
    assert.match(rule, /`ultra`.*cannot write workspace files.*jobs\/<id>\.result\.md/u);
    assert.match(rule, /writable blueprint.*scratch file.*<= 2 KB.*P0\/P1.*report path/u);
    assert.match(rule, /30–60m.*`cospan send`.*120m.*NEVER pass `--effort persistent`/u);
    assert.match(rule, /user explicitly requests.*--effort persistent --timeout 4h.*12h/u);
  }
});

test('design review precedes implementation without changing profile model routing', () => {
  for (const profile of RULE_PROFILES) {
    const rule = renderCollaborationRule({ profile });
    const model = profile === 'eco' ? 'sol' : profile === 'auto' ? 'flagship' : 'astra';
    if (profile === 'auto') {
      assert.match(rule, /creative ceiling +\| After read-only review, `continue` or `fork`/u);
    } else {
      assert.match(rule, /deep refactors +\| After read-only review, `continue` or `fork`/u);
    }
    assert.ok(rule.includes(`send --readonly --restricted --to codex --model ${model}`));
    assert.match(
      rule,
      /complex architecture.*concurrency.*algorithms.*3D.*physics.*deep refactors/u
    );
    assert.match(rule, /inspect the codebase.*trade-offs.*aligned with the user.*warm session/u);
    assert.match(rule, /continue --id <job-id> --writable --restricted.*fork.*competing designs/u);
    if (profile === 'auto' || profile === 'astra' || profile === 'thorough') {
      assert.match(rule, /leave the architecture open.*challenge assumptions.*test each design/u);
    }
  }
});

test('the Codex skill and AGY rule distinguish engineering from creative delegation', () => {
  const skill = fs.readFileSync(new URL('../../skills/codex/SKILL.md', import.meta.url), 'utf8');
  for (const text of [renderCollaborationRule(), skill]) {
    assert.match(
      text,
      /explicit user request.*--service-tier fast\|standard\|inherit.*service_tier/u
    );
    assert.match(
      text,
      /Engineering Track.*routine tasks.*file scope.*acceptance commands.*visual polish/u
    );
    assert.match(
      text,
      /--creative.*--goal-only.*--raw.*prompt verbatim.*intent.*acceptance criteria/u
    );
    assert.match(
      text,
      /user approves.*read-only review.*implement or render.*fork --id <job-id> --writable --restricted --creative --prompt/u
    );
    assert.match(text, /original references.*objective environment facts/u);
    assert.match(text, /MUST open and inspect.*renders.*charts.*UI previews.*read_file/u);
    assert.match(text, /Show the user key renders.*core trade-offs directly/u);
    assert.match(
      text,
      /cross-ecosystem.*parallel fan-out.*adversarial cross-review.*quota.*stats/u
    );
    assert.match(
      text,
      /recommend.*Codex App.*TUI.*mid-turn steering.*computer_use.*GPU.*persistent/u
    );
    assert.match(
      text,
      /Best-of-N.*cospan fork.*--worktree.*new thread.*Codex-managed Git worktree/u
    );
    assert.match(text, /approval_policy="never".*Blender.*--approve-for-me.*initial writable/u);
    assert.match(text, /Guardian.*workspace-write.*may deny.*--unrestricted/u);
    assert.match(text, /Never prescribe architecture.*file structure.*view_image.*iterate/u);
    assert.match(text, /AGY MUST attach each original file via `--image <path>`/u);
    assert.match(text, /--add-dir.*writable `send`.*--allow-network.*continue.*--readonly/u);
    assert.match(text, /`ask` is always read-only.*--image.*rejects.*--add-dir.*--allow-network/u);
    assert.match(text, /Copy codex resume.*finish or pause.*cospan cancel <job-id>/u);
    assert.match(text, /stop before.*codex resume <id>.*resume_command/u);
    assert.match(text, /resume_command.*cospan status <job-id> --json/u);
  }
  assert.match(skill, /images: .*cospan_ask.*creative: true.*cospan_fork/u);
  assert.match(skill, /approve_for_me: true.*cospan_send.*worktree: true/u);
  assert.match(skill, /cospan_fork.*job_id.*writable: true.*restricted: true/u);
  assert.match(skill, /readonly: true.*enforces.*restricted: true/u);
  assert.match(skill, /add_dirs` only on `cospan_send`.*allow_network: true.*cospan_continue/u);
  assert.match(skill, /cospan_ask` is always read-only.*rejects both grants/u);
  assert.match(skill, /Omit `images` and `add_dirs`.*at least one nonblank path/u);
});

test('all five CLI references document Codex options and native handoff', () => {
  for (const suffix of ['', '.zh-CN', '.zh-TW', '.ja', '.ko']) {
    const file = `README${suffix}.md`;
    const readme = fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    for (const option of [
      'send --readonly --restricted --to codex --model astra',
      'continue --id <job-id> --writable --restricted',
      'cospan fork --id <job-id> --writable --restricted --worktree',
      'Best-of-N',
      'Guardian',
      '--approve-for-me',
      'approval_policy="never"',
      'workspace-write',
      'read_file',
      'Antigravity + Cospan',
      'Codex App',
      'computer_use',
      '--image',
      '--add-dir',
      '--allow-network',
      'cospan fork --id <job-id> --writable --restricted --creative --prompt',
      '--goal-only',
      '--effort persistent --timeout 4h',
      '12h',
      'cospan cancel <job-id>',
      'codex resume <id>',
      'cospan status <job-id> --json',
      'resume_command',
    ])
      assert.ok(readme.includes(option), `${file} missing ${option}`);
  }
});

test('sandbox guidance follows the selected permission mode', () => {
  const restricted = renderCollaborationRule();
  const unrestricted = renderCollaborationRule({ permissions: 'unrestricted' });
  assert.match(restricted, /Never pass `--unrestricted` unless explicitly approved/u);
  assert.match(restricted, /Always use `send --readonly --restricted` for audits/u);
  assert.match(
    restricted,
    /Codex typically has no outbound network access.*network fetches in AGY/u
  );
  assert.match(unrestricted, /Always use `send --readonly --restricted` for audits and reviews/u);
  assert.doesNotMatch(unrestricted, /no outbound network access/u);
  assert.deepEqual(parseRuleHeader(unrestricted), {
    profile: DEFAULT_PROFILE,
    permissions: 'unrestricted',
  });
  assert.throws(() => renderCollaborationRule({ permissions: 'bogus' }), /Invalid permissions/u);
});

test('installed recipes call the quoted script on POSIX and Windows', () => {
  const posix = renderCollaborationRule({ cospanBin: '/opt/AGY Tools/cospan.mjs' });
  const prefix = 'node "/opt/AGY Tools/cospan.mjs"';
  assert.ok(posix.includes('node "/opt/AGY Tools/agy-codex.mjs" quota --json'));
  for (const recipe of [
    'send --to codex ...',
    'continue --id <job-id> ...',
    'fork --id <job-id> ...',
    'wait <job-id> --timeout 30m',
    'wait <id1> <id2> --timeout 30m',
  ]) {
    assert.ok(posix.includes(`\`${prefix} ${recipe}\``));
  }
  assert.doesNotMatch(posix, /`cospan (?:send|wait|continue) /u);
  assert.match(posix, /independent acceptance.*modified files in non-git workspaces/u);
  assert.match(
    posix,
    /Independently inspect `git diff --stat`.*modified files in non-git workspaces/u
  );

  const windows = renderCollaborationRule({
    platform: 'win32',
    cospanBin: String.raw`C:\Program Files\AGY\cospan.mjs`,
  });
  const winPrefix = 'node "C:/Program Files/AGY/cospan.mjs"';
  assert.ok(windows.includes('node "C:/Program Files/AGY/agy-codex.mjs" quota --json'));
  assert.ok(windows.includes(`\`${winPrefix} send --to codex --wait ...\``));
  assert.ok(windows.includes(`\`${winPrefix} continue --id <job-id> --wait ...\``));
  assert.ok(
    windows.includes(
      `${winPrefix} fork --id <job-id> --writable --restricted --creative --wait --prompt`
    )
  );
  assert.doesNotMatch(windows, /`cospan (?:send|wait|continue) /u);
});

test('the wait recipe keeps Windows jobs attached and bounds POSIX waits', () => {
  const windows = renderCollaborationRule({ platform: 'win32' });
  assert.match(windows, /cospan send --to codex --wait/u);
  assert.match(windows, /cospan continue --id <job-id> --wait/u);
  assert.match(windows, /cospan fork --id <job-id> --wait/u);
  assert.match(
    windows,
    /single `run_command`.*WaitMsBeforeAsync: 500.*NotificationTimeoutSeconds: 300/u
  );
  assert.match(windows, /Never split dispatch and wait on Windows/u);
  assert.doesNotMatch(windows, /cospan wait <job-id>/u);
  const posix = renderCollaborationRule({ platform: 'posix' });
  assert.match(posix, /cospan wait <job-id> --timeout 30m/u);
  assert.match(posix, /cospan wait <id1> <id2> --timeout 30m/u);
  assert.match(posix, /Exit code `2` means the job is still running/u);
});

test('profile validation and default asset retain their public contracts', () => {
  assert.equal(validateProfileName(' EcO  '), 'eco');
  assert.throws(() => validateProfileName('fast'), /Choose auto, eco, balanced, thorough, astra/u);
  assert.equal(parseRuleHeader(''), null);
  assert.equal(parseRuleHeader('\n' + renderCollaborationRule()), null);
  const asset = fs.readFileSync(new URL('../../assets/agy-codex-rule.md', import.meta.url), 'utf8');
  assert.equal(asset, renderCollaborationRule({ profile: 'auto', permissions: 'restricted' }));
});

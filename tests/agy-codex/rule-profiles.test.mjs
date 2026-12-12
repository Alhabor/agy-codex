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
  assert.deepEqual(RULE_PROFILES, ['eco', 'balanced', 'thorough']);
  const expected = {
    eco: ['sol/low', 'sol/medium', 'sol/low', 'sol/high'],
    balanced: ['sol/low', 'sol/high', 'sol/medium', 'sol/high'],
    thorough: ['sol/low', 'astra/high', 'sol/high', 'astra/high'],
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
    assert.equal(PROFILE_DETAILS[profile].routing.length, 4);
    assert.equal((rule.match(/`send --readonly --restricted`/gu) ?? []).length, 4);
    assert.match(rule, /Never invoke raw `codex exec` directly/u);
    assert.match(rule, /shell scripts, helper wrappers, heredocs, or subprocess calls/u);
    assert.match(
      rule,
      /sandbox settings, startup gate, job tracking, and default `agy-codex stats`/u
    );
    assert.match(rule, /through `cospan` \(`send`, `ask`, or `flow`\)/u);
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
    assert.match(rule, /`models_cache\.json`.*new reasoning levels without manual config edits/u);
    assert.match(rule, /WaitMsBeforeAsync: 500/u);
    assert.match(rule, /NotificationTimeoutSeconds: 300/u);
    assert.doesNotMatch(rule, /gpt-\d|local config defaults to max/iu);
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
    'wait <job-id> --timeout 30m',
    'wait <id1> <id2> --timeout 30m',
  ]) {
    assert.ok(posix.includes(`\`${prefix} ${recipe}\``));
  }
  assert.doesNotMatch(posix, /`cospan (?:send|wait|continue) /u);
  assert.match(posix, /independent acceptance.*modified files in non-git workspaces/u);
  assert.match(posix, /Independently inspect `git diff`.*modified files in non-git workspaces/u);

  const windows = renderCollaborationRule({
    platform: 'win32',
    cospanBin: String.raw`C:\Program Files\AGY\cospan.mjs`,
  });
  const winPrefix = 'node "C:/Program Files/AGY/cospan.mjs"';
  assert.ok(windows.includes('node "C:/Program Files/AGY/agy-codex.mjs" quota --json'));
  assert.ok(windows.includes(`\`${winPrefix} send --to codex --wait ...\``));
  assert.ok(windows.includes(`\`${winPrefix} continue --id <job-id> --wait ...\``));
  assert.doesNotMatch(windows, /`cospan (?:send|wait|continue) /u);
});

test('the wait recipe keeps Windows jobs attached and bounds POSIX waits', () => {
  const windows = renderCollaborationRule({ platform: 'win32' });
  assert.match(windows, /cospan send --to codex --wait/u);
  assert.match(windows, /cospan continue --id <job-id> --wait/u);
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
  assert.throws(() => validateProfileName('fast'), /Choose eco, balanced, thorough/u);
  assert.equal(parseRuleHeader(''), null);
  assert.equal(parseRuleHeader('\n' + renderCollaborationRule()), null);
  const asset = fs.readFileSync(new URL('../../assets/agy-codex-rule.md', import.meta.url), 'utf8');
  assert.equal(asset, renderCollaborationRule({ profile: 'balanced', permissions: 'restricted' }));
});

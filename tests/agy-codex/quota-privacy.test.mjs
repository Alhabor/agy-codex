import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatQuota } from '../../src/agy-codex/quota.mjs';
import { fixture } from '../helpers/agy-quota.mjs';

test('quota rejects conflicting flags and unsafe acknowledgements', (t) => {
  const f = fixture(t);
  const ack = ['--ack', 'model:new:gpt-6.3-sol'];
  const cases = [
    ['--offline', '--refresh'],
    ['--codex-only', '--refresh'],
    ...['--refresh', '--offline', '--codex-only'].map((flag) => [...ack, flag]),
    [...ack, '--agy-group', '3p'],
    ['--ack', ''],
    ['--choice', ''],
    ...[
      '',
      ' ',
      ' adopt',
      'later ',
      'not now',
      '/Users/example',
      'dir:/tmp/example',
      'D:/example',
      'sk-example',
      'eyJtest.x.y',
    ].map((choice) => [...ack, '--choice', choice]),
  ];
  for (const args of cases) {
    const result = f.run('quota', ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Cannot combine|Invalid --(?:ack|choice)|--choice requires/u);
    assert.doesNotMatch(result.stderr, /example|eyJtest/u);
  }
  assert.equal(fs.existsSync(f.pidFile), false);
  assert.equal(fs.existsSync(path.join(f.env.COSPAN_HOME, 'watch.json')), false);
});

test('live and offline quota redact private paths and mirrored secrets', async (t) => {
  const f = fixture(t);
  const metadata = [
    'token',
    'secret',
    'password',
    'passwd',
    'api_key',
    'apiKey',
    'credential',
    'auth',
  ].map((key, i) => ({ [key]: 'opaque-' + i }));
  const limits = {
    plan_type: 'opaque-0',
    limit_id: 'safe-auth-id',
    limit_name: 'name /Users/example/file',
    primary: { used_percent: 10, window_minutes: 60 },
    credits: { balance: 'C:\\example\\balance' },
    individual_limit: { used: 1, limit: 3, unit: '/private/example' },
  };
  const rateLimitsByLimitId = Object.fromEntries(
    metadata.map((_, i) => [`opaque-${i}`, { primary: limits.primary }])
  );
  f.scenario({ metadata, rateLimits: limits, rateLimitsByLimitId });
  fs.mkdirSync(f.sessionsDir, { recursive: true });
  const payload = { type: 'token_count', rate_limits: limits, metadata };
  fs.writeFileSync(
    path.join(f.sessionsDir, 'event.jsonl'),
    JSON.stringify({ type: 'event_msg', payload })
  );
  for (const offline of [false, true]) {
    const data = await f.read({ offline });
    assert.equal(data.source, offline ? 'offline_cache' : 'live');
    assert.equal(data.windows[0].bucket, 'safe-auth-id');
    assert.equal(data.plan_type, '[redacted]');
    assert.doesNotMatch(JSON.stringify(data) + formatQuota(data), /example|opaque-/u);
  }
});

test('quota subprocess strips secrets and preserves ordinary settings', async (t) => {
  const f = fixture(t);
  const absent = [
    'APP_PASSWD',
    'PRIVATE_KEY',
    'ACCESS_KEY',
    'CREDENTIALS',
    'COOKIE',
    'DATABASE_URL',
    'REDIS_URL',
    'TEST_DSN',
    'AWS_REGION',
    'HTTPS_PROXY',
    'OTHER_URL',
  ];
  const present = {
    HOME: f.dir,
    HTTP_PROXY: 'http://localhost:1234',
    XDG_CONFIG_HOME: f.dir,
    FAKE_MODE: 'test',
  };
  const env = {
    ...f.env,
    ...Object.fromEntries(absent.map((key) => [key, 'synthetic'])),
    ...present,
    HTTPS_PROXY: 'http://user:pass@localhost:4567',
    OTHER_URL: 'prefix redis://user:pass@localhost',
  };
  fs.writeFileSync(path.join(f.dir, 'env-check.json'), JSON.stringify({ absent, present }));
  f.scenario({ rateLimits: { planType: 'plus' } }, 'check-env');
  assert.equal((await f.read({ env })).source, 'live');
});

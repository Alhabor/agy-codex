import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateQuotaPacing } from '../../src/agy-codex/autopilot.mjs';
import { installAgyCodex } from '../../src/agy-codex/lifecycle.mjs';
import { autoEfforts } from '../../src/agy-codex/profile-routing.mjs';
import { emitPassiveCodexHeartbeat } from '../../src/agy-codex/quota.mjs';
import { renderCollaborationRule } from '../../src/agy-codex/rule-profiles.mjs';
import { readWatchScope } from '../../src/agy-codex/watch.mjs';
import { classifyCodexModels } from '../../src/runtime/targets/codex-models-cache.mjs';
import { loadEffectiveConfig } from '../../src/runtime/targets/config.mjs';
import { rmTree } from '../helpers/windows.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

function tempEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-autopilot-hard-'));
  t.after(() => rmTree(dir));
  const codexHome = path.join(dir, 'codex');
  const cospanHome = path.join(dir, 'cospan');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(cospanHome, { recursive: true });
  const prev = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = cospanHome;
  t.after(() => {
    if (prev === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prev;
  });
  return { dir, codexHome, cospanHome, env: { ...process.env, COSPAN_HOME: cospanHome } };
}

test('round-2 hardening: pin provenance, direct flagship, windowless exhausted', () => {
  // 1. Explicit pin provenance preserves gpt-6.3-astra even when gpt-7-orion appears.
  const withOrion = [
    {
      slug: 'gpt-7-orion',
      visibility: 'list',
      priority: 1,
      description: 'Our most capable frontier model.',
      supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
    },
    {
      slug: 'gpt-6.3-astra',
      visibility: 'list',
      priority: 2,
      supported_reasoning_levels: ['high'],
    },
    {
      slug: 'gpt-6.2-sol',
      visibility: 'list',
      priority: 3,
      supported_reasoning_levels: ['medium'],
    },
  ];
  assert.equal(
    classifyCodexModels(withOrion, false, { astra: 'gpt-6.3-astra' }, new Set(['astra'])).roles
      .flagship.slug,
    'gpt-6.3-astra'
  );
  // 2. Direct flagship mapping is honored in semantic classification & quota recommendations.
  assert.equal(
    classifyCodexModels(withOrion, false, { flagship: 'corp/direct' }).roles.flagship.slug,
    'corp/direct'
  );

  // 3. Exhausted window without window_minutes still governs when it resets later (24h > 1h).
  const epoch1h = Math.floor(NOW / 1000) + HOUR;
  const epoch24h = Math.floor(NOW / 1000) + DAY;
  const dual = evaluateQuotaPacing(
    {
      ok: true,
      source: 'live',
      ordinary_usage_allowed: true,
      rate_limit_reached_type: null,
      spend_control_reached: false,
      credits: null,
      reset_credits: null,
      windows: [
        {
          bucket: 'codex',
          slot: 'primary',
          window_minutes: 300,
          used_percent: 100,
          remaining_percent: 0,
          resets_at: new Date(epoch1h * 1000).toISOString(),
          resets_at_epoch: epoch1h,
          resets_in_seconds: HOUR,
          expired: false,
        },
        {
          bucket: 'codex',
          slot: 'secondary',
          window_minutes: null,
          used_percent: 100,
          remaining_percent: 0,
          resets_at: new Date(epoch24h * 1000).toISOString(),
          resets_at_epoch: epoch24h,
          resets_in_seconds: DAY,
          expired: false,
        },
      ],
    },
    'codex'
  );
  assert.equal(dual.pacing.posture, 'exhausted');
  assert.equal(dual.pacing.resets_in_seconds, DAY);
});

test('round-2 hardening: adaptive alternatives, partial reinstall, and watch filter', async (t) => {
  const { dir, codexHome, cospanHome, env } = tempEnv(t);
  const withOrion = [
    {
      slug: 'gpt-7-orion',
      visibility: 'list',
      priority: 1,
      description: 'Our most capable frontier model.',
      supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
    },
    {
      slug: 'gpt-6.3-astra',
      visibility: 'list',
      priority: 2,
      supported_reasoning_levels: ['high'],
    },
    {
      slug: 'gpt-6.2-sol',
      visibility: 'list',
      priority: 3,
      supported_reasoning_levels: ['medium'],
    },
  ];

  // 4. High-only flagship does not emit hardcoded low alternative in auto rule.
  const rule = renderCollaborationRule({
    profile: 'auto',
    efforts: {
      flagship: { low: 'high', medium: 'high', high: 'high', max: 'high', ultra: 'high' },
      workhorse: {
        low: 'medium',
        medium: 'medium',
        high: 'medium',
        max: 'medium',
        ultra: 'medium',
      },
    },
  });
  assert.doesNotMatch(rule, /`flagship`\/`low`/u);
  assert.match(rule, /`flagship`\/`high` in `surplus`/u);

  // 5. Partial --model-map sol=... preserves existing pinned astra during autoEfforts planning.
  fs.writeFileSync(
    path.join(codexHome, 'models_cache.json'),
    JSON.stringify({ models: withOrion })
  );
  fs.writeFileSync(
    path.join(cospanHome, 'config.json'),
    JSON.stringify({ mappings: { codex: { astra: 'gpt-6.3-astra' } } })
  );
  const { config } = loadEffectiveConfig({ workspaceRoot: null, codexHome });
  const planned = autoEfforts(config, { sol: 'gpt-6.2-sol' });
  assert.equal(planned.flagship.low, 'high');
  assert.equal(planned.workhorse.high, 'medium');

  // 6. Sensitive slugs are filtered out before persisting watch.json.
  const freshCodex = path.join(dir, 'fresh-codex');
  fs.mkdirSync(freshCodex, { recursive: true });
  const pluginsRoot = path.join(dir, 'plugins');
  installAgyCodex({
    profile: 'auto',
    pluginsRoot,
    codexHome: freshCodex,
    noBinLink: true,
    force: true,
  });
  fs.writeFileSync(
    path.join(freshCodex, 'models_cache.json'),
    JSON.stringify({
      models: [
        { slug: 'gpt-6.3-astra', visibility: 'list', priority: 1 },
        { slug: '/Users/alice/sk-secret-123', visibility: 'list', priority: 2 },
      ],
    })
  );
  const notices = [];
  await emitPassiveCodexHeartbeat(
    { target: 'codex' },
    { codexHome: freshCodex, env, now: NOW, write: (s) => notices.push(s) }
  );
  const scope = readWatchScope({ codexHome: freshCodex, apiKeyMode: false, env });
  assert.deepEqual(scope.known_slugs, ['gpt-6.3-astra']);
  assert.deepEqual(notices, []);
});

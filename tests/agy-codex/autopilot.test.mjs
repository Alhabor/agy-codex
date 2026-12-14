import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acknowledgeCodexQuotaAlert,
  computeWindowPacing,
  evaluateQuotaPacing,
  seedCodexModelWatch,
} from '../../src/agy-codex/autopilot.mjs';
import { installAgyCodex, switchAgyCodexProfile } from '../../src/agy-codex/lifecycle.mjs';
import {
  emitPassiveCodexHeartbeat,
  formatQuota,
  readCodexQuota,
} from '../../src/agy-codex/quota.mjs';
import { renderCollaborationRule } from '../../src/agy-codex/rule-profiles.mjs';
import { ackWatchItem, readWatchScope, watchScopeKey } from '../../src/agy-codex/watch.mjs';
import { resolveDriverModelAndEffort } from '../../src/runtime/drivers/shared.mjs';
import {
  classifyCodexModels,
  resolveCodexSemanticRole,
} from '../../src/runtime/targets/codex-models-cache.mjs';
import { loadEffectiveConfig } from '../../src/runtime/targets/config.mjs';
import { rmTree, ROOT_DIR } from '../helpers/windows.mjs';

const AGY_CODEX_BIN = path.join(ROOT_DIR, 'bin', 'agy-codex.mjs');

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

function tempEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-autopilot-'));
  t.after(() => rmTree(dir));
  const codexHome = path.join(dir, 'codex');
  const cospanHome = path.join(dir, 'cospan');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(cospanHome, { recursive: true });
  const prevCospanHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = cospanHome;
  t.after(() => {
    if (prevCospanHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevCospanHome;
  });
  return { dir, codexHome, cospanHome, env: { ...process.env, COSPAN_HOME: cospanHome } };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function writeRollout(codexHome, rateLimits, timestamp = new Date(NOW).toISOString()) {
  const file = path.join(codexHome, 'sessions', '2026', '12', '14', 'rollout-1.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: rateLimits },
  });
  fs.writeFileSync(file, line + '\n');
}

function makeWindow({
  bucket = 'codex',
  slot = 'primary',
  windowMinutes = 10080,
  usedPercent = 20,
  resetsInSeconds = 5 * DAY,
  expired = false,
} = {}) {
  const epoch = Math.floor(NOW / 1000) + resetsInSeconds;
  return {
    bucket,
    limit_name: null,
    slot,
    window_minutes: windowMinutes,
    used_percent: usedPercent,
    remaining_percent: 100 - usedPercent,
    resets_at: new Date(epoch * 1000).toISOString(),
    resets_at_epoch: epoch,
    resets_in_seconds: expired ? 0 : resetsInSeconds,
    expired,
  };
}

test('computeWindowPacing handles long vs short windows, smoothing, and invalid entries', () => {
  const longW = computeWindowPacing(
    makeWindow({ windowMinutes: 10080, usedPercent: 13, resetsInSeconds: Math.round(5.75 * DAY) })
  );
  assert.equal(longW.long_window, true);
  assert.equal(longW.elapsed_percent, 17.9);
  assert.equal(longW.pace_ratio, 0.79);
  assert.equal(longW.remaining_days, 5.75);
  assert.equal(longW.daily_budget_percent, 15.1);
  assert.equal(longW.status, 'surplus');

  const shortW = computeWindowPacing(
    makeWindow({ windowMinutes: 300, usedPercent: 40, resetsInSeconds: 2 * HOUR })
  );
  assert.equal(shortW.long_window, false);
  assert.equal(shortW.remaining_days, null);
  assert.equal(shortW.daily_budget_percent, null);
  assert.equal(shortW.elapsed_percent, 60);
  assert.equal(shortW.status, 'surplus');

  const earlyHot = computeWindowPacing(
    makeWindow({ windowMinutes: 10080, usedPercent: 45, resetsInSeconds: 6 * DAY })
  );
  assert.equal(earlyHot.status, 'conserve');
  assert.ok(earlyHot.pace_ratio >= 2);

  const stale = computeWindowPacing(makeWindow({ expired: true }));
  assert.equal(stale.status, 'unknown');
  assert.equal(stale.pace_ratio, null);
});

test('evaluateQuotaPacing picks worst ordinary window, isolates auxiliary, enforces denial', () => {
  const multi = evaluateQuotaPacing(
    {
      ok: true,
      source: 'live',
      ordinary_usage_allowed: true,
      rate_limit_reached_type: null,
      spend_control_reached: false,
      credits: { has_credits: false, unlimited: false, balance: '0' },
      reset_credits: null,
      windows: [
        makeWindow({ bucket: 'codex', slot: 'primary', usedPercent: 10, resetsInSeconds: 5 * DAY }),
        makeWindow({
          bucket: 'codex',
          slot: 'secondary',
          windowMinutes: 300,
          usedPercent: 88,
          resetsInSeconds: 4 * HOUR,
        }),
        makeWindow({
          bucket: 'review',
          slot: 'primary',
          usedPercent: 100,
          resetsInSeconds: 3 * DAY,
        }),
      ],
    },
    'codex'
  );
  assert.equal(multi.pacing.posture, 'tight');
  assert.equal(multi.pacing.slot, 'secondary');

  // Auxiliary bucket at 0% remaining must never force ordinary Codex posture to exhausted.
  const auxOnly = evaluateQuotaPacing(
    {
      ok: true,
      source: 'live',
      ordinary_usage_allowed: true,
      rate_limit_reached_type: null,
      spend_control_reached: false,
      credits: { has_credits: false, unlimited: false, balance: '0' },
      reset_credits: null,
      windows: [
        makeWindow({ bucket: 'codex', slot: 'primary', usedPercent: 10, resetsInSeconds: 5 * DAY }),
        makeWindow({
          bucket: 'review',
          slot: 'primary',
          usedPercent: 100,
          resetsInSeconds: 3 * DAY,
        }),
      ],
    },
    'codex'
  );
  assert.equal(auxOnly.pacing.posture, 'surplus');

  // Hard denial overrides credits.unlimited.
  const deniedUnlimited = evaluateQuotaPacing(
    {
      ok: true,
      source: 'live',
      ordinary_usage_allowed: false,
      rate_limit_reached_type: 'usage_limit',
      spend_control_reached: false,
      credits: { has_credits: true, unlimited: true, balance: '0' },
      reset_credits: null,
      windows: [
        makeWindow({ bucket: 'codex', slot: 'primary', usedPercent: 10, resetsInSeconds: 5 * DAY }),
      ],
    },
    'codex'
  );
  assert.equal(deniedUnlimited.pacing.posture, 'exhausted');
});

test('semantic model discovery adapts to future unknown families and respects pins', (t) => {
  const { codexHome } = tempEnv(t);
  const futureModels = [
    {
      slug: 'gpt-7-orion',
      display_name: 'GPT-7 Orion',
      visibility: 'list',
      priority: 1,
      description: 'Our most capable frontier model.',
      supported_reasoning_levels: ['low', 'medium', 'high', 'max', 'ultra'],
      input_modalities: ['text', 'image', 'audio'],
    },
    {
      slug: 'gpt-7-nova',
      display_name: 'GPT-7 Nova',
      visibility: 'list',
      priority: 2,
      description: 'Fast, go-to model for coding and everyday work.',
      supported_reasoning_levels: ['low', 'medium', 'high'],
    },
    {
      slug: 'gpt-7-mini',
      display_name: 'GPT-7 Mini',
      visibility: 'list',
      priority: 8,
      description: 'Fast and affordable model for easier tasks.',
      supported_reasoning_levels: ['low', 'medium'],
    },
    {
      slug: 'gpt-6.3-astra',
      visibility: 'list',
      priority: 3,
      description: 'Previous generation model.',
      supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
    },
    {
      slug: 'gpt-6.2-sol',
      visibility: 'list',
      priority: 4,
      description: 'Previous generation model.',
      supported_reasoning_levels: ['low', 'medium', 'high'],
    },
  ];
  const classified = classifyCodexModels(futureModels, false, {
    astra: 'gpt-6.3-astra',
    sol: 'gpt-6.2-sol',
    luna: 'gpt-6-luna',
  });
  assert.equal(classified.roles.flagship.slug, 'gpt-7-orion');
  assert.equal(classified.roles.flagship.provisional, true);
  assert.equal(classified.roles.workhorse.slug, 'gpt-7-nova');
  assert.equal(classified.roles.workhorse.provisional, true);
  assert.equal(classified.roles.light.slug, 'gpt-7-mini');
  assert.equal(classified.unknown_families.length, 3);

  // Explicit user pins override inferred roles.
  assert.equal(
    resolveCodexSemanticRole('flagship', futureModels, { astra: 'corp/pinned-flagship' }, false),
    'corp/pinned-flagship'
  );
  assert.equal(
    resolveCodexSemanticRole('workhorse', futureModels, { workhorse: 'corp/custom-wh' }, false),
    'corp/custom-wh'
  );

  // End-to-end driver resolution for semantic roles and defaults.
  writeJson(path.join(codexHome, 'models_cache.json'), { models: futureModels });
  const { config } = loadEffectiveConfig({ workspaceRoot: null, codexHome });
  const flagshipResolved = resolveDriverModelAndEffort({
    targetId: 'codex',
    model: 'flagship',
    effort: 'high',
    config,
    codexHome,
  });
  assert.equal(flagshipResolved.model, 'gpt-7-orion');
  assert.equal(flagshipResolved.effort, 'high');

  const workhorseResolved = resolveDriverModelAndEffort({
    targetId: 'codex',
    model: 'workhorse',
    effort: 'medium',
    config,
    codexHome,
  });
  assert.equal(workhorseResolved.model, 'gpt-7-nova');

  const defaultSemantic = resolveDriverModelAndEffort({
    targetId: 'codex',
    config: { defaults: { codex: { model: 'light', effort: 'low' } } },
    codexHome,
  });
  assert.equal(defaultSemantic.model, 'gpt-7-mini');
});

test('watch seeds silently, surfaces structural new models once, and persists acks', async (t) => {
  const { codexHome, env } = tempEnv(t);
  const cacheFile = path.join(codexHome, 'models_cache.json');
  const initialModels = [
    {
      slug: 'gpt-6.3-astra',
      visibility: 'list',
      priority: 1,
      supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
    },
    {
      slug: 'gpt-6.2-sol',
      visibility: 'list',
      priority: 2,
      supported_reasoning_levels: ['low', 'medium', 'high'],
    },
    {
      slug: 'gpt-6-luna',
      visibility: 'list',
      priority: 9,
      supported_reasoning_levels: ['low', 'medium'],
    },
  ];
  writeJson(cacheFile, { models: initialModels });
  writeRollout(codexHome, {
    limit_id: 'codex',
    plan_type: 'pro',
    primary: {
      used_percent: 25,
      window_minutes: 10080,
      resets_at: Math.floor(NOW / 1000) + 5 * DAY,
    },
  });

  // Seed baseline silently: zero ask_user prompts initially.
  const seeded = seedCodexModelWatch({ codexHome, env, now: NOW });
  assert.equal(seeded.changed, true);
  const firstQuota = await readCodexQuota({ offline: true, codexHome, env, now: NOW });
  assert.deepEqual(firstQuota.autopilot.ask_user, []);

  // Minor same-major astra bump stays silent; newer sol generation (gpt-6.3-sol) surfaces once!
  writeJson(cacheFile, {
    models: [
      ...initialModels,
      {
        slug: 'gpt-6.4-astra',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
      },
      {
        slug: 'gpt-6.3-sol',
        visibility: 'list',
        priority: 2,
        supported_reasoning_levels: ['low', 'medium', 'high'],
      },
    ],
  });
  const secondQuota = await readCodexQuota({ offline: true, codexHome, env, now: NOW });
  assert.deepEqual(
    secondQuota.autopilot.ask_user.map((item) => item.alert_id),
    ['model:new:gpt-6.3-sol']
  );
  assert.match(formatQuota(secondQuota), /Action needed \[model:new:gpt-6\.3-sol\]/u);

  // Acknowledge suppresses it permanently without losing other concurrent acks.
  acknowledgeCodexQuotaAlert({
    id: 'model:new:gpt-6.3-sol',
    choice: 'adopt',
    codexHome,
    env,
    now: NOW,
  });
  ackWatchItem({ codexHome, apiKeyMode: false, env, id: 'quota:test:1', choice: 'ok', now: NOW });
  const afterAck = await readCodexQuota({ offline: true, codexHome, env, now: NOW });
  assert.deepEqual(afterAck.autopilot.ask_user, []);
  const scope = readWatchScope({ codexHome, apiKeyMode: false, env });
  assert.ok(scope.known_slugs.includes('gpt-6.3-sol'));
  assert.equal(scope.acked['model:new:gpt-6.3-sol'].choice, 'adopt');
  assert.equal(scope.acked['quota:test:1'].choice, 'ok');
});

test('passive heartbeat emits once on actionable change and stays silent unseeded', async (t) => {
  const { codexHome, env } = tempEnv(t);
  writeJson(path.join(codexHome, 'models_cache.json'), {
    models: [
      {
        slug: 'gpt-6.3-astra',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: ['low', 'medium', 'high'],
      },
      {
        slug: 'gpt-6.2-sol',
        visibility: 'list',
        priority: 2,
        supported_reasoning_levels: ['low', 'medium', 'high'],
      },
    ],
  });
  writeRollout(codexHome, {
    limit_id: 'codex',
    plan_type: 'pro',
    primary: {
      used_percent: 65,
      window_minutes: 10080,
      resets_at: Math.floor(NOW / 1000) + 6 * DAY,
    },
  });

  // Unseeded scope must remain 100% silent.
  const lines = [];
  const silent = await emitPassiveCodexHeartbeat(
    { target: 'codex' },
    { codexHome, env, now: NOW, write: (s) => lines.push(s) }
  );
  assert.equal(silent, false);
  assert.deepEqual(lines, []);

  // Seed scope: over-pace (65% used on day 1 -> tight) triggers one stderr notice, then dedupes.
  seedCodexModelWatch({ codexHome, env, now: NOW });
  const emitted = await emitPassiveCodexHeartbeat(
    { target: 'codex' },
    { codexHome, env, now: NOW, write: (s) => lines.push(s) }
  );
  assert.equal(emitted, true);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[agy-codex\] quota 35% left, pace .* -> tight/u);

  const duplicate = await emitPassiveCodexHeartbeat(
    { target: 'codex' },
    { codexHome, env, now: NOW, write: (s) => lines.push(s) }
  );
  assert.equal(duplicate, false);
  assert.equal(lines.length, 1);

  // Opt-out env var suppresses heartbeat cleanly.
  const optOut = await emitPassiveCodexHeartbeat(
    { target: 'codex' },
    { codexHome, env: { ...env, COSPAN_HEARTBEAT: '0' }, now: NOW, write: (s) => lines.push(s) }
  );
  assert.equal(optOut, false);
});

test('auto rule adapts effort levels when flagship lacks high/ultra tiers', () => {
  const rule = renderCollaborationRule({
    profile: 'auto',
    efforts: { low: 'low', medium: 'medium', high: 'medium', max: 'medium', ultra: 'medium' },
  });
  assert.match(rule, /--model flagship --effort medium/u);
  assert.doesNotMatch(rule, /--model flagship --effort high/u);
  assert.match(rule, /autopilot\.posture/u);
  assert.match(rule, /quota --ack <id>/u);
});

test('watch isolates auth modes and CLI quota --ack + profile auto migration work', (t) => {
  const { dir, codexHome, cospanHome, env } = tempEnv(t);
  const pluginsRoot = path.join(dir, 'plugins');
  const cacheFile = path.join(codexHome, 'models_cache.json');
  writeJson(cacheFile, {
    models: [
      {
        slug: 'gpt-6.3-astra',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: ['low', 'medium', 'high', 'max'],
      },
      {
        slug: 'gpt-6.2-sol',
        visibility: 'list',
        priority: 2,
        supported_reasoning_levels: ['low', 'medium', 'high'],
      },
    ],
  });
  assert.notEqual(
    watchScopeKey({ codexHome, apiKeyMode: false, env }),
    watchScopeKey({ codexHome, apiKeyMode: true, env })
  );

  // Install astra then migrate to auto: restores pre-astra defaults and seeds watch.json.
  installAgyCodex({ profile: 'astra', pluginsRoot, codexHome, noBinLink: true, force: true });
  const switched = switchAgyCodexProfile({ profile: 'auto', pluginsRoot, codexHome });
  assert.equal(switched.profile, 'auto');
  const cfg = JSON.parse(fs.readFileSync(path.join(cospanHome, 'config.json'), 'utf8'));
  assert.equal(cfg.defaults.codex.effort, 'medium');
  assert.equal(cfg.defaults.codex.model, undefined);
  assert.equal(readWatchScope({ codexHome, apiKeyMode: false, env }).seeded, true);

  // CLI quota --ack persists and prints cleanly.
  const ackRes = spawnSync(
    process.execPath,
    [AGY_CODEX_BIN, 'quota', '--ack', 'model:new:gpt-6.3-sol', '--choice', 'adopt', '--json'],
    { env: { ...env, CODEX_HOME: codexHome }, encoding: 'utf8' }
  );
  assert.equal(ackRes.status, 0, ackRes.stderr);
  const ackJson = JSON.parse(ackRes.stdout);
  assert.equal(ackJson.ok, true);
  assert.equal(ackJson.acked, 'model:new:gpt-6.3-sol');
  assert.equal(ackJson.choice, 'adopt');
  const scope = readWatchScope({ codexHome, apiKeyMode: false, env });
  assert.equal(scope.acked['model:new:gpt-6.3-sol'].choice, 'adopt');
  assert.ok(scope.known_slugs.includes('gpt-6.3-sol'));
});

test('audit regressions: pins, mini exclusion, apiKey fallback, and pacing edges', () => {
  // 1. Explicit pin to gpt-6.3-astra survives when gpt-6.4-astra arrives.
  const models64 = [
    { slug: 'gpt-6.4-astra', visibility: 'list', priority: 1 },
    { slug: 'gpt-6.3-astra', visibility: 'list', priority: 2 },
    { slug: 'gpt-6.2-sol', visibility: 'list', priority: 3 },
  ];
  assert.equal(
    classifyCodexModels(models64, false, { astra: 'gpt-6.3-astra', sol: 'gpt-6.2-sol' }).roles
      .flagship.slug,
    'gpt-6.3-astra'
  );

  // 2. Affordable gpt-7-mini never steals flagship from active gpt-6.3-astra.
  const withMini = [
    {
      slug: 'gpt-7-mini',
      visibility: 'list',
      priority: 1,
      description: 'Fast and affordable model for easier tasks.',
    },
    { slug: 'gpt-6.3-astra', visibility: 'list', priority: 2 },
  ];
  assert.equal(classifyCodexModels(withMini, false).roles.flagship.slug, 'gpt-6.3-astra');

  // 3. API-ineligible Astra falls back to eligible Sol under apiKeyMode.
  const apiModels = [
    { slug: 'gpt-6.3-astra', visibility: 'list', supported_in_api: false },
    { slug: 'gpt-6.2-sol', visibility: 'list', supported_in_api: true },
  ];
  assert.equal(classifyCodexModels(apiModels, true).roles.flagship.slug, 'gpt-6.2-sol');

  // 4. All offline windows expired -> posture unknown even with stale unlimited/denial flags.
  const expiredUnlimited = evaluateQuotaPacing(
    {
      ok: true,
      source: 'offline_cache',
      ordinary_usage_allowed: false,
      rate_limit_reached_type: 'usage_limit',
      spend_control_reached: false,
      credits: { has_credits: true, unlimited: true, balance: '0' },
      reset_credits: null,
      windows: [makeWindow({ expired: true, usedPercent: 100 })],
    },
    'codex'
  );
  assert.equal(expiredUnlimited.pacing.posture, 'unknown');

  // 5. Dual exhausted windows select the longest reset time (24h, not 1h).
  const dualExhausted = evaluateQuotaPacing(
    {
      ok: true,
      source: 'live',
      ordinary_usage_allowed: true,
      rate_limit_reached_type: null,
      spend_control_reached: false,
      credits: null,
      reset_credits: null,
      windows: [
        makeWindow({
          slot: 'primary',
          windowMinutes: 300,
          usedPercent: 100,
          resetsInSeconds: HOUR,
        }),
        makeWindow({
          slot: 'secondary',
          windowMinutes: 10080,
          usedPercent: 100,
          resetsInSeconds: DAY,
        }),
      ],
    },
    'codex'
  );
  assert.equal(dualExhausted.pacing.posture, 'exhausted');
  assert.equal(dualExhausted.pacing.resets_in_seconds, DAY);
});

test('audit regressions: redaction, watch safety, role efforts, and delayed seed', async (t) => {
  const { dir, codexHome, cospanHome, env } = tempEnv(t);
  const cacheFile = path.join(codexHome, 'models_cache.json');

  // 6. Synthetic secrets & private paths in models_cache.json never leak in offline quota JSON.
  writeJson(cacheFile, {
    models: [
      {
        slug: 'gpt-7-orion',
        display_name: 'Orion /Users/alice/secret sk-leak-12345',
        description: 'Key sk-leak-99999 at /Users/alice/private',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: ['high'],
      },
      {
        slug: 'gpt-6.2-sol',
        visibility: 'list',
        priority: 2,
        supported_reasoning_levels: ['medium'],
      },
    ],
  });
  const secretQuota = await readCodexQuota({ offline: true, codexHome, env, now: NOW });
  const serialized = JSON.stringify(secretQuota);
  assert.doesNotMatch(serialized, /sk-leak-|\/Users\/alice/u);

  // 7. Corrupted watch.json throws on write instead of silently wiping scopes.
  fs.writeFileSync(path.join(cospanHome, 'watch.json'), '{broken json');
  assert.throws(() => ackWatchItem({ codexHome, apiKeyMode: false, env, id: 'x:1', now: NOW }));
  fs.rmSync(path.join(cospanHome, 'watch.json'), { force: true });

  // 8. High-only flagship does not force high effort onto medium-only workhorse in auto rule.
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
  assert.match(rule, /--model workhorse --effort medium/u);
  assert.doesNotMatch(rule, /--model workhorse --effort high/u);
  assert.match(rule, /--model flagship --effort high/u);

  // 9. Install before models_cache.json exists auto-seeds later and purge removes watch.json.
  const freshCodex = path.join(dir, 'fresh-codex');
  fs.mkdirSync(freshCodex, { recursive: true });
  const pluginsRoot = path.join(dir, 'plugins2');
  installAgyCodex({
    profile: 'auto',
    pluginsRoot,
    codexHome: freshCodex,
    noBinLink: true,
    force: true,
  });
  assert.equal(readWatchScope({ codexHome: freshCodex, apiKeyMode: false, env }).managed, true);
  assert.equal(readWatchScope({ codexHome: freshCodex, apiKeyMode: false, env }).seeded, false);
  writeJson(path.join(freshCodex, 'models_cache.json'), {
    models: [{ slug: 'gpt-6.3-astra', visibility: 'list', priority: 1 }],
  });
  await emitPassiveCodexHeartbeat({ target: 'codex' }, { codexHome: freshCodex, env, now: NOW });
  assert.equal(readWatchScope({ codexHome: freshCodex, apiKeyMode: false, env }).seeded, true);
});

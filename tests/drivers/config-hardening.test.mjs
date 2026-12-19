import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  installAgyCodex,
  readInstallState,
  switchAgyCodexProfile,
  writeInstallState,
} from '../../src/agy-codex/lifecycle.mjs';
import { detectStaleConfigOverrides } from '../../src/cli/update-check.mjs';
import { resolveCodexModelAndEffort } from '../../src/runtime/drivers/codex.mjs';
import {
  BUILTIN_CONFIG,
  loadEffectiveConfig,
  resolveEffectivePermissions,
} from '../../src/runtime/targets/config.mjs';
import { buildChildEnv, FAKE_FILES, rmTree, runCospan } from '../helpers/windows.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-config-'));
  const home = path.join(root, 'cospan');
  const workspaceRoot = path.join(root, 'workspace');
  const local = path.join(workspaceRoot, '.cospan');
  fs.mkdirSync(home);
  fs.mkdirSync(local, { recursive: true });
  const original = process.env;
  process.env = buildChildEnv(
    {
      HOME: root,
      USERPROFILE: root,
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      COSPAN_AGY_PLUGINS_DIR: path.join(root, 'plugins'),
      AGY_CODEX_BIN_DIR: path.join(root, 'bin'),
      CODEX_HOME: path.join(root, 'codex'),
      COSPAN_NO_UPDATE_CHECK: '1',
      ...Object.fromEntries(
        Object.entries(FAKE_FILES).map(([id, file]) => [`${id.toUpperCase()}_BIN`, file])
      ),
    },
    ['COSPAN_CONFIG']
  );
  t.after(() => {
    process.env = original;
    rmTree(root);
  });
  return {
    workspaceRoot,
    global: path.join(home, 'config.json'),
    workspace: path.join(local, 'config.json'),
    explicit: path.join(root, 'temporary.json'),
    load: (options) => loadEffectiveConfig({ workspaceRoot, ...options }),
  };
}

function astra(config) {
  return resolveCodexModelAndEffort({ model: 'astra', config }).model;
}

test('missing layers keep built-in Astra, Sol and permissions', (t) => {
  const { config, loadedFiles } = fixture(t).load();
  assert.deepEqual(loadedFiles, []);
  assert.deepEqual(config, BUILTIN_CONFIG);
  assert.equal(astra(config), 'gpt-6.3-astra');
  assert.equal(config.mappings.codex.sol, 'gpt-6.2-sol');
  assert.equal(config.defaults.codex.model, 'gpt-6.2-sol');
  assert.equal(config.defaults.codex.askModel, 'gpt-6.2-sol');
  assert.equal(resolveEffectivePermissions(config, 'codex'), 'unrestricted');
});

test('workspace, --config, COSPAN_CONFIG and sparse driver configs pin prior Astra IDs', (t) => {
  const f = fixture(t);
  const pin = { mappings: { codex: { astra: 'gpt-6.2-astra' } } };
  assert.equal(astra(pin), 'gpt-6.2-astra');
  fs.writeFileSync(f.workspace, JSON.stringify(pin));
  fs.writeFileSync(f.explicit, JSON.stringify(pin));
  function check({ config, overrides }, scope) {
    assert.equal(overrides['mappings.codex.astra'].scope, scope);
    assert.equal(config.mappings.codex.astra, 'gpt-6.2-astra');
    assert.equal(astra(config), 'gpt-6.2-astra');
    assert.deepEqual(detectStaleConfigOverrides(overrides), []);
  }
  check(f.load(), 'workspace');
  check(f.load({ explicitConfigPath: f.explicit }), 'explicit');
  process.env.COSPAN_CONFIG = f.explicit;
  check(f.load(), 'explicit');
});

test('explicit --model-map pins survive reload even when matching old global defaults', (t) => {
  const f = fixture(t);
  const astra = 'gpt-6.2-astra';
  const sol = 'gpt-6.1-sol';
  fs.writeFileSync(f.global, JSON.stringify({ mappings: { codex: { astra } } }));
  const opts = {
    binDir: process.env.AGY_CODEX_BIN_DIR,
    modelMap: `astra=${astra},sol=${sol}`,
    noBinLink: true,
  };
  assert.equal(installAgyCodex(opts).diagnostics.modelsCache.mappings.astra.slug, astra);
  assert.equal(installAgyCodex(opts).configFile.updated, false);
  const { config, overrides } = f.load();
  assert.equal(config.mappings.codex.astra, astra);
  assert.equal(config.mappings.codex.sol, sol);
  assert.equal(config.defaults.codex.model, sol);
  assert.equal(config.defaults.codex.askModel, sol);
  assert.deepEqual(detectStaleConfigOverrides(overrides), []);
});

test('damaged, non-object and unreadable configs stop loading with the path', (t) => {
  const f = fixture(t);
  for (const file of [f.global, f.workspace]) {
    for (const content of ['{', 'null', '[]', '"text"']) {
      fs.writeFileSync(file, content);
      assert.throws(f.load, (error) => {
        assert.ok(error.message.includes(file));
        assert.match(error.message, content === '{' ? /invalid JSON/u : /JSON object/u);
        return true;
      });
    }
    fs.unlinkSync(file);
  }
  fs.mkdirSync(f.workspace);
  assert.throws(f.load, /cannot read config file/u);
});

test('invalid permissions fail before later overrides can mask them', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.workspace, JSON.stringify({ permissions: 'unrestricted' }));
  for (const permissions of ['restrictd', null, false]) {
    for (const config of [{ permissions }, { defaults: { codex: { permissions } } }]) {
      fs.writeFileSync(f.global, JSON.stringify(config));
      const pattern = config.defaults ? /defaults\.codex\.permissions/u : /Invalid permissions/u;
      assert.throws(f.load, pattern);
      assert.throws(() => resolveEffectivePermissions(config, 'codex'), pattern);
    }
  }
});

test('CLI rejects malformed defaults before launching Codex', (t) => {
  const f = fixture(t);
  const marker = 'codex-started';
  const started = () => fs.existsSync(path.join(f.workspaceRoot, marker));
  const ask = () =>
    runCospan(['ask', '--to', 'codex', '--prompt', 'hello'], {
      cwd: f.workspaceRoot,
      env: { ...process.env, FAKE_CODEX_TOUCH_FILE: marker },
    });
  for (const value of [null, [], 'restricted', false, 1]) {
    for (const [key, defaults] of [
      ['defaults', value],
      ['defaults.codex', { codex: value }],
    ]) {
      const config = { defaults };
      fs.writeFileSync(f.workspace, JSON.stringify(config));
      const result = ask();
      assert.equal(result.code, 1, result.stderr);
      assert.ok(result.stderr.includes(`${key} in `), result.stderr);
      assert.ok(result.stderr.includes(path.join('.cospan', 'config.json')), result.stderr);
      assert.match(result.stderr, /must be an object/u);
      assert.equal(started(), false);
      assert.throws(() => resolveEffectivePermissions(config, 'codex'), /must be an object/u);
    }
  }
  fs.writeFileSync(
    f.workspace,
    JSON.stringify({ defaults: { codex: { permissions: 'restricted' } } })
  );
  const valid = ask();
  assert.equal(valid.code, 0, valid.stderr);
  assert.equal(started(), true);
});

test('profile changes migrate legacy thorough effort and ignore temporary settings', (t) => {
  const f = fixture(t);
  installAgyCodex({ binDir: process.env.AGY_CODEX_BIN_DIR, noBinLink: true, profile: 'thorough' });
  const legacy = readInstallState();
  delete legacy.profileEffort;
  writeInstallState(legacy);
  const global = {
    permissions: 'restricted',
    defaults: { codex: { model: 'private-model', effort: 'high', disableNotify: true } },
  };
  fs.writeFileSync(f.global, JSON.stringify(global));
  fs.writeFileSync(
    f.explicit,
    JSON.stringify({ permissions: 'unrestricted', defaults: { codex: { disableNotify: false } } })
  );
  process.env.COSPAN_CONFIG = f.explicit;
  assert.equal(f.load().config.permissions, 'unrestricted');
  assert.equal(f.load({ includeExplicitEnv: false }).config.permissions, 'restricted');
  const options = { includeExplicitEnv: false, explicitConfigPath: f.explicit };
  assert.equal(f.load(options).config.permissions, 'unrestricted');

  const switched = switchAgyCodexProfile({ profile: 'eco' });
  global.defaults.codex.effort = 'medium';
  assert.deepEqual(JSON.parse(fs.readFileSync(f.global, 'utf8')), global);
  const state = readInstallState();
  assert.equal(state.profile, 'eco');
  assert.equal(state.permissions, 'restricted');
  assert.equal(state.disableNotify, true);
  assert.match(
    fs.readFileSync(switched.rulePath, 'utf8'),
    /profile: eco \| permissions: restricted/u
  );
  assert.equal(f.load().config.permissions, 'unrestricted');
  // A new thorough install can distinguish a subsequent high override from its own default.
  switchAgyCodexProfile({ profile: 'thorough' });
  global.defaults.codex.effort = 'high';
  fs.writeFileSync(f.global, JSON.stringify(global));
  switchAgyCodexProfile({ profile: 'astra' });
  switchAgyCodexProfile({ profile: 'thorough' });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.global, 'utf8')), global);
});

test('thorough clamps only Astra routes and install suggestions to the mapped model', (t) => {
  const f = fixture(t);
  const slug = 'corp/astra';
  fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
  const cache = (levels) => {
    const models = [
      { slug, supported_reasoning_levels: levels },
      { slug: 'gpt-6.3-sol', supported_reasoning_levels: ['low', 'medium'] },
    ];
    fs.writeFileSync(
      path.join(process.env.CODEX_HOME, 'models_cache.json'),
      JSON.stringify({ models })
    );
  };
  cache(['high']);
  const result = installAgyCodex({
    noBinLink: true,
    profile: 'thorough',
    modelMap: `astra=${slug}`,
  });
  const rule = fs.readFileSync(result.results[0].rule, 'utf8');
  assert.match(rule, /Routine autonomous development.*--model astra --effort high/u);
  assert.doesNotMatch(rule, /--model astra --effort (low|medium|xhigh|max|ultra)/u);
  assert.match(rule, /Quick factual check.*--model sol --effort low/u);
  assert.match(rule, /Known fix.*--model sol --effort medium/u);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.global, 'utf8')).defaults.codex, {
    permissions: 'restricted',
    disableNotify: true,
    effort: 'medium',
  });
  assert.match(
    result.diagnostics.modelsCache.warnings.join(' '),
    /xhigh → high.*max → high.*agy-codex profile thorough/u
  );
  cache(['high', 'xhigh']);
  const args = ['install', '--host', 'agy', '--targets', 'codex', '--with-agy-rule'];
  const direct = runCospan([...args, '--profile', 'thorough', '--json'], {
    cwd: f.workspaceRoot,
    env: process.env,
  });
  assert.equal(direct.code, 0, direct.stderr);
  const [bundle] = JSON.parse(direct.stdout).results;
  const manifest = JSON.parse(fs.readFileSync(path.join(bundle.pluginDir, 'plugin.json'), 'utf8'));
  const updated = fs.readFileSync(bundle.rule, 'utf8');
  assert.match(updated, /Critical blocker.*--model astra --effort xhigh/u);
  assert.match(manifest.suggestedPrompts[1], /--model astra --effort high/u);
});

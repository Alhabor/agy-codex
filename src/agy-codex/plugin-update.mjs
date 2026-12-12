import fs from 'node:fs';
import path from 'node:path';
import { checkForUpdate } from '../cli/update-check.mjs';
import { cliCommandPrefix, PACKAGE_ROOT } from '../runtime/targets/package-bin.mjs';

function usesCheckoutShim(bin) {
  // The first executable on PATH controls what a bare command would run.
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.resolve(dir, 'agy-codex');
    try {
      if (!fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.realpathSync.native(candidate) === fs.realpathSync.native(bin);
    } catch {}
  }
  return false;
}

export async function inspectPluginUpdate({ config, offline, plugin }) {
  const update = await checkForUpdate({
    config,
    offline: offline || Boolean(process.env.CI || process.env.NODE_TEST_CONTEXT),
  });
  const managed = plugin.installed && plugin.managed;
  const installedVersion = plugin.version ?? null;
  const reinstallNeeded = Boolean(
    managed && installedVersion && installedVersion !== update.current_version
  );
  update.installed_version = installedVersion;
  update.reinstall_needed = reinstallNeeded;
  if (!managed || (!update.update_available && !reinstallNeeded)) return update;

  const bin = path.join(PACKAGE_ROOT, 'bin', 'agy-codex.mjs');
  const prefix = cliCommandPrefix(bin);
  if (reinstallNeeded) update.reinstall_command = `${prefix} install`;
  if (!update.update_available) return update;

  const checkout = fs.existsSync(path.join(PACKAGE_ROOT, '.git'));
  update.upgrade_method = checkout ? 'git' : 'package-manager';
  if (!checkout) {
    update.upgrade_command = 'npm update -g @alhabor/agy-codex';
    update.reinstall_command = `${prefix} install`;
  } else {
    const hasShim = !plugin.noBinLink && process.platform !== 'win32' && usesCheckoutShim(bin);
    const upgradePrefix = hasShim ? 'agy-codex' : prefix;
    update.upgrade_command = `${upgradePrefix} upgrade`;
  }
  return update;
}

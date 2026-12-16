import { parseArgs } from 'node:util';
import { main as cospanMain } from '../cli.mjs';
import { formatUpdateStatusLine } from '../cli/update-check.mjs';
import { repoRoot } from '../runtime/jobs/store.mjs';
import { configCodexPinned, loadEffectiveConfig } from '../runtime/targets/config.mjs';
import { PACKAGE_VERSION } from '../runtime/targets/package-bin.mjs';
import { acknowledgeCodexQuotaAlert } from './autopilot.mjs';
import {
  installAgyCodex,
  readAgyCodexProfile,
  runAgyCodexDoctor,
  switchAgyCodexProfile,
  uninstallAgyCodex,
  upgradeAgyCodex,
} from './lifecycle.mjs';
import { formatQuota, readCodexQuota } from './quota.mjs';
import { PROFILE_DETAILS, RULE_PROFILES } from './rule-profiles.mjs';
import { collectCodexStats, formatStatsReport } from './stats.mjs';

const PASSTHROUGH = new Set([
  'send',
  'ask',
  'continue',
  'fork',
  'wait',
  'observe',
  'result',
  'cancel',
  'restart',
  'status',
  'config',
  'flow',
]);

const HELP = [
  'agy-codex — Codex worker and reviewer for Antigravity',
  '',
  'Usage',
  `  agy-codex install [--profile ${RULE_PROFILES.join('|')}] [--with-flow|--no-flow]`,
  '    [--unrestricted|--restricted] [--keep-notify|--silent-notify] [--force]',
  '    [--model-map sol=<slug>,astra=<slug>,terra=<slug>,luna=<slug>]',
  '    [--bin-link|--no-bin-link] [--json]',
  `  agy-codex profile [${RULE_PROFILES.join('|')}] [--show] [--json]`,
  '  agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]',
  '  agy-codex quota [--offline] [--json] [--codex-sessions-dir <path>]',
  '    [--refresh] [--codex-only] [--agy-group gemini|3p]',
  '    [--ack <item-id> [--choice <value>]]',
  '  agy-codex stats [--days <n>|--all] [--workspace <path>] [--json]',
  '    [--include-codex-sessions [--codex-sessions-dir <path>]]',
  '  agy-codex upgrade [--json]',
  '  agy-codex uninstall [--purge-config] [--json]',
  '  agy-codex help | -h | --help | -v | --version',
  '',
  'Unpinned GPT models and effort choices follow Codex’s local models_cache.json.',
  'Use --model-map sol=auto,astra=auto to resume automatic selection for those shortcuts.',
  'Doctor checks local files and plugin updates.',
  '--check requires a ready plugin and compatible Codex CLI flags.',
  '--ping uses the mapped Astra quick-question effort on astra, otherwise Sol at low effort.',
  '--offline skips network update checks and pings.',
  'Quota and doctor --quota read local Codex and AGY limits without model calls.',
  '--offline reads only cached quota. Reset credits require a live query.',
  '--refresh bypasses the 10-minute AGY cache. --codex-only skips AGY.',
  'Default AGY group is gemini; --agy-group 3p is read-only for AGY’s internal Claude/3P pool.',
  'Stats cover all jobs by default.',
  '--include-codex-sessions also checks for direct codex exec runs in $CODEX_HOME/sessions',
  '(default ~/.codex/sessions). Use --codex-sessions-dir to select another directory.',
  '',
  'Cospan commands',
  '  send, ask, continue, fork, wait, observe, result, cancel, restart, status, config, flow',
  '  Use agy-codex <command> --help for Cospan usage.',
].join('\n');

function print(text) {
  process.stdout.write(text + '\n');
}

function formatDiagnostics({ modelsCache, codexConfig, conflicts }) {
  const mappings = Object.entries(modelsCache.mappings).map(([shortcut, { slug, available }]) => {
    const status = available === null ? 'unknown' : available ? 'present' : 'missing';
    return `  ${shortcut} → ${slug} (${status})`;
  });
  const toml = [
    'model',
    'model_reasoning_effort',
    'default_subagent_model',
    'default_subagent_reasoning_effort',
  ].map((key) => `  ${key} = ${codexConfig[key] ?? '(unset)'}`);
  const roles = modelsCache.roles
    ? [
        `  roles: flagship=${modelsCache.roles.flagship.slug}, ` +
          `workhorse=${modelsCache.roles.workhorse.slug}, ` +
          `light=${modelsCache.roles.light.slug}`,
      ]
    : [];
  return [
    `Model cache ${modelsCache.exists ? modelsCache.path : '(absent)'}`,
    ...mappings,
    ...roles,
    `Codex settings ${codexConfig.exists ? codexConfig.path : '(absent)'}`,
    ...toml,
    ...(codexConfig.model_provider ? [`  model_provider = ${codexConfig.model_provider}`] : []),
    ...(codexConfig.openaiApiKeySet ? ['  OPENAI_API_KEY set'] : []),
    `  Notify configured ${codexConfig.notifyConfigured ? 'yes' : 'no'}`,
    ...(codexConfig.notes ?? []).map((message) => `Note — ${message}`),
    ...modelsCache.warnings.map((message) => `Warning — ${message}`),
    ...codexConfig.warnings.map((message) => `Warning — ${message}`),
    ...conflicts.map(({ path, message }) => `Warning — ${message} (${path})`),
  ];
}

function formatInstall(result) {
  const { state, shims, diagnostics } = result;
  const [plugin] = result.results;
  const links = shims.skipped
    ? [`CLI shims skipped (${shims.reason}).`, ...(shims.hint ? [shims.hint] : [])]
    : [
        ...shims.links.map((link) => `CLI shim ${link}`),
        ...shims.warnings.map((message) => `Warning — ${message}`),
      ];
  return [
    `Installed AGY → Codex at ${plugin.pluginDir}`,
    `Profile ${state.profile} · ${state.permissions} · flow ${state.withFlow ? 'on' : 'off'}`,
    `Skills ${plugin.skills.join(', ')}`,
    ...(!plugin.skills.includes('cospan-codex')
      ? ['Codex CLI was not detected. Install it, then rerun agy-codex install.']
      : []),
    ...links,
    ...(shims.removed ?? []).map((file) => `Removed shim ${file}`),
    '',
    ...formatDiagnostics(diagnostics),
    '',
    'Reload or restart Antigravity to load the updated plugin and rule.',
  ].join('\n');
}

function formatActiveProfile(plugin) {
  if (plugin.profile) return `Rule profile ${plugin.profile} · ${plugin.permissions}`;
  return `Rule profile ${plugin.managed ? 'unset' : 'unmanaged'}`;
}

function formatProfile(result, switched) {
  const summary = switched
    ? `Set profile to ${result.profile} (${result.permissions}). Reload Antigravity.`
    : formatActiveProfile(result);
  return [
    summary,
    ...RULE_PROFILES.map((name) => `  ${name} — ${PROFILE_DETAILS[name].summary}`),
    ...(result.modelsCache?.warnings ?? []).map((message) => `Warning — ${message}`),
  ].join('\n');
}

function formatContract(check) {
  if (!check) return [];
  if (check.ok) return [`Codex CLI contract passed (${check.verified_flags} flags).`];
  return [`Codex CLI contract failed — ${check.error || check.missing_flags.join(', ')}`];
}

function formatPing(ping) {
  if (!ping) return [];
  if (ping.skipped) return [`Codex ping skipped (${ping.reason}).`];
  return [
    ping.ok
      ? `Codex ping passed in ${ping.latency_ms} ms (${ping.model}/${ping.effort}).`
      : `Codex ping failed — ${ping.error}`,
  ];
}

function formatPluginReadiness(plugin) {
  if (plugin.ready) return 'Plugin ready yes';
  const reasons = [];
  if (!plugin.installed) reasons.push('missing plugin');
  if (plugin.exists && !plugin.managed) reasons.push('unmanaged');
  if (!plugin.ruleInstalled) reasons.push('missing rule');
  if (!plugin.codexSkillInstalled) reasons.push('missing cospan-codex skill');
  return `Plugin ready no (${reasons.join(', ')})`;
}

function formatDispatchSettings(config) {
  return (
    `permissions ${config.permissions} · send ${config.model}/${config.effort} · ` +
    `ask ${config.askModel}/${config.askEffort} · ` +
    `suppress notifications ${config.disableNotify ? 'yes' : 'no'}`
  );
}

function formatPluginUpdate(update) {
  const status = formatUpdateStatusLine(update);
  const freshCache = update.cached && update.ok && !update.skipped;
  const lines = [`Package update — ${status}${freshCache ? ' (cached)' : ''}`];
  if (update.reinstall_needed) {
    lines.push(
      `Warning — Installed Antigravity plugin ${update.installed_version} differs from the ` +
        `running version ${update.current_version}. Reinstall needed.`
    );
  }
  if (update.upgrade_method === 'package-manager') {
    lines.push(
      '  Update with your package manager. For a global npm installation, run ' +
        `\`${update.upgrade_command}\`.`,
      `  Then run \`${update.reinstall_command}\` to reinstall with your saved settings.`
    );
  } else if (update.upgrade_command) {
    lines.push(
      `  Run \`${update.upgrade_command}\` to update and reinstall with your saved settings.`
    );
  } else if (update.reinstall_command) {
    lines.push(`  Run \`${update.reinstall_command}\` to reinstall with your saved settings.`);
  }
  return lines;
}

function formatDoctor(report) {
  const { nodeVersion, codex, plugin, config, contractCheck, ping, update } = report;
  const { globalConfig, effectiveConfig, workspaceConfigOverridden } = report;
  return [
    `Node ${nodeVersion}`,
    `Codex ${codex.version ?? 'unavailable'}${codex.binary ? ` (${codex.binary})` : ''}`,
    `Antigravity plugin ${plugin.exists ? plugin.pluginDir : '(absent)'}`,
    formatPluginReadiness(plugin),
    ...(plugin.exists || plugin.profile ? [formatActiveProfile(plugin)] : []),
    ...formatPluginUpdate(update),
    `Cospan config ${config.path}`,
    `  Global ${formatDispatchSettings(globalConfig)}`,
    `  Effective ${formatDispatchSettings(effectiveConfig)}`,
    ...(workspaceConfigOverridden ? ['Warning — Workspace config overrides Codex settings.'] : []),
    ...formatContract(contractCheck),
    ...formatPing(ping),
    ...(report.quota ? ['', formatQuota(report.quota, { compact: true })] : []),
    '',
    ...formatDiagnostics(report),
  ].join('\n');
}

function formatUninstall(result) {
  return [
    ...(result.pluginRemoved
      ? [`Removed Antigravity plugin ${result.pluginDir}`]
      : [`Kept Antigravity plugin path ${result.pluginDir} — ${result.pluginSkipReason}`]),
    ...result.shimsRemoved.map((file) => `Removed shim ${file}`),
    ...(result.purged.length ? ['Purged global config and pinned targets.'] : []),
    ...(result.purgeSkippedReason ? [result.purgeSkippedReason] : []),
    `Preserved trajectories at ${result.trajectoriesPath}`,
  ].join('\n');
}

function requireExclusive(values, first, second) {
  if (values[first] !== undefined && values[second] !== undefined) {
    throw new Error(`Cannot combine --${first} and --${second}.`);
  }
}

function cmdInstall(opts) {
  requireExclusive(opts, 'restricted', 'unrestricted');
  requireExclusive(opts, 'with-flow', 'no-flow');
  requireExclusive(opts, 'keep-notify', 'silent-notify');
  requireExclusive(opts, 'bin-link', 'no-bin-link');
  return installAgyCodex({
    profile: opts.profile,
    withFlow: opts['no-flow'] ? false : opts['with-flow'],
    unrestricted: opts.restricted ? false : opts.unrestricted,
    keepNotify: opts['silent-notify'] ? false : opts['keep-notify'],
    force: opts.force,
    modelMap: opts['model-map'],
    noBinLink: opts['bin-link'] ? false : opts['no-bin-link'],
  });
}

function cmdProfile(opts, [profile]) {
  if (opts.show && profile) throw new Error('Use --show or supply a profile name.');
  return profile === undefined ? readAgyCodexProfile() : switchAgyCodexProfile({ profile });
}

function statsFilters(opts) {
  const days = opts.days === undefined ? null : Number(opts.days);
  return { days, workspace: opts.workspace };
}

function cmdStats(opts) {
  requireExclusive(opts, 'days', 'all');
  return collectCodexStats({
    ...statsFilters(opts),
    includeCodexSessions: opts['include-codex-sessions'],
    codexSessionsDir: opts['codex-sessions-dir'],
  });
}

function effectiveCodexRouting() {
  try {
    const { config } = loadEffectiveConfig({ workspaceRoot: repoRoot() });
    return { mappings: config.mappings.codex, pinnedTiers: configCodexPinned(config) };
  } catch {
    return { mappings: null, pinnedTiers: null };
  }
}

async function cmdQuota(opts) {
  const agyGroup = opts['agy-group'] ?? 'gemini';
  if (!['gemini', '3p'].includes(agyGroup)) {
    throw new Error('--agy-group must be gemini or 3p.');
  }
  requireExclusive(opts, 'offline', 'refresh');
  requireExclusive(opts, 'codex-only', 'refresh');
  for (const flag of ['refresh', 'offline', 'codex-only', 'agy-group']) {
    requireExclusive(opts, 'ack', flag);
  }
  if (opts.choice !== undefined && opts.ack === undefined) {
    throw new Error('--choice requires --ack <item-id>.');
  }
  if (opts.ack !== undefined) {
    const result = acknowledgeCodexQuotaAlert({ id: opts.ack, choice: opts.choice });
    return { ok: true, acked: opts.ack, choice: opts.choice ?? null, scopeKey: result.scopeKey };
  }
  return readCodexQuota({
    agyGroup,
    includeAgy: !opts['codex-only'],
    refresh: opts.refresh,
    offline: opts.offline,
    sessionsDir: opts['codex-sessions-dir'],
    ...effectiveCodexRouting(),
  });
}

function formatQuotaCommand(result) {
  if (result?.acked) {
    const choice = result.choice ? ` (choice: ${result.choice})` : '';
    return `Acknowledged ${result.acked}${choice}.`;
  }
  return formatQuota(result);
}

const COMMANDS = {
  install: {
    flags: [
      'profile:',
      'model-map:',
      'with-flow',
      'no-flow',
      'unrestricted',
      'restricted',
      'keep-notify',
      'silent-notify',
      'force',
      'bin-link',
      'no-bin-link',
    ],
    run: cmdInstall,
    format: formatInstall,
  },
  profile: {
    flags: ['show'],
    run: cmdProfile,
    format: (report, _, args) => formatProfile(report, args.length > 0),
  },
  doctor: {
    flags: ['check', 'ping', 'quota', 'offline'],
    run: runAgyCodexDoctor,
    format: formatDoctor,
  },
  quota: {
    flags: [
      'offline',
      'refresh',
      'codex-only',
      'agy-group:',
      'codex-sessions-dir:',
      'ack:',
      'choice:',
    ],
    run: cmdQuota,
    format: formatQuotaCommand,
  },
  stats: {
    flags: ['days:', 'workspace:', 'all', 'include-codex-sessions', 'codex-sessions-dir:'],
    run: cmdStats,
    format: (report, opts) => formatStatsReport(report, statsFilters(opts)),
  },
  upgrade: { flags: [], run: () => upgradeAgyCodex(), format: formatInstall },
  uninstall: {
    flags: ['purge-config'],
    run: (opts) => uninstallAgyCodex({ purgeConfig: opts['purge-config'] }),
    format: formatUninstall,
  },
};

function parseCommandOptions(command, args) {
  const options = { json: { type: 'boolean' } };
  for (const flag of COMMANDS[command].flags) {
    const takesValue = flag.endsWith(':');
    options[takesValue ? flag.slice(0, -1) : flag] = { type: takesValue ? 'string' : 'boolean' };
  }
  const parsed = parseArgs({ args, options, allowPositionals: command === 'profile' });
  if (parsed.positionals.length > 1) throw new Error('Supply one profile name.');
  return parsed;
}

function doctorFailed(report, opts) {
  return (
    (opts.check && (!report.contractCheck?.ok || !report.plugin?.ready)) ||
    (opts.ping && !opts.offline && !report.ping?.ok)
  );
}

export async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  if (PASSTHROUGH.has(command)) return cospanMain(argv);
  if (command === '-v' || command === '--version') return print(`agy-codex ${PACKAGE_VERSION}`);
  if (!command || ['help', '-h', '--help'].includes(command)) return print(HELP);

  try {
    if (!Object.hasOwn(COMMANDS, command)) {
      throw new Error(`Unknown command "${command}". Run agy-codex --help.`);
    }
    if (args.includes('--help') || args.includes('-h')) return print(HELP);
    const { values, positionals } = parseCommandOptions(command, args);
    const handler = COMMANDS[command];
    const result = await handler.run(values, positionals);
    print(
      values.json ? JSON.stringify(result, null, 2) : handler.format(result, values, positionals)
    );
    if (command === 'doctor' && doctorFailed(result, values)) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`agy-codex error: ${error.message}\n`);
    process.exitCode = error.exitCode ?? 1;
  }
}

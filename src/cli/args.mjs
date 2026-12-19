import fs from 'node:fs';
import path from 'node:path';
import { RULE_PROFILES } from '../agy-codex/rule-profiles.mjs';
import {
  DEFAULT_SEND_TIMEOUT,
  die,
  MAX_INLINE_BYTES,
  parseValidSendTimeout,
} from '../runtime/jobs/contract.mjs';
import { isInsideGitWorktree } from '../runtime/jobs/envelope.mjs';
import { PACKAGE_VERSION } from '../runtime/targets/package-bin.mjs';
import {
  getTargetEffortValues,
  realpathNative,
  TARGET_EFFORTS,
} from '../runtime/targets/config.mjs';

const VALUE_FLAGS = new Set([
  '--to',
  '--id',
  '--job',
  '--model',
  '--effort',
  '--service-tier',
  '--timeout',
  '--prompt',
  '--prompt-file',
  '--host',
  '--targets',
  '--profile',
  '--config',
  '--image',
  '-i',
  '--add-dir',
]);

const BOOL_FLAGS = new Set([
  '--readonly',
  '--writable',
  '--worktree',
  '--approve-for-me',
  '--foreground',
  '--restricted',
  '--unrestricted',
  '--full-access',
  '--raw',
  '--creative',
  '--goal-only',
  '--allow-network',
  '--last',
  '--stdin',
  '--json',
  '--wait',
  '--markdown',
  '--force',
  '--init',
  '--global',
  '--workspace',
  '--trajectory',
  '--no-codex-cli',
  '--no-flow',
  '--with-agy-rule',
  '--check',
  '--ping',
  '--offline',
  '--help',
  '-h',
  '--version',
  '-v',
]);

const BOOL_FLAG_ALIASES = {
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
  '--no-codex-cli': 'noCodexCli',
  '--no-flow': 'noFlow',
  '--with-agy-rule': 'withAgyRule',
  '--full-access': 'unrestricted',
  '--unrestricted': 'unrestricted',
  '--goal-only': 'creative',
  '--allow-network': 'allowNetwork',
  '--approve-for-me': 'approveForMe',
};

const VALUE_FLAG_ALIASES = {
  '--service-tier': 'serviceTier',
  '--prompt-file': 'promptFile',
  '--job': 'id',
  '--image': 'images',
  '-i': 'images',
  '--add-dir': 'addDirs',
};

function assignBoolFlag(opts, token) {
  const key = BOOL_FLAG_ALIASES[token] || token.slice(2);
  opts[key] = true;
}

function assignValueFlag(opts, flag, val) {
  const key = VALUE_FLAG_ALIASES[flag] || flag.slice(2);
  if (key === 'images' || key === 'addDirs') {
    if (!val.trim()) die(`${flag} requires a non-empty path`);
    (opts[key] ??= []).push(val);
    return;
  }
  opts[key] = val;
}

function validateServiceTier(command, tier) {
  if (tier === undefined) return;
  if (!['send', 'ask', 'continue', 'fork', 'restart'].includes(command)) {
    die('--service-tier requires send, ask, continue, fork or restart.');
  }
  if (!['fast', 'standard', 'inherit'].includes(tier)) {
    die('--service-tier must be fast, standard or inherit.');
  }
}

function validateSessionFlags(subcmd, opts) {
  if (opts.approveForMe && subcmd !== 'send') {
    die('`--approve-for-me` is supported only on an initial `cospan send --to codex`.');
  }
  if (opts.worktree && !['send', 'continue', 'fork'].includes(subcmd)) {
    die('`--worktree` requires a writable Codex send, continue or fork. It cannot be used on ask.');
  }
  if (opts.writable && !['continue', 'fork'].includes(subcmd)) {
    die('`--writable` is only for a Codex continue or fork after a read-only review.');
  }
  if (opts.addDirs && ['continue', 'fork'].includes(subcmd)) {
    const command = subcmd === 'fork' ? 'fork' : 'resume';
    die(
      `\`--add-dir\` is unavailable on ${subcmd}. \`codex exec ${command}\` cannot add writable ` +
        'directories mid-session. Start a new `cospan send --to codex --add-dir <dir>`.'
    );
  }
}

function validateTurnFlags(subcmd, opts) {
  validateSessionFlags(subcmd, opts);
  validateServiceTier(subcmd, opts.serviceTier);
  if (opts.creative && opts.raw) die('cannot combine `--creative` and `--raw`');
  if (opts.creative && !['send', 'fork'].includes(subcmd)) {
    die('`--creative` is only supported on `cospan send` or `cospan fork`');
  }
  if (subcmd === 'ask' && (opts.addDirs || opts.allowNetwork)) {
    const grant = opts.addDirs ? '--add-dir <dir>' : '--allow-network';
    die(
      `\`cospan ask\` is read-only. Use \`cospan send ${grant} --to codex --restricted\` instead.`
    );
  }
  if (subcmd === 'ask' && opts.unrestricted) {
    die('`cospan ask` is read-only and cannot use `--unrestricted`. Use `cospan send` for writes.');
  }
  if (
    (opts.images || opts.addDirs || opts.allowNetwork) &&
    !['send', 'continue', 'fork', 'ask'].includes(subcmd)
  ) {
    die('Use `--image` on send, ask, continue or fork. Writable grants require a writable turn.');
  }
}

function tryConsumeInlineValueFlag(opts, token) {
  if (!token.startsWith('--') || !token.includes('=')) return false;
  const eq = token.indexOf('=');
  const flag = token.slice(0, eq);
  if (!VALUE_FLAGS.has(flag)) return false;
  assignValueFlag(opts, flag, token.slice(eq + 1));
  return true;
}

export function parseCliArgs(argv) {
  const opts = { _: [] };
  const hasSubcmd = argv.length > 0 && !argv[0].startsWith('-');
  const subcmd = hasSubcmd ? argv[0] : null;
  let i = hasSubcmd ? 1 : 0;

  while (i < argv.length) {
    const token = argv[i];
    if (token === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (BOOL_FLAGS.has(token)) {
      assignBoolFlag(opts, token);
      i += 1;
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      if (i + 1 >= argv.length) die(`${token} requires a value`);
      assignValueFlag(opts, token, argv[i + 1]);
      i += 2;
      continue;
    }
    if (tryConsumeInlineValueFlag(opts, token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      die(`unknown flag "${token}" (pass task text via --prompt, --prompt-file, or --stdin)`);
    }
    opts._.push(token);
    i += 1;
  }
  validateTurnFlags(subcmd, opts);
  return { subcmd, opts };
}

export function validatePermissionsFlags(opts) {
  if (opts.restricted && opts.unrestricted) {
    die('cannot combine `--restricted` and `--unrestricted`');
  }
  if (opts.writable && (opts.readonly || opts.unrestricted)) {
    die('cannot combine `--writable` with `--readonly` or `--unrestricted`');
  }
}

export function resolveTurnAccess(target, opts, prior = {}) {
  const readonly = Boolean(opts.readonly || (prior.readonly && !opts.writable));
  if (target === 'codex' && readonly) {
    if (opts.unrestricted) {
      die('cannot combine explicit or inherited Codex `--readonly` access with `--unrestricted`');
    }
    return { readonly, permissions: 'restricted' };
  }
  return { readonly, permissions: pickExplicitPermission(opts, prior.permissions) };
}

function resolveInputPath(cwd, raw, flag) {
  if (typeof raw !== 'string' || !raw.trim()) die(`${flag} requires a non-empty path`);
  const resolved = path.resolve(cwd, raw);
  const directory = flag === '--add-dir';
  const kind = directory ? 'directory' : 'file';
  const invalid = `${flag} requires an existing ${kind}: "${resolved}"`;
  try {
    // Validate the same path the worker will receive and a restart will replay.
    const canonical = realpathNative(resolved);
    const stat = fs.statSync(canonical);
    if (directory ? stat.isDirectory() : stat.isFile()) return canonical;
  } catch (err) {
    die(`${invalid} (${err.code || err.message})`);
  }
  die(invalid);
}

function validateNativeGrants(driver, opts, workspace) {
  const { worktree, approveForMe, readonly, unrestricted } = opts;
  const requireSupport = (flag, capability) => {
    if (capability !== true) {
      die(`Target "${driver.id}" does not support ${flag}. Use --to codex or omit ${flag}.`);
    }
  };
  if (opts.images?.length) requireSupport('--image', driver.supportsImages);
  if (opts.addDirs?.length) requireSupport('--add-dir', driver.supportsAddDir);
  if (opts.allowNetwork) requireSupport('--allow-network', driver.supportsAllowNetwork);
  if (approveForMe) requireSupport('--approve-for-me', driver.supportsApproveForMe);
  if (worktree) requireSupport('--worktree', driver.supportsWorktree);
  if (opts.writable && driver.id !== 'codex') die('`--writable` requires a Codex session.');
  if (approveForMe && (readonly || unrestricted)) {
    die('cannot combine `--approve-for-me` with `--readonly` or `--unrestricted`');
  }
  if (!worktree) return;
  if (readonly) {
    die(
      'cannot combine `--worktree` with `--readonly`. ' +
        'For approved edits after a read-only review, use `--writable --restricted`.'
    );
  }
  if (!isInsideGitWorktree(workspace)) {
    die(`--worktree requires a Git repository. "${workspace}" is not inside a Git working tree.`);
  }
}

export function resolveNativeOptions(driver, opts, cwd = process.cwd(), workspace = cwd) {
  const { images = [], addDirs = [], allowNetwork = false, readonly } = opts;
  validateNativeGrants(driver, opts, workspace);
  if (readonly && addDirs.length) {
    die('cannot combine `--add-dir` with `--readonly`: extra directories are writable');
  }
  if (readonly && allowNetwork) {
    die('cannot combine `--allow-network` with `--readonly`: read-only audits must stay offline');
  }
  return {
    images: images.map((raw) => resolveInputPath(cwd, raw, '--image')),
    addDirs: addDirs.map((raw) => resolveInputPath(cwd, raw, '--add-dir')),
    allowNetwork: allowNetwork === true,
    worktree: opts.worktree === true,
    approveForMe: opts.approveForMe === true,
  };
}

function loadRawPromptText(opts) {
  if (opts.prompt !== undefined) return String(opts.prompt);
  if (opts.promptFile !== undefined) {
    try {
      const buffer = fs.readFileSync(opts.promptFile);
      if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le', 2);
      if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
        return buffer.toString('utf8', 3);
      }
      return buffer.toString('utf8');
    } catch (err) {
      die(`cannot read --prompt-file "${opts.promptFile}": ${err.message}`);
    }
  }
  return fs.readFileSync(0, 'utf8');
}

export function readTaskPrompt(opts) {
  const sources = [
    opts.prompt !== undefined,
    opts.promptFile !== undefined,
    Boolean(opts.stdin),
  ].filter(Boolean).length;
  if (sources === 0) {
    die(
      'task prompt required: pass exactly one of ' +
        '`--prompt <text>`, `--prompt-file <path>`, or `--stdin`'
    );
  }
  if (sources > 1) {
    die('ambiguous prompt source: pass only ONE of `--prompt`, `--prompt-file`, or `--stdin`');
  }
  const text = loadRawPromptText(opts);
  if (!text.trim()) die('task prompt cannot be empty');
  if (Buffer.byteLength(text, 'utf8') > MAX_INLINE_BYTES) {
    die(
      `task prompt exceeds ${MAX_INLINE_BYTES} bytes ceiling; ` +
        'reference files in the workspace instead of inlining them.'
    );
  }
  return text;
}

export function validateSendTimeout(
  rawTimeout,
  fallback = DEFAULT_SEND_TIMEOUT,
  persistent = false
) {
  try {
    return parseValidSendTimeout(rawTimeout, fallback, persistent);
  } catch (err) {
    const cliMsg = err.message
      .replace(/^invalid timeout /u, 'invalid --timeout ')
      .replace(/^timeout /u, '--timeout ');
    die(cliMsg);
  }
}

export function pickExplicitPermission(opts, fallback = null) {
  if (opts.restricted || opts.writable || opts.approveForMe) return 'restricted';
  if (opts.unrestricted) return 'unrestricted';
  // A scoped grant must not turn into a sandbox bypass on a legacy unrestricted install.
  if (opts.allowNetwork || opts.addDirs?.length || opts.creative || opts.worktree) {
    return 'restricted';
  }
  return fallback;
}

// The standalone MCP bundle asks the installed CLI for the same live values as dispatch.
export function printCodexEfforts() {
  process.stdout.write(JSON.stringify(getTargetEffortValues('codex')) + '\n');
}

function formatHelpEffortLines() {
  return [
    'Supported --effort values per target:',
    ...Object.entries(TARGET_EFFORTS).map(([id, { qualifier }]) => {
      const values = getTargetEffortValues(id);
      const note = qualifier ? ` (${qualifier.replaceAll('`', '')})` : '';
      return `  ${id}: ${values.join('|')}${note}`;
    }),
  ];
}

export function printHelp() {
  const lines = [
    `cospan v${PACKAGE_VERSION} — Persona-free point-to-point cross-harness ` +
      'headless session primitive',
    '',
    'Usage:',
    '  cospan send --to <agy|codex|claude|dsh|grok> [--readonly] [--restricted|--unrestricted]',
    '    [--wait] [--raw|--creative] [--model <id>] [--effort <lvl>] [--timeout <dur>]',
    '    [--image <file>] [--add-dir <dir>] [--allow-network] [--worktree] [--approve-for-me]',
    '    [--config <path>] (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan ask  --to <agy|codex|claude|dsh|grok> [--readonly] [--restricted] [--image <file>]',
    '    [--model <id>] [--effort <lvl>] [--timeout <dur>] [--config <path>]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan continue (--id <job-id> | --last [--to <target>]) [--wait] [--readonly|--writable]',
    '    [--image <file>] [--allow-network] [--worktree]',
    '    [--restricted|--unrestricted] [--timeout <dur>] [--model <id>] [--effort <lvl>]',
    '    [--config <path>] (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan fork (--id <job-id> | --last [--to <target>]) [--wait] [--readonly|--writable]',
    '    [--restricted|--unrestricted] [--worktree] [--allow-network] [--image <file>...]',
    '    [--creative|--goal-only|--raw] [--model <id>] [--effort <lvl>] [--timeout <dur>]',
    '    [--config <path>] (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan wait [<job-id>...] [--timeout <dur>]',
    '  cospan observe [<job-id>]',
    '  cospan result [<job-id>]',
    '  cospan cancel <job-id>',
    '  cospan restart <job-id> [--wait|--json] [--timeout <dur>] [--readonly]',
    '    [--restricted|--unrestricted]',
    '    (continue, fork and restart inherit access unless overridden)',
    '  cospan status | cospan status <job-id> [--json]',
    '  cospan flow <name|path> [--wait] [--foreground] [--restricted|--unrestricted]',
    '    [--timeout <dur>] [--config <path>] [--json] (--prompt <t> | --prompt-file <p> | --stdin)',
    '    (`--restricted` propagates restricted target permissions across child harness turns)',
    '  cospan flow list [--json] | trace [<id>] [--markdown|--json]',
    '  cospan flow spawn <worker> [--timeout <dur>] [--json]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan config [--init [--global | --workspace | --trajectory] [--force]]',
    '    [--config <path>] [--json]',
    '  cospan doctor [--check] [--ping] [--offline] [--json]',
    '  cospan install [--host all|agy|codex] [--force] [--no-codex-cli] [--json]',
    '    [--targets <csv>] [--no-flow] [--restricted]',
    `    [--with-agy-rule [--profile ${RULE_PROFILES.join('|')}]]`,
    '',
    ...formatHelpEffortLines(),
    '',
    'Codex: repeat --image (-i) for original references, --add-dir for extra writable roots.',
    '  ask is always restricted and read-only. Use send for --add-dir or --allow-network.',
    '  fork branches a finished Codex session into a new thread. Parallel forks are independent.',
    '  --writable opens restricted writes after a read-only Codex review on continue or fork.',
    '  --worktree isolates writable edits in a Codex-managed Git worktree.',
    '  --approve-for-me enables Guardian review on initial writable, restricted Codex send only.',
    '  Repeat images and network flags as needed. restart replays saved grants.',
    '  On continue, --worktree creates a fresh checkout. Inspect partial edits first.',
    '  --creative (--goal-only) delegates design and verification to the worker.',
    '  Codex send, ask, continue, fork, restart: --service-tier fast|standard|inherit (per turn).',
    '  Background timeout: 60m (max 120m). Explicit --effort persistent: 4h (max 12h).',
    '',
    'Exit codes for `wait` / `--wait` / `status <id>`:',
    '  0 = done | 2 = running | 3 = error/crashed | 4 = canceled | 5 = attention (resumable)',
    '',
  ];
  process.stdout.write(lines.join('\n'));
}

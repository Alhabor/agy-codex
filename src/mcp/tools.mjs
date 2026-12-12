import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatTextOutcome, runCliAsync, validateToolCwd } from './exec.mjs';
import {
  appendPermissionFlags,
  FLOW_MCP_TOOL,
  PERMISSION_PROPERTIES,
  runFlowMcpTool,
} from './flow-tool.mjs';

// Standalone copy (installer.mjs copies src/mcp/ verbatim into Codex plugins); revisit if bundled.
const TARGET_ENUM = ['agy', 'codex', 'claude', 'dsh', 'grok'];
const CODEX_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];
// Static fallback across all drivers. The installed CLI supplies cache additions on tools/list.
const EFFORT_ENUM = ['off', ...CODEX_EFFORTS];
const CWD_PROP = {
  type: 'string',
  description: 'Absolute path to the workspace/repository directory.',
};
const MODEL_PARAM_DESC =
  'Optional model shortcut (pass verbatim, e.g. sol/terra/astra/luna, ' +
  'neon/carbon/hydrogen/opus/sonnet, haiku/fable, flash/pro/v4.1-flash/v4-pro, build/fast), ' +
  'explicit full model ID, or <provider>/<model>. Omit when unspecified to use cospan ' +
  'effective defaults; never guess version numbers or append effort suffixes.';
function effortDescription(codex) {
  return (
    'Optional reasoning effort override. Pass separately instead of appending ' +
    'effort suffixes (such as -medium) to model. Supported values per target: ' +
    'agy: low|medium|high|xhigh (xhigh on neon, hydrogen); ' +
    `codex: ${codex.join('|')} ` +
    '(persistent requires model support, e.g. astra); ' +
    'claude: low|medium|high|xhigh|max; ' +
    'dsh: off|low|high|max; ' +
    'grok: none|minimal|low|medium|high|xhigh|max. ' +
    'Pass only values supported by the chosen target.'
  );
}

const EFFORT_PARAM_DESC = effortDescription(CODEX_EFFORTS);
const IMAGES = {
  type: 'array',
  minItems: 1,
  items: { type: 'string' },
  description: 'Original image files for this Codex turn, absolute or relative to cwd.',
};
const TURN_PROPERTIES = {
  images: IMAGES,
  allow_network: {
    type: 'boolean',
    description:
      'Explicitly enable network access inside Codex workspace-write for this turn. ' +
      'Incompatible with readonly.',
  },
};
const ADD_DIRS = {
  type: 'array',
  minItems: 1,
  items: { type: 'string' },
  description: 'Additional writable Codex directories relative to cwd. Incompatible with readonly.',
};
const WORKER_TIMEOUT = {
  type: 'string',
  description:
    'Worker time limit (default 60m, max 120m). Only for user-requested long exploration, ' +
    'explicit Codex effort persistent on a supported model defaults to 4h, max 12h.',
};

export const TOOLS = [
  {
    name: 'cospan_send',
    description:
      'Launch an asynchronous background delegation job to an external headless harness ' +
      '(`agy`, `codex`, `claude`, `dsh`, or `grok`). Returns immediately with `job_id`; ' +
      'call `cospan_wait` next to collect its output.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        to: { type: 'string', enum: TARGET_ENUM, description: 'Target harness ID.' },
        prompt: { type: 'string', description: 'Task instructions to send to the target harness.' },
        readonly: {
          type: 'boolean',
          description:
            'Set true for restricted read-only inspection. Incompatible with unrestricted. ' +
            'False (default) allows workspace edits.',
        },
        ...PERMISSION_PROPERTIES,
        ...TURN_PROPERTIES,
        add_dirs: ADD_DIRS,
        creative: {
          type: 'boolean',
          description:
            'Goal-only delegation with autonomous iteration. Pass only original images, ' +
            'the goal and acceptance criteria. Incompatible with raw.',
        },
        raw: {
          type: 'boolean',
          description: 'Set true to skip the cospan protocol envelope and send raw prompt text.',
        },
        model: { type: 'string', description: MODEL_PARAM_DESC },
        effort: {
          type: 'string',
          enum: EFFORT_ENUM,
          description: EFFORT_PARAM_DESC,
        },
        timeout: WORKER_TIMEOUT,
      },
      required: ['cwd', 'to', 'prompt'],
    },
  },
  {
    name: 'cospan_wait',
    description:
      'Block quietly until one (`id`) or multiple (`ids`, pure WaitAll / allSettled barrier) ' +
      'detached `cospan` jobs finish (or `timeout` elapses), then return terminal status and ' +
      'deliverable outputs. Exit code 2 (`status: "running"`) means still running—call ' +
      '`cospan_wait` again.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: {
          type: 'string',
          description:
            'Single job ID returned by `cospan_send`, `cospan_continue`, or `cospan_flow`.',
        },
        ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description:
            'Batch WaitAll: list of job IDs to wait for together (allSettled barrier) when ' +
            'the next step needs all parallel outputs before proceeding.',
        },
        timeout: {
          type: 'string',
          description: 'How long this wait call may block before returning status (default "20m").',
        },
      },
      required: ['cwd'],
    },
  },
  {
    name: 'cospan_observe',
    description:
      'Return an immediate bounded (<= 8 KiB) JSON progress snapshot of a job ' +
      'without consuming or printing the full result body.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: { type: 'string', description: 'Job ID to observe.' },
      },
      required: ['cwd', 'id'],
    },
  },
  {
    name: 'cospan_continue',
    description:
      'Continue a previous job in its native target conversation/thread (`--conversation` in ' +
      'agy, `exec resume` in codex, `--resume` in claude/grok, `--session-id` in dsh). Pass ' +
      'either `id` or `last: true`. Returns a new linked `job_id`; collect it with `cospan_wait`.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: { type: 'string', description: 'Previous job ID whose session should be resumed.' },
        last: {
          type: 'boolean',
          description:
            'If true, resume the latest finished job in `cwd` (optionally filtered by `to`).',
        },
        to: {
          type: 'string',
          enum: TARGET_ENUM,
          description: 'Optional target filter when `last: true`.',
        },
        prompt: { type: 'string', description: 'Delta follow-up prompt for the resumed session.' },
        ...PERMISSION_PROPERTIES,
        ...TURN_PROPERTIES,
        readonly: { type: 'boolean', description: 'Enforce restricted, read-only access.' },
        restricted: {
          type: 'boolean',
          description:
            'Set true to request OS sandboxing on the continued turn. False or omitted leaves ' +
            'the previous job permissions (or cospan config default) unless unrestricted is true.',
        },
        model: { type: 'string', description: MODEL_PARAM_DESC },
        effort: { type: 'string', enum: EFFORT_ENUM, description: EFFORT_PARAM_DESC },
        timeout: WORKER_TIMEOUT,
      },
      required: ['cwd', 'prompt'],
    },
  },
  {
    name: 'cospan_result',
    description: 'Read the stored deliverable output of a completed `cospan` job.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: { type: 'string', description: 'Completed job ID.' },
      },
      required: ['cwd', 'id'],
    },
  },
  {
    name: 'cospan_cancel',
    description: 'Safely cancel a running `cospan` job and its descendant process group.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: { type: 'string', description: 'Running job ID to cancel.' },
      },
      required: ['cwd', 'id'],
    },
  },
  {
    name: 'cospan_status',
    description: 'List recorded `cospan` jobs in the repository or inspect one job record.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        id: { type: 'string', description: 'Optional job ID.' },
      },
      required: ['cwd'],
    },
  },
  {
    name: 'cospan_ask',
    description: 'Run restricted, read-only foreground Q&A. Use cospan_send for writable tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: CWD_PROP,
        to: { type: 'string', enum: TARGET_ENUM, description: 'Target harness ID.' },
        prompt: { type: 'string', description: 'Short question to ask.' },
        images: IMAGES,
        readonly: { type: 'boolean', description: 'Ask is always read-only.' },
        restricted: { type: 'boolean', description: 'Ask always runs restricted.' },
        unrestricted: { type: 'boolean', description: 'Must be false or omitted for ask.' },
        model: { type: 'string', description: MODEL_PARAM_DESC },
        effort: { type: 'string', enum: EFFORT_ENUM, description: EFFORT_PARAM_DESC },
        timeout: { type: 'string', description: 'Optional timeout (default "2m").' },
      },
      required: ['cwd', 'to', 'prompt'],
    },
  },
  FLOW_MCP_TOOL,
];

// Marketplace installs contain only src/mcp. Use the CLI's cache parser and validation
// rules, refreshing discovery on a cache change without launching any target harness.
let previous;
export async function listTools(cospanBin) {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const file = path.resolve(home, 'models_cache.json');
  try {
    const stat = fs.statSync(file, { bigint: true });
    if (!stat.isFile()) return TOOLS;
    const version = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const key = JSON.stringify([cospanBin, file, version]);
    const content = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (previous?.key === key && previous.content === content) return previous.tools;
    const result = await runCliAsync(cospanBin, ['_codex_efforts'], {});
    if (result.exitCode !== 0) return TOOLS;
    const codex = JSON.parse(result.stdout);
    if (!Array.isArray(codex) || !codex.every((e) => typeof e === 'string')) return TOOLS;
    const tools = structuredClone(TOOLS);
    for (const tool of tools) {
      const effort = tool.inputSchema.properties.effort;
      if (!effort) continue;
      effort.enum = [...new Set([...EFFORT_ENUM, ...codex])];
      effort.description = effortDescription(codex);
    }
    previous = { key, content, tools };
    return tools;
  } catch {
    previous = null;
    return TOOLS;
  }
}

const EXIT_STATUS_LABELS = {
  0: 'done',
  2: 'running',
  3: 'error',
  4: 'canceled',
  5: 'attention',
};

function turnError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

function appendPaths(cliArgs, args) {
  for (const [key, flag] of [
    ['images', '--image'],
    ['add_dirs', '--add-dir'],
  ]) {
    const paths = args[key];
    if (paths === undefined) continue;
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.some((p) => typeof p !== 'string' || !p.trim())
    ) {
      return turnError(`\`${key}\` must be a non-empty array of non-empty path strings.`);
    }
    for (const p of paths) cliArgs.push(flag, p);
  }
}

function appendTurnFlags(cliArgs, args) {
  const isAsk = cliArgs[0] === 'ask';
  if (isAsk && (Object.hasOwn(args, 'add_dirs') || Object.hasOwn(args, 'allow_network'))) {
    return turnError('cospan_ask is read-only. Use cospan_send for add_dirs or allow_network.');
  }
  if (cliArgs[0] === 'continue' && Object.hasOwn(args, 'add_dirs')) {
    return turnError(
      'cospan_continue cannot add writable directories. Use cospan_send with add_dirs.'
    );
  }
  if (args.readonly !== undefined && typeof args.readonly !== 'boolean') {
    return turnError('`readonly` must be a boolean.');
  }
  const readonly = isAsk || args.readonly === true;
  if (readonly && (args.unrestricted === true || args.permissions === 'unrestricted')) {
    return turnError(
      'Read-only calls (readonly: true) require restricted access and conflict with unrestricted.'
    );
  }
  if (readonly) cliArgs.push('--readonly');
  if (args.allow_network === true) cliArgs.push('--allow-network');
  if (args.creative === true) cliArgs.push('--creative');
  return appendPermissionFlags(cliArgs, readonly ? { restricted: true } : args);
}

async function runExecTool(cospanBin, cliArgs, args, cwd, env) {
  const error = appendPaths(cliArgs, args) || appendTurnFlags(cliArgs, args);
  if (error) return error;
  if (args.model) cliArgs.push('--model', String(args.model));
  if (args.effort) cliArgs.push('--effort', String(args.effort));
  if (args.timeout) cliArgs.push('--timeout', String(args.timeout));
  const res = await runCliAsync(cospanBin, cliArgs, {
    cwd,
    stdinText: String(args.prompt ?? ''),
    env,
  });
  return formatTextOutcome(res, res.exitCode !== 0);
}

function parseWaitIds(args) {
  const ids = [];
  const push = (v) => {
    const s = v === undefined || v === null ? '' : String(v).trim();
    if (s) ids.push(s);
  };
  push(args.id);
  if (args.ids !== undefined) {
    if (!Array.isArray(args.ids)) {
      return { error: 'cospan_wait: `ids` must be an array of job IDs' };
    }
    for (const item of args.ids) push(item);
    if (!ids.length) return { error: 'cospan_wait: `ids` must contain at least one job ID' };
  }
  return { ids };
}

const TOOL_HANDLERS = {
  async cospan_send(cospanBin, args, cwd, env) {
    const cliArgs = ['send', '--to', String(args.to || ''), '--stdin', '--json'];
    if (args.raw) cliArgs.push('--raw');
    return runExecTool(cospanBin, cliArgs, args, cwd, env);
  },

  async cospan_wait(cospanBin, args, cwd, env) {
    const parsed = parseWaitIds(args);
    if (parsed.error) return { isError: true, content: [{ type: 'text', text: parsed.error }] };
    const cliArgs = ['wait', ...parsed.ids, '--timeout', String(args.timeout || '20m')];
    const res = await runCliAsync(cospanBin, cliArgs, { cwd, env });
    const status = EXIT_STATUS_LABELS[res.exitCode] || 'error';
    const header = `[cospan_wait exit_code=${res.exitCode} status=${status}]`;
    const body = (res.stdout || res.stderr).trim();
    // Exit code 2 ("still running") and 5 ("attention") are structured lifecycle outcomes,
    // not transport crashes.
    return {
      isError: res.exitCode === 1 || res.exitCode === 3,
      content: [{ type: 'text', text: `${header}\n${body}`.trim() }],
    };
  },

  async cospan_observe(cospanBin, args, cwd, env) {
    const cliArgs = args.id ? ['observe', String(args.id)] : ['observe'];
    const res = await runCliAsync(cospanBin, cliArgs, { cwd, env });
    return formatTextOutcome(res, res.exitCode === 1);
  },

  async cospan_continue(cospanBin, args, cwd, env) {
    const cliArgs = ['continue'];
    if (args.last) {
      cliArgs.push('--last');
      if (args.to) cliArgs.push('--to', String(args.to));
    } else {
      cliArgs.push('--id', String(args.id || ''));
    }
    cliArgs.push('--stdin', '--json');
    return runExecTool(cospanBin, cliArgs, args, cwd, env);
  },

  async cospan_result(cospanBin, args, cwd, env) {
    const cliArgs = args.id ? ['result', String(args.id)] : ['result'];
    const res = await runCliAsync(cospanBin, cliArgs, { cwd, env });
    return formatTextOutcome(res, res.exitCode !== 0 && res.exitCode !== 5);
  },

  async cospan_cancel(cospanBin, args, cwd, env) {
    const res = await runCliAsync(cospanBin, ['cancel', String(args.id || '')], { cwd, env });
    return formatTextOutcome(res, res.exitCode !== 0);
  },

  async cospan_status(cospanBin, args, cwd, env) {
    const cliArgs = args.id ? ['status', String(args.id), '--json'] : ['status'];
    const res = await runCliAsync(cospanBin, cliArgs, { cwd, env });
    return formatTextOutcome(res, res.exitCode === 1);
  },

  async cospan_ask(cospanBin, args, cwd, env) {
    const cliArgs = ['ask', '--to', String(args.to || ''), '--stdin'];
    return runExecTool(cospanBin, cliArgs, args, cwd, env);
  },

  async cospan_flow(cospanBin, args, cwd, env) {
    return runFlowMcpTool(runCliAsync, formatTextOutcome, cospanBin, args, cwd, env);
  },
};

export async function callTool(cospanBin, name, args = {}, options = {}) {
  const handler = Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, name)
    ? TOOL_HANDLERS[name]
    : null;
  if (!handler) {
    throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }
  const cwdCheck = validateToolCwd(args?.cwd);
  if (!cwdCheck.ok) {
    return { isError: true, content: [{ type: 'text', text: cwdCheck.error }] };
  }
  return handler(cospanBin, args, cwdCheck.cwd, options.env || null);
}

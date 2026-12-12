export const PERMISSION_PROPERTIES = {
  restricted: {
    type: 'boolean',
    description:
      'Set true to request OS sandboxing for target executions (`--restricted`). ' +
      'False or omitted leaves the cospan config default in effect unless unrestricted is true.',
  },
  unrestricted: {
    type: 'boolean',
    description:
      'Set true to explicitly disable target sandboxing (`--unrestricted`), even for read-only ' +
      'tasks. False or omitted has no effect. Cannot be true together with restricted.',
  },
};

export function appendPermissionFlags(cliArgs, args) {
  if (args.restricted === true && args.unrestricted === true) {
    return {
      isError: true,
      content: [{ type: 'text', text: '`restricted` and `unrestricted` cannot both be true.' }],
    };
  }
  if (args.restricted === true) cliArgs.push('--restricted');
  if (args.unrestricted === true) cliArgs.push('--unrestricted');
}

export const FLOW_MCP_TOOL = {
  name: 'cospan_flow',
  description:
    'Launch a detached `cospan-flow` programmable multi-agent `.mjs` workflow ' +
    '(`<workspace>/.cospan/flows/<name>/flow.mjs`, `~/.cospan/flows/<name>/flow.mjs`, ' +
    'single-file `<name>.mjs`, or explicit `.mjs`/directory path), list flows (`list: true`), ' +
    'or inspect a run trace (`trace: "<flow-id>"`). Returns `job_id` (`flow-xxxx`); ' +
    'collect with `cospan_wait`, peek with `cospan_observe`, or abort with `cospan_cancel`.',
  inputSchema: {
    type: 'object',
    properties: {
      cwd: {
        type: 'string',
        description: 'Absolute path to the workspace/repository directory.',
      },
      flow: {
        type: 'string',
        description: 'Flow preset name (e.g. "dev") or path to a `.mjs` flow file or directory.',
      },
      prompt: {
        type: 'string',
        description: 'Task instructions passed as `prompt` to the flow entry function.',
      },
      list: {
        type: 'boolean',
        description: 'Set true to list discovered workspace and global flows instead of running.',
      },
      trace: {
        type: 'string',
        description: 'Flow ID (`flow-xxxx`) to inspect its stage profile / Mermaid trace.',
      },
      markdown: {
        type: 'boolean',
        description: 'With `trace`, return a PR-ready Markdown report with Mermaid loop diagram.',
      },
      timeout: {
        type: 'string',
        description: 'Optional flow hard limit up to "120m" (default "120m").',
      },
      ...PERMISSION_PROPERTIES,
    },
    required: ['cwd'],
  },
};

function hasValidFlowLaunchId(stdout) {
  try {
    const parsed = JSON.parse(String(stdout || '').trim());
    if (!parsed || typeof parsed !== 'object') return false;
    const jobId = typeof parsed.job_id === 'string' && parsed.job_id.trim();
    const flowId = typeof parsed.flow_id === 'string' && parsed.flow_id.trim();
    return Boolean(jobId || flowId);
  } catch {
    return false;
  }
}

export async function runFlowMcpTool(runCliAsync, formatTextOutcome, cospanBin, args, cwd, env) {
  const cliArgs = ['flow', 'run', '--stdin', '--json'];
  const error = appendPermissionFlags(cliArgs, args);
  if (error) return error;
  if (args.list) {
    const res = await runCliAsync(cospanBin, ['flow', 'list', '--json'], { cwd, env });
    return formatTextOutcome(res, res.exitCode !== 0);
  }
  if (args.trace) {
    const fmt = args.markdown ? '--markdown' : '--json';
    const res = await runCliAsync(cospanBin, ['flow', 'trace', String(args.trace), fmt], {
      cwd,
      env,
    });
    return formatTextOutcome(res, res.exitCode !== 0);
  }
  const flowSpec = String(args.flow || '').trim();
  if (!flowSpec) {
    return {
      isError: true,
      content: [
        { type: 'text', text: 'cospan_flow requires `flow` (or `list: true` / `trace: "<id>"`).' },
      ],
    };
  }
  if (flowSpec.startsWith('-')) {
    return {
      isError: true,
      content: [{ type: 'text', text: `cospan_flow: invalid flow specifier "${flowSpec}".` }],
    };
  }
  if (args.timeout) cliArgs.push('--timeout', String(args.timeout));
  cliArgs.push('--', flowSpec);
  const res = await runCliAsync(cospanBin, cliArgs, {
    cwd,
    stdinText: String(args.prompt ?? ''),
    env,
  });
  return formatTextOutcome(res, res.exitCode !== 0 || !hasValidFlowLaunchId(res.stdout));
}

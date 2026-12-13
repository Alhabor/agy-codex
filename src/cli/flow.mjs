import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { DEFAULT_FLOW_TIMEOUT, die, durationToMs } from '../runtime/jobs/contract.mjs';
import {
  pickExplicitPermission,
  readTaskPrompt,
  resolveTurnAccess,
  validatePermissionsFlags,
  validateSendTimeout,
} from './args.mjs';
import { formatStandingInstructions } from '../runtime/jobs/envelope.mjs';
import { listFlows, loadFlowRunner, resolveFlowFile } from '../runtime/flow/loader.mjs';
import { publishFlowStage, runFlowThread, runWithFlowContext } from '../runtime/flow/runtime.mjs';
import {
  createFlowTrace,
  runFlowTraceCommand,
  saveFlowTrace,
  traceFilePath,
} from '../runtime/flow/trace.mjs';
import { renderJobResponse } from '../runtime/jobs/diagnostics.mjs';
import {
  finishJob,
  liveJobStatus,
  lookupJob,
  makeJobId,
  repoRoot,
  updateState,
  workspaceStateDir,
} from '../runtime/jobs/store.mjs';
import { launchDetachedJob } from '../runtime/jobs/worker.mjs';
import { createActivityTracker } from '../runtime/observation.mjs';
import { loadEffectiveConfig, resolveEffectivePermissions } from '../runtime/targets/config.mjs';
import { createIdentityLookup, isProcessIdentityAlive } from '../runtime/jobs/process-tree.mjs';
import { isInSameRepoFamily } from '../runtime/jobs/repo-family.mjs';
import {
  buildJobArtifactPaths,
  DEFAULT_CANCEL_GRACE_MS,
  resolveJobAttribution,
  runWorkerLifecycle,
  spawnDetachedWorkerProcess,
} from '../runtime/jobs/worker-shared.mjs';
import { settleFlowDescendants } from '../runtime/jobs/tree.mjs';
import { waitForSingleJob } from './lifecycle.mjs';

const WAIT_TEARDOWN_GRACE_MS = 30_000;

function formatFlowOutput(output) {
  if (output == null) return 'Status: DONE\n';
  if (typeof output === 'string') return output.trimEnd() + '\n';
  if (typeof output === 'object') {
    if (output.kind === 'refine' && typeof output.text === 'string') {
      const tag = String(output.verdict || 'done').toUpperCase();
      const fb =
        !output.passed && output.feedback && output.feedback !== output.summary
          ? `\nFeedback: ${output.feedback}\n`
          : '';
      return (
        `[Refine: ${tag} in ${output.rounds} fix round(s) — ${output.summary || ''}]${fb}\n\n` +
        `${output.text.trimEnd()}\n`
      );
    }
    if (typeof output.text === 'string') return output.text.trimEnd() + '\n';
    return JSON.stringify(output, null, 2) + '\n';
  }
  return String(output) + '\n';
}

function cleanupFlowRosterFiles(jobsDir, flowId) {
  if (!jobsDir || !flowId) return;
  const prefix = `${flowId}-`;
  try {
    for (const name of fs.readdirSync(jobsDir)) {
      if (name.startsWith(prefix) && name.endsWith('.roster.json')) {
        try {
          fs.unlinkSync(path.join(jobsDir, name));
        } catch {}
      }
    }
  } catch {}
}

function formatIncompleteTeardown(settled) {
  const parts = [];
  if (settled.remaining.length) parts.push(`still running: ${settled.remaining.join(', ')}`);
  if (settled.failed.length) {
    parts.push(settled.failed.map((e) => `${e.id}: ${e.error}`).join('; '));
  }
  return parts.join('; ');
}

function createFlowJobRecord({
  resolved,
  task,
  timeout,
  permissions,
  explicitConfigPath,
  cwd,
  root,
  pid,
}) {
  const id = makeJobId('flow');
  const paths = buildJobArtifactPaths(path.join(workspaceStateDir(root), 'jobs'), id);
  const attr = resolveJobAttribution(null, null, { flowId: id, flowStage: 'flow' });
  const flowSpecifier = resolved.scope === 'explicit' ? resolved.filePath : resolved.name;
  const spec = {
    id,
    target: 'flow',
    flow_name: resolved.name,
    flow_file: resolved.filePath,
    flow_scope: resolved.scope,
    flow_specifier: flowSpecifier,
    prompt: task,
    readonly: false,
    permissions: permissions || null,
    model: resolved.name,
    effort: null,
    timeout,
    explicit_config_path: explicitConfigPath || null,
    cwd,
    root,
    ...attr,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(paths.spec_file, JSON.stringify(spec, null, 2) + '\n');
  const record = {
    id,
    target: 'flow',
    flow_specifier: flowSpecifier,
    explicit_config_path: spec.explicit_config_path,
    explicit_permissions: spec.permissions,
    readonly: false,
    permissions: permissions || 'unrestricted',
    model: resolved.name,
    effort: null,
    timeout,
    cwd,
    ...attr,
    status: 'running',
    pid,
    worker_identity: null,
    started_at: new Date().toISOString(),
    conversation_id: null,
    ...paths,
  };
  return { id, paths, spec, record };
}

function createFlowGuard(signal, timeout, deadlineAt = Date.now() + durationToMs(timeout)) {
  const flowAbort = new AbortController();
  const cancel = () =>
    flowAbort.abort(Object.assign(new Error('Execution canceled.'), { reason: 'canceled' }));
  const expire = () =>
    flowAbort.abort(
      Object.assign(new Error(`Flow timed out after ${timeout}.`), { reason: 'hard_timeout' })
    );
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(expire, Math.max(0, deadlineAt - Date.now()));
  timer.unref();
  return {
    signal: flowAbort.signal,
    deadlineAt,
    check() {
      // Synchronous imports, steps and output formatting can starve the timeout callback.
      if (signal.aborted) cancel();
      if (Date.now() >= deadlineAt) expire();
      flowAbort.signal.throwIfAborted();
    },
    dispose() {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      flowAbort.abort();
    },
  };
}

async function executeFlowInProcess({ flowJobId, job, spec, root, guard, trace }) {
  const { signal, check } = guard;
  const ctx = {
    flowId: flowJobId,
    flowName: spec.flow_name,
    cwd: spec.cwd,
    root,
    configPath: spec.explicit_config_path || null,
    permissions: spec.permissions || null,
    progressFile: job.progress_file,
    signal,
    checkDeadline: check,
    closed: false,
    ownerPid: process.pid,
    // The runner thread shares its PID with the worker that just published this identity.
    ownerIdentity: job.worker_identity,
    tracker: createActivityTracker(),
    rosterFiles: new Set(),
    trace,
  };

  try {
    check();
    const abortPromise = new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          ctx.closed = true;
          trace.close();
          reject(signal.reason);
        },
        { once: true }
      );
    });
    publishFlowStage(ctx, { phase: `flow:${spec.flow_name}`, status: 'running' });
    const execPromise = runWithFlowContext(ctx, async () => {
      const runner = await loadFlowRunner(spec.flow_file);
      check();
      return runner({ prompt: spec.prompt, cwd: spec.cwd, root, flowId: flowJobId, trace, signal });
    });
    return await Promise.race([execPromise, abortPromise]);
  } finally {
    ctx.closed = true;
    trace.close();
    check();
  }
}

async function runScriptThread(data) {
  const controller = new AbortController();
  parentPort.once('message', () => controller.abort());
  const guard = createFlowGuard(controller.signal, data.spec.timeout, data.deadlineAt);
  const trace = createFlowTrace(data.traceOptions);
  try {
    const output = await executeFlowInProcess({ ...data, guard, trace });
    // Session results can have methods and lazy getters. Only send their rendered form.
    const isBlocked = output?.blocked === true;
    const text = formatFlowOutput(output);
    guard.check();
    parentPort.postMessage({ isBlocked, text, steps: trace.steps });
  } catch (err) {
    const error = {
      message: err?.message || String(err),
      reason: err?.reason,
      native: err?.native,
    };
    parentPort.postMessage({ error, steps: trace.steps });
  } finally {
    guard.dispose();
  }
}

if (parentPort && workerData?.cospanFlowRunner) {
  await runScriptThread(workerData);
  // Only exit this dedicated thread. The hosting CLI still settles jobs and flushes output.
  process.exit(0);
}

export async function cmdFlowWorker(flowJobId) {
  let trace = null;
  let jobsDir = null;
  let guard;
  let settlement;
  const settle = (root) => {
    cleanupFlowRosterFiles(jobsDir, flowJobId);
    settlement ??= settleFlowDescendants(flowJobId, root, DEFAULT_CANCEL_GRACE_MS);
    return settlement;
  };
  await runWorkerLifecycle(flowJobId, {
    async run({ job, spec, root, signal }) {
      guard = createFlowGuard(signal, spec.timeout);
      jobsDir = path.dirname(job.spec_file);
      const savedTraceFile = traceFilePath(flowJobId, root);
      const traceOptions = {
        flowId: flowJobId,
        flowName: spec.flow_name,
        startedAt: job.started_at || new Date().toISOString(),
        traceFile: savedTraceFile,
        root,
      };
      trace = createFlowTrace(traceOptions);
      const result = await runFlowThread(
        new URL(import.meta.url),
        {
          cospanFlowRunner: true,
          flowJobId,
          job,
          spec,
          root,
          traceOptions,
          deadlineAt: guard.deadlineAt,
        },
        guard.signal
      );
      trace.steps.push(...result.steps);
      guard.check();
      if (result.error) throw Object.assign(new Error(result.error.message), result.error);
      const settled = await settle(root);
      guard.check();
      if (!settled.ok) {
        throw new Error('Flow finished with incomplete descendant teardown.');
      }
      saveFlowTrace(trace, root);
      const footer = trace.toFooter();
      const { isBlocked, text } = result;
      const body = text + (footer ? `\n${footer}\n` : '');
      const finishMeta = isBlocked
        ? { status: 'attention', reason: 'blocked', warnings: true }
        : { status: 'done', warnings: false };
      finishJob(
        flowJobId,
        body,
        (current) => {
          guard.check();
          if (current.cancel_requested_at) {
            throw Object.assign(new Error('Execution canceled.'), { reason: 'canceled' });
          }
          return finishMeta;
        },
        root
      );
      if (!isBlocked && job.progress_file) {
        try {
          fs.unlinkSync(job.progress_file);
        } catch {}
      }
    },
    async onError({ error, root }) {
      guard?.dispose();
      guard = null;
      const settled = await settle(root);
      if (!settled.ok && error && typeof error === 'object') {
        const extra = formatIncompleteTeardown(settled);
        if (error.reason !== 'hard_timeout') error.reason = 'incomplete_teardown';
        const message = error.message || 'Flow execution failed.';
        error.message = `${message} (incomplete teardown: ${extra})`;
      }
      try {
        if (trace && !trace.steps.length && fs.existsSync(trace.traceFile)) {
          const saved = JSON.parse(fs.readFileSync(trace.traceFile, 'utf8'));
          trace.steps.push(...saved.steps);
        }
        if (trace) saveFlowTrace(trace, root);
      } catch {}
    },
    onFinally: () => guard?.dispose(),
  });
}

// --- `cospan flow list` & `cospan flow spawn` ---

function cmdFlowList(opts) {
  const root = repoRoot(process.cwd());
  const flows = listFlows(root);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ workspace: root, flows }, null, 2) + '\n');
    return;
  }
  if (!flows.length) {
    process.stdout.write(
      `No flows found in ${path.join(root, '.cospan', 'flows')} or ~/.cospan/flows.\n`
    );
    return;
  }
  for (const f of flows) {
    const note = f.shadowed ? ' (shadowed by workspace)' : '';
    process.stdout.write(`${f.name} [${f.scope}] -> ${f.path}${note}\n`);
  }
}

function verifyActiveJob(job, label, getProcessIdentity) {
  if (!job || liveJobStatus(job, { checkIdentity: false }) !== 'running') {
    return `cannot spawn worker: ${label} is no longer running`;
  }
  if (job.cancel_requested_at || (job.spec_file && fs.existsSync(`${job.spec_file}.cancel`))) {
    return `cannot spawn worker: ${label} cancellation is in progress`;
  }
  if (
    Number.isInteger(job.pid) &&
    job.pid > 1 &&
    !isProcessIdentityAlive(job.pid, job.worker_identity || null, { getProcessIdentity })
  ) {
    return `cannot spawn worker: ${label} process (pid ${job.pid}) is no longer active`;
  }
  return null;
}

function checkRosterOwnerActive(roster, lookupRoot) {
  const getProcessIdentity = createIdentityLookup();
  if (roster.flow_id) {
    const err = verifyActiveJob(
      lookupJob(roster.flow_id, lookupRoot)?.job,
      `owning flow "${roster.flow_id}"`,
      getProcessIdentity
    );
    if (err) return err;
  }
  const leadId = process.env.COSPAN_PARENT_JOB_ID || null;
  if (leadId && leadId !== roster.flow_id) {
    const err = verifyActiveJob(
      lookupJob(leadId, lookupRoot)?.job,
      `owning lead job "${leadId}"`,
      getProcessIdentity
    );
    if (err) return err;
  }
  if (
    Number.isInteger(roster.owner_pid) &&
    roster.owner_pid > 1 &&
    !isProcessIdentityAlive(roster.owner_pid, roster.owner_identity || null, { getProcessIdentity })
  ) {
    return `cannot spawn worker: owning flow process (pid ${roster.owner_pid}) is no longer active`;
  }
  return null;
}

function loadValidatedRosterWorker(workerName, cwd, currentRoot) {
  const rosterPath = process.env.COSPAN_FLOW_ROSTER;
  if (!rosterPath || !fs.existsSync(rosterPath)) {
    die('`cospan flow spawn` must be called inside a running `orchestrate()` lead session');
  }
  const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
  const lookupRoot = roster.repo_root || currentRoot;
  if (
    roster.repo_root &&
    !isInSameRepoFamily(cwd, currentRoot, roster.repo_root, { fresh: true })
  ) {
    die(
      `cannot spawn worker from "${currentRoot}": ` +
        `outside repository family of "${roster.repo_root}"`
    );
  }
  const worker = roster?.workers?.[workerName];
  if (!worker) {
    const valid = Object.keys(roster?.workers || {}).join(', ') || 'none';
    die(`unknown worker "${workerName}" (available in roster: ${valid})`);
  }
  const ownerErr = checkRosterOwnerActive(roster, lookupRoot);
  if (ownerErr) die(ownerErr);
  return { roster, worker };
}

function configuredPermissions(target, workspaceRoot, explicitConfigPath) {
  const { config } = loadEffectiveConfig({ workspaceRoot, explicitConfigPath });
  return resolveEffectivePermissions(config, target);
}

function resolveSpawnAccess(opts, roster, worker, workspaceRoot) {
  // Resolve the parent before a child --config can shadow COSPAN_CONFIG or workspace defaults.
  const parentRoot = roster.repo_root || workspaceRoot;
  const parentConfig = roster.explicit_config_path || null;
  const inherited =
    roster.permissions || configuredPermissions(worker.target, parentRoot, parentConfig);
  const explicitConfigPath = parentConfig || (opts.config ? path.resolve(opts.config) : null);
  const child =
    explicitConfigPath !== parentConfig || workspaceRoot !== parentRoot
      ? configuredPermissions(worker.target, workspaceRoot, explicitConfigPath)
      : inherited;
  const restricted = inherited === 'restricted' || child === 'restricted';
  if (opts.unrestricted && restricted) {
    die('cannot use `--unrestricted` with restricted flow permissions');
  }
  return {
    ...resolveTurnAccess(worker.target, opts, {
      readonly: worker.readonly,
      permissions: restricted ? 'restricted' : 'unrestricted',
    }),
    explicitConfigPath,
  };
}

function cmdFlowSpawn(opts, workerName) {
  validatePermissionsFlags(opts);
  if (!workerName) die('`cospan flow spawn` requires `<worker-name>`');
  const cwd = process.cwd();
  const currentRoot = repoRoot(cwd);
  const task = readTaskPrompt(opts);
  const { roster, worker } = loadValidatedRosterWorker(workerName, cwd, currentRoot);
  const timeout = validateSendTimeout(
    opts.timeout !== undefined ? opts.timeout : worker.timeout || undefined
  );

  const parts = [];
  const standing = formatStandingInstructions(worker.instructions);
  if (standing) parts.push(standing);
  const roleDesc = worker.description ? ` — ${worker.description}` : '';
  parts.push(`[Assigned Worker: ${worker.name}${roleDesc}]`, task);

  const record = launchDetachedJob({
    target: worker.target,
    prompt: parts.join('\n\n'),
    ...resolveSpawnAccess(opts, roster, worker, currentRoot),
    model: worker.model || undefined,
    effort: worker.effort || undefined,
    timeout,
    flowMeta: {
      flowId: roster.flow_id || process.env.COSPAN_FLOW_ID || null,
      parentJobId: process.env.COSPAN_PARENT_JOB_ID || null,
      flowStage: roster.stage || 'orchestrate',
      flowRole: worker.name,
      ownerPid: roster.owner_pid || null,
      ownerIdentity: roster.owner_identity || null,
    },
    cwd,
  });

  if (opts.json) {
    process.stdout.write(
      JSON.stringify({
        job_id: record.id,
        worker: worker.name,
        target: record.target,
        status: record.status,
        readonly: record.readonly,
        permissions: record.permissions,
        model: record.model,
        effort: record.effort,
      }) + '\n'
    );
    return;
  }
  process.stdout.write(
    `Job ${record.id} started (worker=${worker.name}, target=${record.target}, ` +
      `model=${record.model || 'default'}).\nCollect with: cospan wait ${record.id}\n`
  );
}

// --- `cospan flow` CLI entrypoint ---

export async function cmdFlow(opts) {
  const first = opts._[0] || '';
  if (first === 'list') return cmdFlowList(opts);
  if (first === 'trace') return runFlowTraceCommand(opts, opts._[1]);
  if (first === 'spawn') return cmdFlowSpawn(opts, opts._[1]);

  if (opts.readonly) {
    die('`flow` access is configured per-agent via `agent(..., { readonly: true })`');
  }
  if (opts.wait && opts.json) die('cannot combine `--wait` and `--json`');
  if (opts.wait && opts.foreground) die('cannot combine `--wait` and `--foreground`');
  validatePermissionsFlags(opts);
  const specifier = first === 'run' || first === 'start' ? opts._[1] : first;
  if (!specifier) {
    die('`flow` requires `<flow-name-or-path.mjs>`, `list`, `trace [<id>]`, or `spawn <worker>`');
  }
  const cwd = process.cwd();
  const root = repoRoot(cwd);
  let resolved;
  try {
    resolved = resolveFlowFile(specifier, root);
  } catch (err) {
    die(err.message);
  }
  const task = readTaskPrompt(opts);
  const timeout = validateSendTimeout(
    opts.timeout !== undefined ? opts.timeout : DEFAULT_FLOW_TIMEOUT,
    DEFAULT_FLOW_TIMEOUT
  );
  const permissions = pickExplicitPermission(opts, null);
  const explicitConfigPath = opts.config ? path.resolve(cwd, opts.config) : null;
  const created = createFlowJobRecord({
    resolved,
    task,
    timeout,
    permissions,
    explicitConfigPath,
    cwd,
    root,
    pid: opts.foreground ? process.pid : null,
  });

  if (opts.foreground) {
    updateState((state) => {
      state.jobs.push(created.record);
    }, root);
    await cmdFlowWorker(created.id);
    return renderJobResponse(created.record);
  }

  const child = spawnDetachedWorkerProcess(created.id, cwd, created.paths.log_file, '_flow_worker');
  created.record.pid = child.pid;
  updateState((state) => {
    state.jobs.push(created.record);
  }, root);

  if (opts.wait) {
    process.stderr.write(
      `[cospan] flow ${created.id} started (flow=${resolved.name}, timeout=${timeout})\n`
    );
    const budget = durationToMs(timeout) + WAIT_TEARDOWN_GRACE_MS;
    return waitForSingleJob(created.id, { root, budget, cancelOnSignal: true });
  }

  if (opts.json) {
    process.stdout.write(
      JSON.stringify({
        job_id: created.id,
        flow_id: created.id,
        flow: resolved.name,
        flow_file: resolved.filePath,
        target: 'flow',
        status: 'running',
        permissions: created.record.permissions,
        timeout,
        started_at: created.record.started_at,
      }) + '\n'
    );
    return;
  }
  process.stdout.write(
    `Flow ${created.id} started (flow=${resolved.name}, timeout=${timeout}).\n` +
      `Collect with: cospan wait ${created.id}\n`
  );
}

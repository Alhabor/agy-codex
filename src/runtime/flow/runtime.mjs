import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Worker } from 'node:worker_threads';
import { DEFAULT_SEND_TIMEOUT, parseValidSendTimeout } from '../jobs/contract.mjs';
import { isTimeoutReason, readTerminalMetadata } from '../jobs/diagnostics.mjs';
import { cancelFlowDescendants, cancelJobTree, hasRunningDescendants } from '../jobs/tree.mjs';
import { formatStandingInstructions, stripDeliverableFooter } from '../jobs/envelope.mjs';
import { liveJobStatus, loadState, repoRoot } from '../jobs/store.mjs';
import { launchDetachedJob } from '../jobs/worker.mjs';
import { boundSnapshot, createActivityTracker, excerpt } from '../observation.mjs';
import { atomicJSON, fileExistsRetry, readTextRetry } from '../jobs/state-lock.mjs';
import { DEFAULT_CANCEL_GRACE_MS } from '../jobs/worker-shared.mjs';
import {
  captureGitBaseline,
  collectGitFiles,
  gitHeadSha,
  matchesAnyGlob,
  readGitDiff,
} from './git-delta.mjs';
import {
  appendSchemaInstruction,
  buildSchemaRepairPrompt,
  extractStructuredJson,
  validateJsonSchema,
  validateSchemaDefinition,
} from './schema.mjs';
import { recordTraceStep } from './trace.mjs';

const POLL_INTERVAL_MS = 80;
const STEP_FAILURE_PREVIEW_BYTES = 600;
const ERROR_PREVIEW_CHARS = 120;
const flowContextStorage = new AsyncLocalStorage();

// Keep the job publisher alive while discarding the runner's event loop, including timers
// and unresolved I/O callbacks that do not observe the flow signal.
export async function runFlowThread(entry, workerData, signal) {
  signal.throwIfAborted();
  const worker = new Worker(entry, { workerData });
  let stopTimer;
  const stop = () => {
    worker.postMessage('abort');
    // A blocked thread cannot receive messages. Give cooperative listeners a bounded turn.
    stopTimer = setTimeout(() => worker.terminate(), 150);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => {
        reject(signal.reason || new Error(`Flow runner exited without a result (code ${code}).`));
      });
    });
  } finally {
    clearTimeout(stopTimer);
    signal.removeEventListener('abort', stop);
    await worker.terminate();
  }
}

export function requireNonEmptyPrompt(value, label = 'Flow prompt') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

export function runWithFlowContext(ctx, fn) {
  return flowContextStorage.run(ctx, fn);
}

export function ensureFlowContext() {
  const existing = flowContextStorage.getStore();
  if (existing) return existing;
  const cwd = process.cwd();
  return {
    flowId: process.env.COSPAN_FLOW_ID || null,
    flowName: 'adhoc',
    cwd,
    root: repoRoot(cwd),
    configPath: null,
    permissions: null,
    progressFile: null,
    signal: null,
    closed: false,
    ownerPid: process.pid,
    ownerIdentity: null,
    tracker: createActivityTracker(),
    rosterFiles: new Set(),
    trace: null,
  };
}

export function assertFlowAdmissionOpen(ctx, extraSignal = null) {
  if (ctx?.closed || ctx?.signal?.aborted || extraSignal?.aborted) {
    throw Object.assign(new Error('Flow execution is closed or canceled.'), { reason: 'canceled' });
  }
  ctx?.checkDeadline?.();
}

export function publishFlowStage(ctx, { phase, stepLabel, status = 'running', text = '' }) {
  if (!ctx?.progressFile || !ctx?.tracker || ctx.closed) return;
  if (stepLabel) {
    ctx.tracker.upsertActivity({
      key: stepLabel,
      tool: stepLabel,
      status,
      ...(text ? { output: text } : {}),
    });
  }
  if (text) ctx.tracker.updateText({ key: stepLabel || phase || 'flow', text, status });
  if (phase) ctx.tracker.setPhase(phase);
  try {
    atomicJSON(ctx.progressFile, boundSnapshot(ctx.tracker.snapshot()));
  } catch {}
}

function abortRunningChildJob(jobId, root) {
  try {
    return cancelJobTree(jobId, root);
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to cancel child job.' };
  }
}

function stepCancelWatch(jobId, root, isAborted, watch) {
  if (!watch.deadline && isAborted()) {
    watch.deadline = Date.now() + DEFAULT_CANCEL_GRACE_MS;
    const res = abortRunningChildJob(jobId, root);
    if (!res.ok) watch.error = res.error || 'Failed to cancel child job.';
    return;
  }
  if (!watch.deadline || Date.now() >= watch.deadline) return;
  const desc = cancelFlowDescendants(jobId, root);
  if (desc.failed.length > 0 && !watch.error) {
    watch.error = desc.failed.map((e) => `${e.id}: ${e.error}`).join('; ');
  }
}

function formatCancelWaitError(jobId, status, root, watch, timedOut) {
  if (watch.error) {
    return `Flow execution canceled with incomplete teardown (${watch.error}).`;
  }
  if (timedOut && (status === 'running' || hasRunningDescendants(jobId, root))) {
    return `Flow execution canceled, but child job "${jobId}" or descendants did not settle.`;
  }
  return 'Flow execution canceled.';
}

async function awaitDetachedJob(jobId, root, isAborted) {
  const watch = { deadline: 0, error: null };
  while (true) {
    stepCancelWatch(jobId, root, isAborted, watch);
    const job = (loadState(root).jobs || []).find((j) => j.id === jobId);
    if (!job) throw new Error(`Child job "${jobId}" disappeared from state.json.`);
    const status = liveJobStatus(job);
    const settled =
      status !== 'running' && (!watch.deadline || !hasRunningDescendants(jobId, root));
    const timedOut = Boolean(watch.deadline && Date.now() >= watch.deadline);
    if (settled || timedOut) {
      if (watch.deadline) {
        const msg = formatCancelWaitError(jobId, status, root, watch, timedOut);
        throw Object.assign(new Error(msg), { reason: 'canceled', jobId, stepStatus: status });
      }
      // The result marker can be visible before state.json contains the timeout reason.
      const final = job.status === 'running' ? { ...job, ...readTerminalMetadata(job) } : job;
      return { job: final, status };
    }
    const remaining = watch.deadline ? watch.deadline - Date.now() : POLL_INTERVAL_MS;
    await new Promise((r) => setTimeout(r, Math.min(POLL_INTERVAL_MS, remaining)));
  }
}

export function readFinishedTurnText(job, status) {
  const hasResultFile = fileExistsRetry(job.result_file);
  const rawText = hasResultFile ? readTextRetry(job.result_file) : '';
  if (status !== 'done') {
    const preview = excerpt(
      stripDeliverableFooter(rawText) || `Job ${job.id} ended with ${status}`,
      STEP_FAILURE_PREVIEW_BYTES
    ).text;
    if (isTimeoutReason(job.reason) && status !== 'canceled') {
      const step = { job_id: job.id, timeout: job.timeout, reason: job.reason };
      throw Object.assign(
        new Error(`Flow step ${job.id} (${job.target}) timed out after ${job.timeout}: ${preview}`),
        { reason: 'step_timeout', jobId: job.id, native: { flow_step: step } }
      );
    }
    throw Object.assign(
      new Error(`Flow step ${job.id} (${job.target}) failed with status "${status}": ${preview}`),
      { reason: status === 'canceled' ? 'canceled' : job.reason || 'step_failed', jobId: job.id }
    );
  }
  if (!hasResultFile) {
    throw Object.assign(
      new Error(`Flow step ${job.id} (${job.target}) finished as "done" without a result file.`),
      { reason: 'missing_result_file', jobId: job.id }
    );
  }
  return { rawText, cleanText: stripDeliverableFooter(rawText) };
}

function composeTurnPrompt(preset, taskText, schema, isContinuation, inheritInstructions) {
  const standing =
    !isContinuation && inheritInstructions !== false
      ? formatStandingInstructions(preset.instructions)
      : '';
  const base = standing ? `${standing}\n\n${taskText}` : taskText;
  return schema !== null && schema !== undefined ? appendSchemaInstruction(base, schema) : base;
}

function parseAndCheckSchema(cleanText, schema) {
  const extracted = extractStructuredJson(cleanText);
  if (!extracted.ok) return { ok: false, data: null, errors: ['no valid JSON found in response'] };
  const check = validateJsonSchema(extracted.value, schema);
  return { ok: check.ok, data: check.ok ? extracted.value : null, errors: check.errors };
}

function buildTurnJobOptions(ctx, preset, prompt, opts) {
  const { priorTurn, readonly, timeout, env, stage, role, cwd } = opts;
  // An approved promotion and subsequent continuations keep the parent's sandbox,
  // including automatic schema repair turns in an unrestricted flow.
  const restricted = preset.target === 'codex' && priorTurn?.rawJob?.permissions === 'restricted';
  return {
    target: preset.target,
    prompt,
    readonly,
    permissions: restricted ? 'restricted' : ctx.permissions || null,
    explicitConfigPath: ctx.configPath,
    model: preset.model,
    effort: preset.effort,
    timeout,
    prior: priorTurn?.rawJob || null,
    conversationId: priorTurn?.sessionId || null,
    continuedFrom: priorTurn?.jobId || null,
    env: env || null,
    flowMeta: {
      flowId: ctx.flowId,
      parentJobId: ctx.flowId,
      flowStage: stage || 'agent',
      flowRole: role || preset.role || preset.target,
      ownerPid: ctx.ownerPid || null,
      ownerIdentity: ctx.ownerIdentity || null,
    },
    cwd,
  };
}

async function executeRawTurn(ctx, preset, prompt, opts) {
  const isAborted = () => Boolean(ctx.closed || ctx.signal?.aborted || opts.signal?.aborted);
  assertFlowAdmissionOpen(ctx, opts.signal);
  const record = launchDetachedJob(buildTurnJobOptions(ctx, preset, prompt, opts));
  recordTraceStep(
    ctx,
    {
      stage: opts.stage,
      groupId: opts.groupId,
      role: opts.role,
      target: preset.target,
      model: record.model,
      effort: record.effort,
      jobId: record.id,
      status: 'running',
      startedAt: record.started_at,
    },
    opts.turn.jobId
  );
  opts.turn.jobId = record.id;
  const childRoot = repoRoot(opts.cwd);
  const { job, status } = await awaitDetachedJob(record.id, childRoot, isAborted);
  const { rawText, cleanText } = readFinishedTurnText(job, status);
  return { job, rawText, cleanText };
}

async function resolveSchemaData(ctx, preset, initialExec, schema, execOpts) {
  if (schema === null || schema === undefined) return { finalExec: initialExec, data: null };
  const first = parseAndCheckSchema(initialExec.cleanText, schema);
  if (first.ok) return { finalExec: initialExec, data: first.data };
  if (!initialExec.job.conversation_id) {
    throw new Error(`Structured output validation failed (${first.errors.join('; ')})`);
  }
  const repairPrompt = buildSchemaRepairPrompt(schema, first.errors);
  const priorTurn = {
    jobId: initialExec.job.id,
    sessionId: initialExec.job.conversation_id,
    rawJob: initialExec.job,
  };
  const repairedExec = await executeRawTurn(ctx, preset, repairPrompt, { ...execOpts, priorTurn });
  const second = parseAndCheckSchema(repairedExec.cleanText, schema);
  if (!second.ok) {
    throw new Error(
      `Structured output validation failed after self-repair (${second.errors.join('; ')})`
    );
  }
  return { finalExec: repairedExec, data: second.data };
}

function resolveTurnCwd(ctx, preset, callOpts) {
  const rawCwd = callOpts.cwd || callOpts.priorTurn?.cwd || preset.cwd || ctx.cwd || process.cwd();
  return path.resolve(ctx.cwd || process.cwd(), rawCwd);
}

function continuationReadonly(target, readonly, opts) {
  if (opts.writable === true && opts.readonly === true) {
    throw new Error('Cannot combine writable: true with readonly: true on a continuation.');
  }
  if (target === 'codex' && readonly) return opts.writable !== true;
  return opts.readonly !== undefined ? Boolean(opts.readonly) : readonly;
}

function resolveTurnCallOptions(ctx, preset, callOpts) {
  const priorTurn = callOpts.priorTurn || null;
  const schema =
    callOpts.schema !== undefined
      ? callOpts.schema
      : preset.schema !== undefined
        ? preset.schema
        : null;
  validateSchemaDefinition(schema);
  const readonly =
    callOpts.readonly !== undefined ? Boolean(callOpts.readonly) : Boolean(preset.readonly);
  const rawTimeout = callOpts.timeout !== undefined ? callOpts.timeout : preset.timeout;
  const timeout = parseValidSendTimeout(rawTimeout, DEFAULT_SEND_TIMEOUT);
  const stage = callOpts.stage || 'agent';
  const role = callOpts.role || preset.role || preset.target;
  const cwd = resolveTurnCwd(ctx, preset, callOpts);
  return {
    priorTurn,
    schema,
    readonly,
    timeout,
    stage,
    role,
    cwd,
    groupId: callOpts.groupId || null,
    stepKey: `${stage}:${role}`,
  };
}

function defineLazyDiffProp(obj, propName, reader) {
  let computed = false;
  let cached = '';
  Object.defineProperty(obj, propName, {
    enumerable: true,
    configurable: true,
    get() {
      if (!computed) {
        cached = reader();
        computed = true;
      }
      return cached;
    },
  });
}

function buildTurnResultObject({
  preset,
  callOpts,
  resolved,
  ctx,
  finalExec,
  data,
  originBaseline,
  turnBaseline,
  touchedFiles,
  turnFiles,
}) {
  for (const f of touchedFiles) ctx.tracker?.recordTouchedFile(f);
  const sessionId = finalExec.job.conversation_id || null;
  const stickyEnv = callOpts.stickyEnv || null;
  const result = {
    kind: callOpts.resultKind || 'agent',
    text: finalExec.cleanText,
    rawText: finalExec.rawText,
    data,
    jobId: finalExec.job.id,
    sessionId,
    resumable: Boolean(sessionId),
    rawJob: finalExec.job,
    target: preset.target,
    readonly: resolved.readonly,
    model: finalExec.job.model || null,
    effort: finalExec.job.effort || null,
    cwd: resolved.cwd,
    baseHead: originBaseline?.head ?? null,
    baseBaseline: originBaseline,
    touchedFiles,
    touches: (patterns) => matchesAnyGlob(touchedFiles, patterns),
    continue(nextPrompt, nextOpts = {}) {
      if (!result.sessionId) {
        throw new Error(`Step ${result.jobId} (${result.target}) has no resumable session ID.`);
      }
      return runAgentTurn(preset, nextPrompt, {
        ...nextOpts,
        cwd: nextOpts.cwd || resolved.cwd,
        readonly: continuationReadonly(preset.target, resolved.readonly, nextOpts),
        priorTurn: result,
        stickyEnv,
        env: nextOpts.env || stickyEnv,
        resultKind: nextOpts.resultKind || result.kind,
      });
    },
  };
  defineLazyDiffProp(result, 'diff', () =>
    resolved.readonly ? '' : readGitDiff(resolved.cwd, originBaseline?.head, touchedFiles)
  );
  defineLazyDiffProp(result, 'turnDiff', () =>
    resolved.readonly ? '' : readGitDiff(resolved.cwd, turnBaseline?.head, turnFiles)
  );
  return result;
}

function recordTurnError(ctx, preset, resolved, err, turn) {
  recordTraceStep(ctx, {
    stage: resolved.stage,
    groupId: resolved.groupId,
    role: resolved.role,
    target: preset.target,
    model: preset.model ?? null,
    effort: preset.effort ?? null,
    jobId: err.jobId ?? turn.jobId,
    status: err.stepStatus || (err.reason === 'canceled' ? 'canceled' : 'error'),
    startedAt: turn.startedAt,
    finishedAt: new Date().toISOString(),
    summary: excerpt(err.message || 'Step failed', ERROR_PREVIEW_CHARS).text,
  });
}

function recordTurnSuccess(
  ctx,
  preset,
  resolved,
  { initialExec, finalExec, data, startedAt, durationMs }
) {
  const job = finalExec.job;
  const hasSpan = Boolean(initialExec.job.started_at && job.finished_at);
  recordTraceStep(ctx, {
    stage: resolved.stage,
    groupId: resolved.groupId,
    role: resolved.role,
    target: preset.target,
    model: job.model || preset.model || null,
    effort: job.effort || preset.effort || null,
    jobId: job.id,
    status: 'done',
    startedAt: initialExec.job.started_at || startedAt,
    finishedAt: job.finished_at || new Date().toISOString(),
    durationMs: hasSpan ? undefined : durationMs,
    verdict: typeof data?.verdict === 'string' ? data.verdict : null,
    summary: typeof data?.summary === 'string' ? data.summary : '',
  });
}

export async function runAgentTurn(preset, taskPrompt, callOpts = {}) {
  const ctx = ensureFlowContext();
  assertFlowAdmissionOpen(ctx, callOpts.signal);
  const textInput = requireNonEmptyPrompt(taskPrompt, 'Agent turn prompt').trim();
  const resolved = resolveTurnCallOptions(ctx, preset, callOpts);
  const turnBaseline = resolved.readonly
    ? { root: repoRoot(resolved.cwd), head: gitHeadSha(resolved.cwd), statusMap: null }
    : captureGitBaseline(resolved.cwd);
  publishFlowStage(ctx, { phase: resolved.stage, stepLabel: resolved.stepKey, status: 'running' });

  const prompt = composeTurnPrompt(
    preset,
    textInput,
    resolved.schema,
    Boolean(resolved.priorTurn),
    callOpts.inheritInstructions
  );
  const turn = { startedAt: new Date().toISOString(), jobId: null };
  const execOpts = {
    turn,
    groupId: resolved.groupId,
    priorTurn: resolved.priorTurn,
    readonly: resolved.readonly,
    timeout: resolved.timeout,
    env: callOpts.env || callOpts.stickyEnv || null,
    stage: resolved.stage,
    role: resolved.role,
    cwd: resolved.cwd,
    signal: callOpts.signal || null,
  };
  const t0 = Date.now();
  let initialExec;
  let finalExec;
  let data;
  try {
    initialExec = await executeRawTurn(ctx, preset, prompt, execOpts);
    ({ finalExec, data } = await resolveSchemaData(
      ctx,
      preset,
      initialExec,
      resolved.schema,
      execOpts
    ));
  } catch (err) {
    recordTurnError(ctx, preset, resolved, err, turn);
    throw err;
  }

  recordTurnSuccess(ctx, preset, resolved, {
    initialExec,
    finalExec,
    data,
    startedAt: turn.startedAt,
    durationMs: Date.now() - t0,
  });
  const originBaseline = resolved.priorTurn?.baseBaseline || turnBaseline;
  const turnFiles = resolved.readonly ? [] : collectGitFiles(resolved.cwd, turnBaseline);
  const touchedFiles = resolved.readonly
    ? []
    : resolved.priorTurn
      ? collectGitFiles(resolved.cwd, originBaseline)
      : turnFiles;
  const out = buildTurnResultObject({
    preset,
    callOpts,
    resolved,
    ctx,
    finalExec,
    data,
    originBaseline,
    turnBaseline,
    touchedFiles,
    turnFiles,
  });
  publishFlowStage(ctx, {
    phase: resolved.stage,
    stepLabel: resolved.stepKey,
    status: 'done',
    text: finalExec.cleanText,
  });
  return out;
}

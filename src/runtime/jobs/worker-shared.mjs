import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { JOB_EXIT_CODES } from './contract.mjs';
import { resolveCospanBinPath } from '../targets/package-bin.mjs';
import {
  diagnosticPacket,
  interactiveResumeLine,
  isTimeoutReason,
  readObservation,
} from './diagnostics.mjs';
import {
  committedJobStatus,
  finishJob,
  loadState,
  pidAlive,
  repoRoot,
  updateJob,
} from './store.mjs';
import {
  isProcessIdentityAlive,
  observedProcessIdentity,
  processIdentity,
} from './process-tree.mjs';

export const DEFAULT_CANCEL_GRACE_MS = process.platform === 'win32' ? 10000 : 3000;

export function buildJobArtifactPaths(jobsDir, id) {
  return {
    spec_file: path.join(jobsDir, `${id}.spec.json`),
    events_file: path.join(jobsDir, `${id}.events.jsonl`),
    progress_file: path.join(jobsDir, `${id}.progress.json`),
    result_file: path.join(jobsDir, `${id}.result.md`),
    log_file: path.join(jobsDir, `${id}.log`),
  };
}

export function spawnDetachedWorkerProcess(id, cwd, logFile, subcmd = '_worker') {
  const logFd = fs.openSync(logFile, 'a');
  try {
    const child = spawn(process.execPath, [resolveCospanBinPath(), subcmd, id], {
      cwd,
      env: process.env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
    return child;
  } finally {
    fs.closeSync(logFd);
  }
}

function setIfTruthy(obj, key, value) {
  if (value) obj[key] = value;
}

export function resolveJobAttribution(callerHost, callerSessionId, flowMeta = null) {
  const attr = {
    caller_host: callerHost || process.env.COSPAN_CALLER_HOST || null,
    caller_session_id:
      callerSessionId ||
      process.env.COSPAN_CALLER_SESSION_ID ||
      process.env.ANTIGRAVITY_CONVERSATION_ID ||
      null,
  };
  setIfTruthy(attr, 'flow_id', flowMeta?.flowId || process.env.COSPAN_FLOW_ID);
  setIfTruthy(attr, 'parent_job_id', flowMeta?.parentJobId || process.env.COSPAN_PARENT_JOB_ID);
  setIfTruthy(attr, 'flow_stage', flowMeta?.flowStage);
  setIfTruthy(attr, 'flow_role', flowMeta?.flowRole);
  setIfTruthy(attr, 'owner_pid', flowMeta?.ownerPid);
  setIfTruthy(attr, 'owner_identity', flowMeta?.ownerIdentity);
  return attr;
}

function classifyFailedStatus(job, reason) {
  if (job.status === 'canceled' || reason === 'canceled') return 'canceled';
  if (isTimeoutReason(reason) && job.conversation_id) return 'attention';
  return 'error';
}

function cancelRequested(job) {
  return job.cancel_requested_at || (job.spec_file && fs.existsSync(`${job.spec_file}.cancel`));
}

export function throwIfWorkerCanceled(signal, job, native) {
  if (signal.aborted || cancelRequested(job)) {
    throw Object.assign(new Error('Execution canceled.'), { reason: 'canceled', native });
  }
}

function preserveCommittedResult(job) {
  const committed = committedJobStatus(job);
  if (!committed) return false;
  process.exitCode = JOB_EXIT_CODES[committed];
  process.stderr.write(`cospan warning: preserving committed ${committed} result for ${job.id}.\n`);
  return true;
}

export function recordWorkerFailure(jobId, error, root) {
  const existing = loadState(root).jobs?.find((j) => j.id === jobId);
  if (!existing) throw error;
  if (preserveCommittedResult(existing)) return;
  const keepExplicitError = error?.reason === 'incomplete_teardown';
  const reason =
    !keepExplicitError && cancelRequested(existing) ? 'canceled' : error.reason || 'target_error';
  const status = keepExplicitError ? 'error' : classifyFailedStatus(existing, reason);
  try {
    const job = finishJob(
      jobId,
      (completed) => {
        const report = {
          ...diagnosticPacket(completed),
          result_exists: true,
          reason: completed.reason,
          last_snapshot: readObservation(completed),
        };
        const heading = completed.status === 'attention' ? 'Job needs attention' : 'Job failed';
        const detail = completed.reason === 'canceled' ? 'Execution canceled.' : error.message;
        const takeover = interactiveResumeLine(completed);
        const response =
          completed.status === 'error' && error.deliverable
            ? `\nAssistant response:\n${error.deliverable}\n`
            : '';
        const diagnostics = JSON.stringify(report, null, 2);
        return `${heading}:\n${detail}\n${takeover}\n${diagnostics}\n${response}`;
      },
      (current) => ({
        ...(!keepExplicitError && cancelRequested(current)
          ? { status: 'canceled', reason: 'canceled' }
          : { status, reason }),
        ...(error.native ? { native: error.native } : {}),
        ...(error.usage ? { usage: error.usage } : {}),
      }),
      root
    );
    process.exitCode = JOB_EXIT_CODES[job.status] ?? 1;
  } catch (publishError) {
    // finishJob publishes the marker before indexing. Re-read it even if state.json is stale.
    if (!preserveCommittedResult(existing)) throw publishError;
  }
}

export async function waitForJobRecord(jobId, root, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  const readRecord = () => (loadState(root).jobs || []).find((j) => j.id === jobId) || null;
  let job = readRecord();
  while (!job && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
    job = readRecord();
  }
  if (!job) throw new Error(`Worker could not find job "${jobId}" in state.`);
  return job;
}

export function publishWorkerStartup(jobId, root) {
  const identity = processIdentity(process.pid);
  const started = updateJob(
    jobId,
    { pid: process.pid, worker_identity: identity, worker_started_at: new Date().toISOString() },
    root
  );
  process.stderr.write(`[cospan] worker started ${jobId} pid=${process.pid}\n`);
  return started;
}

export function wireWorkerCancelSignal(specFile, onAbort = null, opts = {}) {
  const ownerPid = opts.ownerPid || null;
  const ownerIdentity = opts.ownerIdentity || null;
  const pollMs = opts.pollMs || 100;
  const isPidAlive = opts.isPidAlive || pidAlive;
  const getProcessIdentity = opts.getProcessIdentity || observedProcessIdentity;
  const controller = new AbortController();
  let ticks = 0;
  const triggerAbort = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    if (onAbort) onAbort();
  };
  const checkCancel = () => {
    const checkIdentity = ticks === 0 || ticks % 10 === 0;
    ticks += 1;
    if (fs.existsSync(`${specFile}.cancel`)) {
      triggerAbort();
      return;
    }
    if (
      Number.isInteger(ownerPid) &&
      ownerPid > 1 &&
      !isProcessIdentityAlive(ownerPid, ownerIdentity, {
        isPidAlive,
        getProcessIdentity,
        checkIdentity,
      })
    ) {
      triggerAbort();
    }
  };
  process.on('SIGTERM', triggerAbort);
  process.on('SIGINT', triggerAbort);
  const cancelTimer = setInterval(checkCancel, pollMs);
  return {
    controller,
    checkCancel,
    dispose() {
      clearInterval(cancelTimer);
      process.removeListener('SIGTERM', triggerAbort);
      process.removeListener('SIGINT', triggerAbort);
    },
  };
}

export async function runWorkerLifecycle(
  jobId,
  { onAbort = null, run, onError = null, onFinally = null }
) {
  const root = repoRoot();
  const job = await waitForJobRecord(jobId, root);
  const spec = JSON.parse(fs.readFileSync(job.spec_file, 'utf8'));
  const cancelGuard = wireWorkerCancelSignal(
    job.spec_file,
    onAbort ? () => onAbort({ job, spec, root }) : null,
    { ownerPid: spec.owner_pid || null, ownerIdentity: spec.owner_identity || null }
  );
  try {
    Object.assign(job, publishWorkerStartup(jobId, root));
    cancelGuard.checkCancel();
    throwIfWorkerCanceled(cancelGuard.controller.signal, job);
    await run({ job, spec, root, signal: cancelGuard.controller.signal });
  } catch (error) {
    if (onError) await onError({ error, job, spec, root });
    recordWorkerFailure(jobId, error, root);
  } finally {
    cancelGuard.dispose();
    if (onFinally) await onFinally({ job, spec, root });
  }
}

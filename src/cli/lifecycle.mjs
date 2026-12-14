import { emitPassiveCodexHeartbeat } from '../agy-codex/quota.mjs';
import { collectUniqueWaitIds, waitForBatchJobs } from '../runtime/jobs/batch-wait.mjs';
import {
  DEFAULT_WAIT_TIMEOUT,
  die,
  durationToMs,
  JOB_EXIT_CODES,
} from '../runtime/jobs/contract.mjs';
import {
  humanResumeCommand,
  interactiveResumeLine,
  readObservation,
  readTerminalMetadata,
  renderJobResponse,
  turnModeSuffix,
} from '../runtime/jobs/diagnostics.mjs';
import { processTable } from '../runtime/jobs/process-tree.mjs';
import { fileExistsRetry } from '../runtime/jobs/state-lock.mjs';
import {
  findJob,
  isJobAlive,
  liveJobStatus,
  loadState,
  lookupJob,
  refreshJobs,
  repoRoot,
  resolveJob,
} from '../runtime/jobs/store.mjs';
import { DEFAULT_CANCEL_GRACE_MS } from '../runtime/jobs/worker-shared.mjs';
import {
  cancelFlowDescendants,
  cancelJobTree,
  collectTransitiveDescendants,
  hasRunningDescendants,
  listRunningDescendants,
  terminateVerifiedWorker,
} from '../runtime/jobs/tree.mjs';

const SIGNAL_CANCEL_GRACE_MS = DEFAULT_CANCEL_GRACE_MS + 5_000;

function attachSignalCancel(jobId, getRoot) {
  const state = { triggered: false, signaledWorker: false, deadline: null };
  const onSignal = () => {
    if (state.triggered) {
      process.exit(JOB_EXIT_CODES.canceled);
    }
    state.triggered = true;
    try {
      const res = cancelJobTree(jobId, getRoot());
      if (res.ok && res.changed && res.job?.worker_started_at) {
        state.signaledWorker = true;
      }
    } catch {}
    state.deadline = Date.now() + SIGNAL_CANCEL_GRACE_MS;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return {
    state,
    detach() {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    },
  };
}

function maybeTerminateSignaled(sig, job, status) {
  if (!sig?.state.triggered || sig.state.signaledWorker || status !== 'running') return;
  if (!job.worker_started_at) return;
  terminateVerifiedWorker(job);
  sig.state.signaledWorker = true;
}

export async function waitForSingleJob(
  initialId,
  { root = repoRoot(), budget, cancelOnSignal = false, emitHeartbeat = false } = {}
) {
  let jobRoot = root;
  const findTarget = (lookupId) => {
    const found = lookupJob(lookupId, root, { includeHistorical: !cancelOnSignal });
    if (found) jobRoot = found.root;
    return found?.job || null;
  };
  let job = findTarget(initialId);
  if (!job) {
    die(
      initialId
        ? `no job "${initialId}" in this repository`
        : 'no cospan jobs recorded in this repository'
    );
  }
  const targetId = job.id;

  const sig = cancelOnSignal ? attachSignalCancel(targetId, () => jobRoot) : null;
  try {
    const pollMs = 200;
    const start = Date.now();
    let status = liveJobStatus(job);
    while (status === 'running') {
      const limit = sig?.state.deadline ?? start + budget;
      const remaining = limit - Date.now();
      if (remaining <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)));
      job = findTarget(targetId);
      if (!job) die('job record disappeared from state.json');
      status = liveJobStatus(job);
      maybeTerminateSignaled(sig, job, status);
    }
    renderJobResponse(job, { root: jobRoot });
    if (emitHeartbeat && status !== 'running') {
      await emitPassiveCodexHeartbeat(job);
    }
  } finally {
    sig?.detach();
  }
}

export async function cmdWait(opts) {
  const ids = collectUniqueWaitIds(opts);
  const timeout = opts.timeout || DEFAULT_WAIT_TIMEOUT;
  const budget = durationToMs(timeout);
  if (!Number.isFinite(budget) || budget < 0)
    die(`invalid --timeout "${timeout}" (examples: 100s, 20m)`);

  const jobRoot = repoRoot();
  if (ids.length > 1) {
    return waitForBatchJobs(ids, { root: jobRoot, budget });
  }
  return waitForSingleJob(ids[0] || null, {
    root: jobRoot,
    budget,
    emitHeartbeat: !opts.json,
  });
}

export function cmdObserve(opts) {
  const id = opts._[0] || opts.id || null;
  const { job, root } = resolveJob(id);
  renderJobResponse(job, { observeOnly: true, root });
}

export async function cmdResult(opts) {
  const root = repoRoot();
  const id = opts._[0] || opts.id || null;
  let jobRoot = root;
  let job = null;
  if (id) {
    const found = lookupJob(id, root);
    if (found) {
      job = { ...found.job, status: liveJobStatus(found.job) };
      jobRoot = found.root;
    }
  } else {
    const state = loadState(root);
    refreshJobs(state);
    job = [...(state.jobs || [])].reverse().find((j) => j.status !== 'running') || null;
  }
  if (!job)
    die(id ? `no job "${id}" in this repository` : 'no finished cospan jobs in this repository');
  if (job.status === 'running') {
    die(
      `job ${job.id} is still running — collect with \`cospan wait ${job.id}\` ` +
        `or peek with \`cospan observe ${job.id}\``
    );
  }
  if (!fileExistsRetry(job.result_file)) {
    die(
      (
        `job ${job.id} (${job.status}) has no stored result. Log: ${job.log_file}\n` +
        interactiveResumeLine(job)
      ).trimEnd()
    );
  }
  renderJobResponse(job, { root: jobRoot });
  if (!opts.json) await emitPassiveCodexHeartbeat(job);
  process.exitCode = job.status === 'attention' ? 5 : 0;
}

export async function cmdStatus(opts) {
  const root = repoRoot();
  const id = opts._[0] || opts.id || null;

  if (id) {
    const found = lookupJob(id, root);
    if (!found) die(`no job "${id}" in this repository`);
    const job = { ...found.job, status: liveJobStatus(found.job) };
    const command = humanResumeCommand(job);
    if (command) {
      job.resume_command = command;
      if (!opts.json) process.stderr.write(interactiveResumeLine(job));
    }
    process.stdout.write(JSON.stringify(job, null, 2) + '\n');
    if (!opts.json && job.status !== 'running') await emitPassiveCodexHeartbeat(job);
    process.exitCode = JOB_EXIT_CODES[job.status] ?? 1;
    return;
  }

  const state = loadState(root);
  refreshJobs(state);
  const jobs = state.jobs || [];

  if (!jobs.length) {
    process.stdout.write('No cospan jobs recorded in this repository.\n');
    return;
  }
  process.stdout.write('id | target | access | status | started | finished\n');
  for (const j of jobs.slice(-20)) {
    const access = (j.readonly ? 'readonly' : 'writable') + turnModeSuffix(j);
    const finished = j.finished_at || '-';
    process.stdout.write(
      `${j.id} | ${j.target} | ${access} | ${j.status} | ${j.started_at} | ${finished}\n`
    );
  }
}

async function waitForCancelTreeSettlement(id, targetRoot, rootChanged) {
  const deadline = Date.now() + 10000;
  let lastDescError = null;
  while (Date.now() < deadline) {
    const descRes = cancelFlowDescendants(id, targetRoot);
    if (descRes.failed.length > 0) {
      lastDescError = descRes.failed.map((e) => `${e.id}: ${e.error}`).join('; ');
    }
    const current = findJob(id, targetRoot);
    const status = liveJobStatus(current);
    const rootSettled = rootChanged
      ? status === 'canceled' && !isJobAlive(current)
      : status !== 'running';
    if (rootSettled && !hasRunningDescendants(id, targetRoot)) {
      if (descRes.failed.length) die(`Failed to cancel descendant job(s): ${lastDescError}`);
      return current;
    }
    if (rootChanged && status !== 'running' && status !== 'canceled') {
      die(
        `Cancellation requested, but job transitioned to ${status}; ` +
          `inspect \`cospan observe ${id}\`.`
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const { running } = listRunningDescendants(id, targetRoot);
  const remaining = running.map(({ job }) => job.id);
  if (lastDescError) die(`Failed to cancel descendant job(s): ${lastDescError}`);
  if (remaining.length > 0) {
    die(
      `Cancellation requested, but descendant job(s) still running: ${remaining.join(', ')}; ` +
        `inspect \`cospan observe ${id}\`.`
    );
  }
  die(
    'Cancellation requested, but worker has not published a terminal report yet; ' +
      `inspect \`cospan observe ${id}\`.`
  );
}

function cleanupUnverified(current, root) {
  // A worker can commit its marker before indexing state or publishing progress.
  const jobs = [current, ...collectTransitiveDescendants(current.id, root).map(({ job }) => job)];
  const unverified = jobs.some((job) => {
    if (job.native?.cleanup_warning) return true;
    if (job.result_file && readTerminalMetadata(job).native?.cleanup_warning) return true;
    return job.progress_file && readObservation(job).cleanup_verified === false;
  });
  return unverified || !processTable();
}

export async function cmdCancel(opts) {
  const id = opts._[0] || opts.id;
  if (!id) die('`cancel` requires a job id (see `cospan status`)');
  const found = lookupJob(id, repoRoot(), { includeHistorical: false });
  if (!found) die(`no job "${id}" in this repository`);
  const targetRoot = found.root;
  const res = cancelJobTree(id, targetRoot);
  if (!res.ok) die(res.error);

  const hasDesc = res.descendants.length > 0 || hasRunningDescendants(id, targetRoot);
  if (!res.changed && !hasDesc) {
    process.stdout.write(
      `Job ${id} is not running (status: ${res.status}).\n` + interactiveResumeLine(found.job)
    );
    return;
  }
  const current = await waitForCancelTreeSettlement(id, targetRoot, res.changed);
  if (cleanupUnverified(current, targetRoot)) {
    process.stderr.write(
      `cospan warning: cancellation recorded for job ${id}, ` +
        'but descendant cleanup is unverified.\n' +
        interactiveResumeLine(current)
    );
    return;
  }
  const note = res.changed
    ? `Canceled job ${id} (pid ${res.job.pid}).`
    : `Canceled running descendants of job ${id} (job status: ${res.status}).`;
  process.stdout.write(`${note}\n` + interactiveResumeLine(current));
}

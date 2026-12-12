import fs from 'node:fs';
import path from 'node:path';
import { die, JOB_EXIT_CODES } from './contract.mjs';
import { humanResumeCommand, writeSettledJobResponse } from './diagnostics.mjs';
import { resolveFamilyTrajectories } from './repo-family.mjs';
import {
  listBatchCaches,
  liveJobStatus,
  loadState,
  lookupJob,
  removeBatchCache,
  snapshotBatchJob,
  workspaceStateDir,
} from './store.mjs';
import { bytes, excerpt } from '../observation.mjs';
import { atomicJSON, readTextRetry } from './state-lock.mjs';

const BATCH_SUMMARY_MAX_BYTES = 8192;

const BATCH_EXIT_SEVERITY = {
  0: 0, // done
  5: 1, // attention
  4: 2, // canceled
  3: 3, // error / crashed
  1: 4, // unknown error
};

export function collectUniqueWaitIds(opts) {
  const raw = [];
  if (opts.id) raw.push(opts.id);
  if (Array.isArray(opts._)) raw.push(...opts._);
  const seen = new Set();
  const ids = [];
  for (const token of raw) {
    const id = String(token || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function computeBatchExitCode(statuses) {
  let worstCode = 0;
  let worstSeverity = -1;
  for (const status of statuses) {
    const code = JOB_EXIT_CODES[status] ?? 1;
    const severity = BATCH_EXIT_SEVERITY[code] ?? 4;
    if (severity > worstSeverity) {
      worstSeverity = severity;
      worstCode = code;
    }
  }
  return worstCode;
}

function readJsonSafe(filePath) {
  if (!filePath) return null;
  try {
    return JSON.parse(readTextRetry(filePath));
  } catch {
    return null;
  }
}

function computeElapsedSeconds(startedAt, endMs) {
  const startMs = Date.parse(startedAt || '');
  return Number.isFinite(startMs) ? Math.max(0, Math.round((endMs - startMs) / 1000)) : 0;
}

function summarizeBatchJob(job, status) {
  const command = humanResumeCommand(job);
  const base = {
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    status,
    started_at: job.started_at || null,
    ...(command ? { resume_command: command } : {}),
  };
  if (status === 'running') {
    const progress = readJsonSafe(job.progress_file);
    return {
      ...base,
      elapsed_seconds: computeElapsedSeconds(job.started_at, Date.now()),
      phase: progress?.phase || null,
      last_event_at: progress?.last_event_at || null,
    };
  }
  const final = readJsonSafe(job.result_file ? `${job.result_file}.status.json` : null);
  const finishedAt = job.finished_at || final?.finished_at || null;
  const endMs = Date.parse(finishedAt || '') || Date.now();
  return {
    ...base,
    finished_at: finishedAt,
    elapsed_seconds: computeElapsedSeconds(job.started_at, endMs),
  };
}

function trimIdListForBudget(out, key) {
  while (bytes(out) + 1 > BATCH_SUMMARY_MAX_BYTES && out[key].length > 0) {
    out[key].pop();
    out.truncated = true;
  }
}

export function boundBatchRunningSummary(summary) {
  const out = structuredClone(summary);
  if (bytes(out) + 1 <= BATCH_SUMMARY_MAX_BYTES) return out;

  out.truncated = true;
  if (Array.isArray(out.jobs)) {
    out.jobs = out.jobs.map((j) => ({
      job_id: excerpt(j.job_id || '', 128).text,
      target: excerpt(j.target || '', 32).text,
      status: j.status,
      ...(j.resume_command ? { resume_command: j.resume_command } : {}),
    }));
  }
  if (bytes(out) + 1 <= BATCH_SUMMARY_MAX_BYTES) return out;

  delete out.hint;
  if (Array.isArray(out.jobs)) {
    let omitted = 0;
    while (bytes(out) + 1 > BATCH_SUMMARY_MAX_BYTES && out.jobs.length > 0) {
      out.jobs.pop();
      omitted += 1;
      out.jobs_omitted = omitted;
    }
  }
  if (bytes(out) + 1 <= BATCH_SUMMARY_MAX_BYTES) return out;

  out.completed_count = out.completed_ids.length;
  out.pending_count = out.pending_ids.length;
  trimIdListForBudget(out, 'completed_ids');
  trimIdListForBudget(out, 'pending_ids');
  if (bytes(out) + 1 <= BATCH_SUMMARY_MAX_BYTES) return out;

  return {
    status: 'running',
    completed_ids: [],
    pending_ids: [],
    completed_count: out.completed_count,
    pending_count: out.pending_count,
    truncated: true,
  };
}

export function buildBatchRunningSummary(entries) {
  const completedIds = [];
  const pendingIds = [];
  const jobs = [];
  for (const { job, status } of entries) {
    if (status === 'running') pendingIds.push(job.id);
    else completedIds.push(job.id);
    jobs.push(summarizeBatchJob(job, status));
  }
  return boundBatchRunningSummary({
    status: 'running',
    observed_at: new Date().toISOString(),
    completed_ids: completedIds,
    pending_ids: pendingIds,
    jobs,
    hint:
      `Still waiting on ${pendingIds.length}/${entries.length} job(s). ` +
      'Re-run `cospan wait` with the same IDs (or `cospan observe <id>` for details).',
  });
}

function createBatchCache(ids) {
  const directories = new Map();
  const previous = new Map();
  const requested = new Set(ids);
  function retriesFor(trajDir) {
    if (previous.has(trajDir)) return previous.get(trajDir);
    const matches = [];
    for (const dir of listBatchCaches(trajDir).retries) {
      const saved = readJsonSafe(path.join(dir, 'ids.json'));
      if (
        Array.isArray(saved) &&
        saved.length === ids.length &&
        saved.every((id) => requested.has(id))
      ) {
        matches.push({ dir, ids: saved });
      }
    }
    previous.set(trajDir, matches);
    return matches;
  }

  function cacheFor(targetRoot) {
    if (!directories.has(targetRoot)) {
      const trajDir = workspaceStateDir(targetRoot);
      const dir = fs.mkdtempSync(path.join(trajDir, `wait-${process.pid}-`));
      directories.set(targetRoot, dir);
      atomicJSON(path.join(dir, 'ids.json'), ids);
      retriesFor(trajDir);
    }
    return directories.get(targetRoot);
  }

  function recover(id, root) {
    for (const entry of resolveFamilyTrajectories(root)) {
      if (!fs.existsSync(entry.trajectory_dir)) continue;
      for (const saved of retriesFor(entry.trajectory_dir)) {
        const job = readJsonSafe(path.join(saved.dir, `${saved.ids.indexOf(id)}.json`));
        if (job?.id === id) return { job, root: entry.workspace_root };
      }
    }
    return null;
  }

  function close(outcome) {
    for (const dir of directories.values()) {
      if (outcome === 'timeout') fs.writeFileSync(path.join(dir, 'retry'), '');
      else removeBatchCache(dir);
      if (!outcome) continue;
      const trajDir = path.dirname(dir);
      for (const saved of previous.get(trajDir) || []) removeBatchCache(saved.dir);
      if (outcome === 'timeout') listBatchCaches(trajDir);
    }
  }
  return { cacheFor, recover, close };
}

function readBatchEntries(ids, { rootsById, root, settled, cacheFor, recover }) {
  const stateByRoot = new Map();
  const jobsForRoot = (targetRoot) => {
    if (!stateByRoot.has(targetRoot)) stateByRoot.set(targetRoot, loadState(targetRoot).jobs || []);
    return stateByRoot.get(targetRoot);
  };
  return ids.map((id, index) => {
    if (settled.has(id)) return settled.get(id);
    const initial = !rootsById.has(id);
    const targetRoot = rootsById.get(id) ?? root;
    let file = path.join(cacheFor(targetRoot), String(index));
    let job = jobsForRoot(targetRoot).find((j) => j.id === id) || readJsonSafe(`${file}.json`);
    if (!job && initial) {
      const found = lookupJob(id, root) || recover(id, root);
      if (!found) die(`no job "${id}" in this repository`);
      rootsById.set(id, found.root);
      file = path.join(cacheFor(found.root), String(index));
      job = found.job;
    } else if (initial) {
      rootsById.set(id, targetRoot);
    }
    if (job?.id !== id) die(`job record "${id}" disappeared from state.json`);
    const status = liveJobStatus(job);
    if (status === 'crashed') {
      // Carry the inference into this wait and its next retry, but keep polling
      // state.json first so a later worker commit can supersede it.
      if (initial) atomicJSON(`${file}.json`, job);
    } else if (status !== 'running') {
      job = snapshotBatchJob(job, status, file);
      atomicJSON(`${file}.json`, job);
      settled.set(id, { id, job, status });
    }
    return { id, job, status };
  });
}

function writeSettledBatchDeliverables(entries) {
  let prevEndedWithNewline = true;
  for (let i = 0; i < entries.length; i++) {
    if (i > 0) {
      process.stdout.write(prevEndedWithNewline ? '\n---\n\n' : '\n\n---\n\n');
    }
    const { job, status } = entries[i];
    prevEndedWithNewline = writeSettledJobResponse(job, status);
  }
  process.exitCode = computeBatchExitCode(entries.map((e) => e.status));
}

// Leave application-owned signal handlers alone. For default CLI signals, release
// private links synchronously and restore the normal signal exit semantics.
function watchInterruption(close) {
  const clean = () => close();
  const handlers = new Map();
  process.once('exit', clean);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    if (process.listenerCount(signal)) continue;
    const handler = () => {
      try {
        clean();
      } finally {
        process.kill(process.pid, signal);
      }
    };
    handlers.set(signal, handler);
    process.once(signal, handler);
  }
  return () => {
    process.removeListener('exit', clean);
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
  };
}

export async function waitForBatchJobs(ids, { root, budget, pollMs = 200 }) {
  const cache = createBatchCache(ids);
  const detach = watchInterruption(cache.close);
  const batch = { root, ...cache, rootsById: new Map(), settled: new Map() };
  let outcome;
  const readActive = () => readBatchEntries(ids, batch);
  try {
    let entries = readActive();
    const start = Date.now();
    while (entries.some((e) => e.status === 'running') && Date.now() - start < budget) {
      await new Promise((r) => setTimeout(r, Math.min(pollMs, budget - (Date.now() - start))));
      entries = readActive();
    }

    entries = readActive();
    if (entries.some((e) => e.status === 'running')) {
      process.stdout.write(JSON.stringify(buildBatchRunningSummary(entries)) + '\n');
      process.exitCode = 2;
      outcome = 'timeout';
      return;
    }
    writeSettledBatchDeliverables(entries);
    outcome = 'delivered';
  } finally {
    detach();
    cache.close(outcome);
  }
}

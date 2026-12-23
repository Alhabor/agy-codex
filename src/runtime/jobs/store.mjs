import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { workspaceTrajectoryDir } from '../targets/config.mjs';
import { sh } from './envelope.mjs';
import { isProcessIdentityAlive, observedProcessIdentity } from './process-tree.mjs';
import { registerRepoTrajectory, resolveFamilyTrajectories } from './repo-family.mjs';
import {
  atomicJSON,
  fileExistsRetry,
  readTextRetry,
  replaceFile,
  withStateLock,
} from './state-lock.mjs';
import { die, MAX_RETAINED_JOBS, TERMINAL_STATUSES } from './contract.mjs';
import { appendJobHistory } from './history.mjs';

const BATCH_RETRY_TTL_MS = 60 * 60 * 1000;
const MAX_BATCH_RETRIES = 16;
const repoRootCache = new Map();

export function repoRoot(cwd = process.cwd()) {
  if (repoRootCache.has(cwd)) return repoRootCache.get(cwd);
  const r = sh('git', ['rev-parse', '--show-toplevel'], { cwd });
  const root = r.code === 0 && r.out ? path.normalize(r.out) : path.resolve(cwd);
  repoRootCache.set(cwd, root);
  return root;
}

/**
 * Out-of-workspace trajectory & state directory (`~/.cospan/trajectories/<slug>-<sha256_16>/`).
 * Keeps user repositories 100% clean while preserving state and raw delegation trajectories.
 */
export function workspaceStateDir(root = repoRoot()) {
  const dir = workspaceTrajectoryDir(root);
  const jobsDir = path.join(dir, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    for (const directory of [path.dirname(dir), dir, jobsDir]) {
      try {
        fs.chmodSync(directory, 0o700);
      } catch {}
    }
  }
  return dir;
}

function stateFilePath(root = repoRoot()) {
  return path.join(workspaceStateDir(root), 'state.json');
}

export function loadState(root = repoRoot()) {
  const file = stateFilePath(root);
  let raw;
  try {
    raw = readTextRetry(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return { jobs: [], sessions: {} };
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid cospan state file: ${file}`);
  }
  return parsed;
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function isJobAlive(job, { checkIdentity = true } = {}) {
  return isProcessIdentityAlive(job?.pid, job?.worker_identity, {
    checkIdentity,
    getProcessIdentity: observedProcessIdentity,
  });
}

function readFinalStatusMeta(job, { strict = false } = {}) {
  if (!job?.result_file) return null;
  try {
    return JSON.parse(readTextRetry(job.result_file + '.status.json'));
  } catch (error) {
    // A writer must not mistake an unreadable commit marker for an absent one.
    if (strict && error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}

export function committedJobStatus(job) {
  if (TERMINAL_STATUSES.has(job.status)) return job.status;
  const final = readFinalStatusMeta(job);
  return TERMINAL_STATUSES.has(final?.status) ? final.status : null;
}

export function liveJobStatus(job, options) {
  const committed = committedJobStatus(job);
  if (committed) return committed;
  if (isJobAlive(job, options)) return 'running';
  return !job.spec_file && fileExistsRetry(job.result_file) ? 'done' : 'crashed';
}

export function refreshJobs(state) {
  for (const job of state.jobs || []) job.status = liveJobStatus(job);
}

function unlinkFlowRosterArtifacts(old) {
  if (old.target !== 'flow' || !old.spec_file || !old.id) return;
  const jobsDir = path.dirname(old.spec_file);
  const prefix = `${old.id}-`;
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

export function unlinkJobArtifacts(old) {
  const artifacts = [
    old.spec_file,
    old.spec_file ? `${old.spec_file}.cancel` : null,
    old.events_file,
    old.progress_file,
    old.result_file,
    old.result_file ? `${old.result_file}.status.json` : null,
    old.spec_file ? old.spec_file.replace(/\.spec\.json$/u, '.trace.json') : null,
    old.log_file,
  ];
  for (const f of artifacts) {
    if (!f) continue;
    try {
      fs.unlinkSync(f);
    } catch {}
  }
  unlinkFlowRosterArtifacts(old);
}

function terminalCompletedMs(job) {
  const direct = Date.parse(job.finished_at || '');
  if (Number.isFinite(direct)) return direct;
  const final = readFinalStatusMeta(job);
  const fromStatus = Date.parse(final?.finished_at || '');
  if (Number.isFinite(fromStatus)) return fromStatus;
  const start = Date.parse(job.started_at || '');
  return Number.isFinite(start) ? start : 0;
}

function terminalCompletedSeq(job) {
  if (Number.isInteger(job.completed_seq)) return job.completed_seq;
  if (!TERMINAL_STATUSES.has(job.status) && readFinalStatusMeta(job)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return 0;
}

function pruneOldJobs(jobs, evicted) {
  if (!Array.isArray(jobs)) return [];
  if (jobs.length <= MAX_RETAINED_JOBS) return jobs;
  // Never launch PowerShell under state.lock. Conservatively retain a live
  // Windows PID without a completion marker until a subsequent prune.
  const options = { checkIdentity: process.platform !== 'win32' };
  const terminal = [];
  for (let i = 0; i < jobs.length; i++) {
    if (liveJobStatus(jobs[i], options) !== 'running') {
      terminal.push({
        job: jobs[i],
        idx: i,
        completedMs: terminalCompletedMs(jobs[i]),
        seq: terminalCompletedSeq(jobs[i]),
      });
    }
  }
  if (terminal.length <= MAX_RETAINED_JOBS) return jobs;
  terminal.sort((a, b) => a.completedMs - b.completedMs || a.seq - b.seq || a.idx - b.idx);
  for (const entry of terminal.slice(0, terminal.length - MAX_RETAINED_JOBS)) {
    evicted.push(entry.job);
  }
  const evictedIds = new Set(evicted.map((j) => j.id));
  return jobs.filter((j) => !evictedIds.has(j.id));
}

// Committed bodies are immutable. A hard link keeps the renderer working after
// retention unlinks the original, without buffering a whole batch in memory.
function cacheResult(file, destination) {
  if (!file || file === destination) return file;
  try {
    fs.linkSync(file, destination);
  } catch (error) {
    if (error.code === 'EEXIST') return destination;
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return fileExistsRetry(destination) ? destination : file;
    }
    // The waiter and pruner can race on filesystems without hard links.
    const tmp = `${destination}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, readTextRetry(file), { mode: 0o600 });
    replaceFile(tmp, destination);
  }
  return destination;
}

export function snapshotBatchJob(job, status, destination) {
  const final = readFinalStatusMeta(job);
  return {
    ...job,
    ...(final?.status === status ? terminalMetadata({ ...job, ...final }) : {}),
    status,
    result_file: cacheResult(job.result_file, destination),
  };
}

export function removeBatchCache(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

// A timeout hands the cache to a future CLI invocation. Only these handed-off
// directories count towards the limit. An active wait has no age limit.
export function listBatchCaches(trajDir) {
  const active = [];
  const retries = [];
  const cutoff = Date.now() - BATCH_RETRY_TTL_MS;
  for (const entry of fs.readdirSync(trajDir, { withFileTypes: true })) {
    const match = /^wait-(\d+)-[\w-]+$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    const dir = path.join(trajDir, entry.name);
    const alive = pidAlive(Number(match[1]));
    const retry = fs.statSync(path.join(dir, 'retry'), { throwIfNoEntry: false });
    if (!retry && alive) active.push(dir);
    else if (retry?.mtimeMs > cutoff) retries.push({ dir, at: retry.mtimeMs });
    else removeBatchCache(dir);
  }
  retries.sort((a, b) => b.at - a.at);
  for (const { dir } of retries.splice(MAX_BATCH_RETRIES)) removeBatchCache(dir);
  return { active, retries: retries.map(({ dir }) => dir) };
}

// A burst of completions can evict a job between polls. Stage those answers
// before the new index becomes visible, without deleting any original files.
function preserveBatchResults(trajDir, evicted) {
  if (!evicted.length) return;
  const byId = new Map(evicted.map((job) => [job.id, job]));
  const { active, retries } = listBatchCaches(trajDir);
  for (const dir of [...active, ...retries]) {
    try {
      const ids = JSON.parse(readTextRetry(path.join(dir, 'ids.json')));
      if (!Array.isArray(ids)) continue;
      for (const [index, id] of ids.entries()) {
        const job = byId.get(id);
        if (!job) continue;
        const file = path.join(dir, String(index));
        const saved = snapshotBatchJob(job, liveJobStatus(job), file);
        atomicJSON(`${file}.json`, saved);
      }
    } catch (error) {
      // A waiter can time out and remove its directory at any point.
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
}

export function updateTrajectoryState(trajDir, mutator) {
  fs.mkdirSync(path.join(trajDir, 'jobs'), { recursive: true });
  const lock = path.join(trajDir, 'state.lock');
  const file = path.join(trajDir, 'state.json');
  return withStateLock(lock, () => {
    let state = { jobs: [], sessions: {} };
    try {
      const parsed = JSON.parse(readTextRetry(file));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid cospan state file: ${file}`);
      }
      state = parsed;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    state.jobs ||= [];
    state.sessions ||= {};
    const result = mutator(state);
    const evicted = [];
    state.jobs = pruneOldJobs(state.jobs, evicted);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
    preserveBatchResults(trajDir, evicted);
    replaceFile(tmp, file);
    for (const old of evicted) unlinkJobArtifacts(old);
    return result;
  });
}

export function updateState(mutator, root = repoRoot()) {
  // Descendant cancellation can also reach an indexed worktree through a flow.
  // Reject a removed checkout before a mutator can write a cancellation marker.
  if (!fs.existsSync(root)) die(`Workspace no longer exists: ${root}`);
  const result = updateTrajectoryState(workspaceStateDir(root), mutator);
  try {
    registerRepoTrajectory(root);
  } catch {}
  return result;
}

export function makeJobId(target) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(2, 14);
  return `${target}-${stamp}-${randomUUID().slice(0, 6)}`;
}

export function loadTrajectoryJobs(trajDir, { strict = false } = {}) {
  const file = path.join(trajDir, 'state.json');
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readTextRetry(file));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.jobs)) {
      throw new Error(`Invalid state file structure: ${file}`);
    }
    return parsed.jobs;
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    if (strict) throw err;
    return [];
  }
}

export function lookupJob(id, root = repoRoot(), { includeHistorical = true } = {}) {
  const localJobs = loadState(root).jobs || [];
  if (!id) {
    const latest = localJobs.at(-1) || null;
    return latest ? { job: latest, root } : null;
  }
  const localJob = localJobs.find((j) => j.id === id);
  if (localJob) return { job: localJob, root };
  for (const entry of resolveFamilyTrajectories(root, { includeHistorical })) {
    if (entry.is_primary) continue;
    const siblingJob = loadTrajectoryJobs(entry.trajectory_dir).find((j) => j.id === id);
    if (siblingJob) return { job: siblingJob, root: entry.workspace_root };
  }
  return null;
}

export function resolveJob(id, root = repoRoot()) {
  const found = lookupJob(id, root);
  if (!found) {
    die(
      id
        ? `no job "${id}" recorded in this repository`
        : 'no cospan jobs recorded in this repository'
    );
  }
  return found;
}

export function findJob(id, root = repoRoot()) {
  return resolveJob(id, root).job;
}

export function updateJob(jobId, fields, root) {
  return updateState((state) => {
    const job = state.jobs.find((j) => j.id === jobId);
    if (job) Object.assign(job, typeof fields === 'function' ? fields(job) : fields);
    return job;
  }, root);
}

function terminalMetadata(job) {
  return {
    status: job.status,
    reason: job.reason || null,
    finished_at: job.finished_at,
    warnings: Boolean(job.warnings),
    ...(Number.isInteger(job.changed_files_count)
      ? { changed_files_count: job.changed_files_count }
      : {}),
    ...(job.native ? { native: job.native } : {}),
    ...(job.usage ? { usage: job.usage } : {}),
  };
}

function publishResult(current, bodyOrBuilder, fieldsOrBuilder) {
  const finishedAt = new Date().toISOString();
  const extra = typeof fieldsOrBuilder === 'function' ? fieldsOrBuilder(current) : fieldsOrBuilder;
  const preview = { ...current, ...extra, finished_at: finishedAt };
  const body = typeof bodyOrBuilder === 'function' ? bodyOrBuilder(preview) : bodyOrBuilder;

  const tmpResult = `${current.result_file}.tmp-${process.pid}`;
  fs.writeFileSync(tmpResult, body);
  replaceFile(tmpResult, current.result_file);

  // Publishing the marker commits the result even if indexing subsequently fails.
  atomicJSON(current.result_file + '.status.json', terminalMetadata(preview));
  return { ...extra, finished_at: finishedAt };
}

function indexResult(current, fields, root) {
  return updateState((state) => {
    const job = state.jobs.find((j) => j.id === current.id);
    if (job && TERMINAL_STATUSES.has(job.status)) return { job };
    // The first indexer owns the upgrade snapshot even if a later worker appends first.
    // Capture it before pruning, without touching the ledger under either lock.
    const history = state.history_started
      ? []
      : state.jobs.filter((entry) => TERMINAL_STATUSES.has(entry.status));
    state.history_started = true;
    if (job) {
      const seq = (Number.isInteger(state.completed_seq) ? state.completed_seq : 0) + 1;
      state.completed_seq = seq;
      Object.assign(job, fields, { completed_seq: seq });
    }
    const finished = job ?? { ...current, ...fields };
    history.push(finished);
    return { job: finished, history };
  }, root);
}

export function finishJob(jobId, bodyOrBuilder, fieldsOrBuilder, root) {
  const found = resolveJob(jobId, root);
  if (TERMINAL_STATUSES.has(found.job.status)) return found.job;

  // Serialize competing publishers independently of state.lock. Re-read after waiting
  // so a stale recovery attempt cannot replace another worker's committed answer.
  const { job, history } = withStateLock(`${found.job.result_file}.lock`, () => {
    const current = findJob(jobId, found.root);
    if (TERMINAL_STATUSES.has(current.status)) return { job: current };
    const final = readFinalStatusMeta(current, { strict: true });
    const fields = TERMINAL_STATUSES.has(final?.status)
      ? terminalMetadata(final)
      : publishResult(current, bodyOrBuilder, fieldsOrBuilder);
    return indexResult(current, fields, found.root);
  });
  if (history) appendJobHistory(found.root, history);
  return job;
}

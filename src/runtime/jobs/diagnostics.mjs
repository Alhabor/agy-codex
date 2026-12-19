import fs from 'node:fs';
import { boundSnapshot } from '../observation.mjs';
import { getDriver } from '../drivers/index.mjs';
import {
  DEFAULT_SEND_TIMEOUT,
  durationToMs,
  JOB_EXIT_CODES,
  MAX_BACKGROUND_MS,
  PERSISTENT_MAX_TIMEOUT_MS,
} from './contract.mjs';
import { findJob, liveJobStatus, repoRoot, resolveJob } from './store.mjs';
import { fileExistsRetry, readTextRetry } from './state-lock.mjs';

export const CRASH_SANDBOX_HINT =
  'The worker pid is not visible from this process. If the job was started from an ' +
  'unsandboxed/MCP context, rerun wait/status/result from the same context before ' +
  'treating it as crashed.';

export function isTimeoutReason(reason) {
  return reason === 'response_timeout' || reason === 'hard_timeout';
}

export function humanResumeCommand(job) {
  // A copied command may end up in a shell. Session IDs originate in harness output.
  if (!job.conversation_id || !/^[\w][\w.:@+-]*$/u.test(job.conversation_id)) return null;
  try {
    const driver = getDriver(job.target);
    return driver.humanResumeCommand?.(job.conversation_id, job.id) || null;
  } catch {
    return null;
  }
}

export function interactiveResumeLine(job) {
  const command = humanResumeCommand(job);
  return command ? `Take over interactively: ${command}\n` : '';
}

export function readTail(file, limit = 8192) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, limit));
    fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length));
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function computeSuggestedTimeout(job) {
  const previous = durationToMs(job.timeout) || durationToMs(DEFAULT_SEND_TIMEOUT);
  const ceiling = job.persistent_lane ? PERSISTENT_MAX_TIMEOUT_MS : MAX_BACKGROUND_MS;
  const next = Math.min(previous * 2, ceiling);
  if (job.persistent_lane && next % 3600000 === 0) {
    return { suggested: `${next / 3600000}h`, atCeiling: next <= previous };
  }
  const suggested =
    next % 60000 === 0 ? `${next / 60000}m` : next % 1000 === 0 ? `${next / 1000}s` : `${next}ms`;
  return { suggested, atCeiling: next <= previous };
}

function quoteFlowArgument(value) {
  const raw = String(value);
  if (/^[\w./:@+-]+$/u.test(raw)) return raw;
  return `'${raw.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''")}'`;
}

function storedFlowSpec(job) {
  if (!job.spec_file || Object.hasOwn(job, 'explicit_permissions')) return {};
  try {
    return JSON.parse(readTextRetry(job.spec_file)) || {};
  } catch {
    return {};
  }
}

function isLegacyFlowName(job) {
  // Older model-only records used the shorthand. Never dispatch a name as a subcommand.
  if (
    job.reason === 'step_timeout' ||
    job.spec_file ||
    job.flow_specifier ||
    job.permissions ||
    job.explicit_config_path ||
    Object.hasOwn(job, 'explicit_permissions')
  )
    return false;
  return (
    /^[a-zA-Z0-9_][\w-]*$/u.test(job.model || '') &&
    !['list', 'trace', 'spawn', 'run', 'start'].includes(job.model)
  );
}

export function formatFlowRerunCommand(job, timeout) {
  if (isLegacyFlowName(job)) {
    return `cospan flow ${job.model}${timeout ? ` --timeout ${timeout}` : ''} --prompt "..."`;
  }
  const spec = storedFlowSpec(job);
  const specifier = spec.flow_specifier || job.flow_specifier || spec.flow_name || job.model;
  const config = spec.explicit_config_path || job.explicit_config_path;
  // A null explicit permission delegates to config, even when the display default is unrestricted.
  const permissions = Object.hasOwn(spec, 'permissions')
    ? spec.permissions
    : Object.hasOwn(job, 'explicit_permissions')
      ? job.explicit_permissions
      : job.permissions;
  const args = ['cospan flow run'];
  if (permissions === 'restricted' || permissions === 'unrestricted') args.push(`--${permissions}`);
  if (config) args.push('--config', quoteFlowArgument(config));
  const budget = timeout || (job.reason === 'step_timeout' && (job.timeout || spec.timeout));
  if (budget) args.push('--timeout', quoteFlowArgument(budget));
  args.push('--prompt "..."', '--', quoteFlowArgument(specifier || '<flow-name>'));
  return args.join(' ');
}

function buildFlowRecoveryHint(job) {
  const base = {
    inspect: `git status --short; git diff; cospan flow trace ${job.id}`,
    continue: null,
    restart: null,
  };
  const step = job.native?.flow_step;
  if (job.reason === 'step_timeout' && step) {
    const { suggested, atCeiling } = computeSuggestedTimeout(step);
    return {
      ...base,
      inspect: `${base.inspect}; cospan result ${step.job_id}`,
      requires_user_confirmation: true,
      step_job_id: step.job_id,
      step_timeout: step.timeout,
      suggested_timeout: suggested,
      at_timeout_ceiling: atCeiling,
      rerun: formatFlowRerunCommand(job),
      note:
        `Flow step ${step.job_id} timed out after ${step.timeout}. ` +
        (atCeiling
          ? 'The step is at the timeout ceiling. Inspect its workload before rerunning.'
          : `Adjust that step's timeout in the flow definition (suggested: ${suggested}).`),
    };
  }
  if (isTimeoutReason(job.reason)) {
    const { suggested, atCeiling } = computeSuggestedTimeout(job);
    return {
      ...base,
      requires_user_confirmation: true,
      suggested_timeout: suggested,
      at_timeout_ceiling: atCeiling,
      rerun: formatFlowRerunCommand(job, suggested),
      note: atCeiling
        ? 'Flow timed out at the timeout ceiling. Inspect the flow trace before rerunning.'
        : `Flow timed out. Inspect the workspace and trace before retrying with ${suggested}.`,
    };
  }
  if (job.reason === 'blocked') {
    return {
      ...base,
      inspect: `cospan result ${job.id}; cospan flow trace ${job.id}`,
      rerun: formatFlowRerunCommand(job),
      note: 'Inspect the blocker report and resolve the blocker before rerunning the flow.',
    };
  }
  return { ...base, rerun: formatFlowRerunCommand(job) };
}

export function timeoutRecovery(job) {
  if (job.target === 'flow') return buildFlowRecoveryHint(job);
  const { suggested, atCeiling } = computeSuggestedTimeout(job);
  const hasConv = Boolean(job.conversation_id);
  const effort = job.persistent_lane ? ' --effort persistent' : '';
  return {
    inspect: recoveryInspection(job, 'git status --short; git diff; git diff --cached'),
    requires_user_confirmation: true,
    suggested_timeout: suggested,
    at_timeout_ceiling: atCeiling,
    continue: hasConv
      ? `cospan continue --id ${job.id}${effort} ` +
        `--timeout ${suggested} ` +
        '--prompt "Continue after inspecting partial workspace changes"'
      : null,
    restart: `cospan restart ${job.id} --timeout ${suggested}`,
    note:
      (hasConv
        ? `Ask the user whether to continue with a larger timeout (suggested: ${suggested}) ` +
          'or inspect the workspace first.'
        : 'No conversation ID is available yet. ' +
          'Inspect workspace changes and ask the user before restarting.') +
      (job.worktree ? ' ' + WORKTREE_RECOVERY_NOTE : ''),
  };
}

const WORKTREE_RECOVERY_NOTE =
  'Partial edits live in the Codex-managed Git worktree. Inspect it before continuing. ' +
  'Pass --worktree on continue only if you want a brand-new checkout. ' +
  'Restart replays the saved worktree setting.';

function recoveryInspection(job, fallback) {
  return job.worktree
    ? 'Inspect edits in the Codex-managed Git worktree before retrying.'
    : fallback;
}

function computeLogState(logBytes) {
  if (logBytes === null) return 'missing';
  return logBytes === 0 ? 'empty' : 'present';
}

function buildRecoveryHint(job) {
  if (job.target === 'flow') return buildFlowRecoveryHint(job);
  if (isTimeoutReason(job.reason)) return timeoutRecovery(job);
  return {
    inspect: recoveryInspection(job, 'git status --short; git diff'),
    continue: job.conversation_id
      ? `cospan continue --id ${job.id} ` +
        '--prompt "Continue after inspecting partial workspace changes"'
      : null,
    restart: `cospan restart ${job.id}`,
    ...(job.worktree ? { note: WORKTREE_RECOVERY_NOTE } : {}),
  };
}

function hasSpeedOverride(tier) {
  return tier === 'fast' || tier === 'standard';
}

export function serviceTierMetadata(tier) {
  return hasSpeedOverride(tier) ? { service_tier: tier } : {};
}

export function serviceTierTag(tier, separator = ' ') {
  return hasSpeedOverride(tier) ? `${separator}service_tier=${tier}` : '';
}

export function turnMetadata(job) {
  const command = humanResumeCommand(job);
  return {
    permissions: job.permissions,
    images: job.images,
    add_dirs: job.add_dirs,
    allow_network: job.allow_network,
    worktree: job.worktree,
    approve_for_me: job.approve_for_me,
    forked_from: job.forked_from,
    forked_from_conversation: job.forked_from_conversation,
    creative: job.creative,
    persistent_lane: job.persistent_lane,
    timeout: job.timeout,
    ...serviceTierMetadata(job.service_tier),
    ...(command ? { resume_command: command } : {}),
  };
}

export function turnModeSuffix(job) {
  return (
    (job.worktree ? ', worktree=managed' : '') +
    (job.approve_for_me ? ', approval=guardian' : '') +
    serviceTierTag(job.service_tier, ', ')
  );
}

export function diagnosticPacket(job) {
  let logBytes = null;
  try {
    logBytes = fs.statSync(job.log_file).size;
  } catch {}
  return {
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    ...turnMetadata(job),
    cwd: job.cwd || process.cwd(),
    status: liveJobStatus(job),
    started_at: job.started_at,
    worker_started_at: job.worker_started_at || null,
    finished_at: job.finished_at || null,
    pid: job.pid,
    target_pid: job.target_pid || null,
    log_bytes: logBytes,
    log_state: computeLogState(logBytes),
    result_exists: fileExistsRetry(job.result_file),
    log_file: job.log_file,
    events_file: job.events_file || null,
    conversation_id: job.conversation_id || null,
    model: job.model || null,
    effort: job.effort || null,
    ...(job.native ? { native: job.native } : {}),
    recovery: buildRecoveryHint(job),
  };
}

export function readObservation(job) {
  let snapshot = {
    recent_activities: [],
    latest_text: null,
    last_event_at: null,
    warnings: ['No activity record is available for this job yet.'],
  };
  try {
    snapshot = JSON.parse(readTextRetry(job.progress_file));
  } catch {}
  return boundSnapshot({
    ...snapshot,
    ...turnMetadata(job),
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    status: liveJobStatus(job),
    started_at: job.started_at,
    observed_at: new Date().toISOString(),
    elapsed_seconds: Math.max(0, Math.round((Date.now() - Date.parse(job.started_at)) / 1000)),
    details: {
      raw_output: job.events_file || null,
      diagnostics: job.log_file,
      result: job.result_file,
    },
  });
}

function defaultFailureReason(status) {
  if (status === 'crashed') return 'worker_crashed';
  if (status === 'canceled') return 'canceled';
  return 'job_error';
}

function nonDoneSummary(status, reason) {
  if (status === 'attention' && reason === 'blocked') {
    return 'Flow halted on a blocker; inspect the blocker report before rerunning.';
  }
  if (status === 'attention') {
    return 'Timeout with a resumable conversation; ask the user whether to continue.';
  }
  return `Job ${status}; inspect the retained report and diagnostics.`;
}

function attachNonDoneObservationFields(snapshot, job, final, status) {
  const reason = job.reason || final.reason || defaultFailureReason(status);
  const packet = diagnosticPacket({ ...job, ...final, reason });
  Object.assign(snapshot, {
    reason,
    summary: nonDoneSummary(status, reason),
    conversation_id: job.conversation_id || null,
    model: job.model || null,
    effort: job.effort || null,
    log_state: packet.log_state,
    log_bytes: packet.log_bytes,
    details: {
      diagnostics: job.log_file,
      raw_output: job.events_file || null,
      snapshot: job.progress_file || null,
    },
    recovery: packet.recovery,
  });
  if (status === 'crashed') snapshot.liveness_note = CRASH_SANDBOX_HINT;
}

export function readTerminalMetadata(job) {
  try {
    return JSON.parse(readTextRetry(job.result_file + '.status.json')) || {};
  } catch {
    return {};
  }
}

export function readTerminalObservation(job, status) {
  const final = readTerminalMetadata(job);
  const finishedAt = job.finished_at || final.finished_at || null;
  const native = final.native || job.native;
  const endMs = Date.parse(finishedAt) || Date.now();
  const snapshot = {
    job_id: job.id,
    target: job.target,
    ...turnMetadata(job),
    readonly: Boolean(job.readonly),
    status,
    started_at: job.started_at,
    finished_at: finishedAt,
    observed_at: new Date().toISOString(),
    elapsed_seconds: Math.max(0, Math.round((endMs - Date.parse(job.started_at)) / 1000)),
    result_file: job.result_file,
    result_available: fileExistsRetry(job.result_file),
    ...(native ? { native } : {}),
    collection: {
      command: `cospan result ${job.id}`,
      instruction:
        'Collect the existing wait session if one is pending; ' +
        'otherwise use `result` for the full output.',
    },
  };
  if (status !== 'done') {
    attachNonDoneObservationFields(snapshot, job, final, status);
  }
  return boundSnapshot(snapshot);
}

function writeStoredJobDeliverable(job, status, body) {
  const accessLabel = job.readonly ? 'readonly' : 'writable';
  const resumeCmd = humanResumeCommand(job);
  const takeover = interactiveResumeLine(job);
  process.stdout.write(
    `# Job ${job.id} (target=${job.target}, ${accessLabel}, status=${status}` +
      (job.conversation_id ? `, session=${job.conversation_id}` : '') +
      (job.forked_from ? `, forked_from=${job.forked_from}` : '') +
      turnModeSuffix(job) +
      `)\n` +
      (job.worktree
        ? 'Edits live in a Codex-managed Git worktree, separate from the main checkout.\n'
        : '') +
      (resumeCmd ? `<!-- interactive_resume: ${resumeCmd} -->\n` : '') +
      (body.includes(takeover) ? '' : takeover) +
      `\n`
  );
  process.stdout.write(body);
  return body.endsWith('\n');
}

function writeMissingResultDiagnostics(job, status) {
  process.stdout.write(
    `Job ${job.id} (${job.target}) finished with status ${status} and no stored result. ` +
      `Log: ${job.log_file}\n` +
      interactiveResumeLine(job)
  );
  process.stdout.write(JSON.stringify(diagnosticPacket(job), null, 2) + '\n');
  if (status === 'crashed') process.stdout.write(`\n${CRASH_SANDBOX_HINT}\n`);
}

export function writeSettledJobResponse(initialJob, status) {
  let job = initialJob;
  if (job.status === 'running') {
    job = { ...job, ...readTerminalMetadata(job) };
  }
  let body = null;
  if (job.result_file) {
    try {
      body = readTextRetry(job.result_file);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  let trailingNewline = true;
  if (body !== null) trailingNewline = writeStoredJobDeliverable(job, status, body);
  else writeMissingResultDiagnostics(job, status);
  if (status === 'done' && job.warnings) {
    process.stderr.write(
      `Job diagnostics (tail, up to 8192 bytes). Full log: ${job.log_file}\n` +
        `${readTail(job.log_file)}\n`
    );
  }
  return trailingNewline;
}

export function renderJobResponse(initial, { observeOnly = false, root = repoRoot() } = {}) {
  const resolved = resolveJob(initial.id, root);
  let job = resolved.job;
  const jobRoot = resolved.root;
  let status = liveJobStatus(job);
  if (status === 'running') {
    const snapshot = readObservation(job);
    job = findJob(job.id, jobRoot);
    status = liveJobStatus(job);
    if (status === 'running') {
      process.stdout.write(JSON.stringify(snapshot) + '\n');
      process.exitCode = 2;
      return;
    }
  }
  if (observeOnly) {
    process.stdout.write(JSON.stringify(readTerminalObservation(job, status)) + '\n');
    process.exitCode = JOB_EXIT_CODES[status] ?? 1;
    return;
  }
  writeSettledJobResponse(job, status);
  process.exitCode = JOB_EXIT_CODES[status] ?? 1;
}

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DRIVERS, getDriver } from '../runtime/drivers/index.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../runtime/targets/registry.mjs';
import {
  loadEffectiveConfig,
  resolveCodexDisableNotify,
  resolveEffectivePermissions,
} from '../runtime/targets/config.mjs';
import {
  DEFAULT_ASK_TIMEOUT,
  DEFAULT_PERSISTENT_TIMEOUT,
  die,
  durationToMs,
} from '../runtime/jobs/contract.mjs';
import {
  formatFlowRerunCommand,
  serviceTierTag,
  turnMetadata,
  turnModeSuffix,
} from '../runtime/jobs/diagnostics.mjs';
import {
  readTaskPrompt,
  resolveNativeOptions,
  resolveTurnAccess,
  validatePermissionsFlags,
  validateSendTimeout,
} from './args.mjs';
import { liveJobStatus, loadState, repoRoot, resolveJob } from '../runtime/jobs/store.mjs';
import { assertConversationIdle, launchDetachedJob } from '../runtime/jobs/worker.mjs';
import { processTable, stopExecution } from '../runtime/jobs/process-tree.mjs';
import { consumeCachedUpdateNotice, triggerBackgroundUpdateCheck } from './update-check.mjs';
import { waitForSingleJob } from './lifecycle.mjs';

const WAIT_TEARDOWN_GRACE_MS = 30_000;
const ASK_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const ASK_PIPE_DRAIN_MS = 500;
const ASK_TIMEOUT_GRACE_MS = 15_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function validateWaitFlags(opts) {
  if (opts.wait && opts.json) {
    die('cannot combine `--wait` and `--json`');
  }
}

function requestsPersistent(opts) {
  return opts.effort?.trim().toLowerCase() === 'persistent';
}

function dispatchDriver(target, opts) {
  // Some drivers accept arbitrary provider/model IDs without parsing the effort.
  if (requestsPersistent(opts) && String(target).toLowerCase() !== 'codex') {
    die(`--effort persistent is only supported for codex, not "${target}".`);
  }
  const driver = getDriver(target);
  if (opts.serviceTier !== undefined && driver.id !== 'codex') {
    die('--service-tier is only supported for codex.');
  }
  return driver;
}

function launchBudget(opts, target, prior, restart = false) {
  // Config defaults and inherited effort on a new turn never unlock the longer ceiling.
  const replay = restart && opts.effort === undefined && prior.persistent_lane === true;
  const persistentLane = target === 'codex' && (requestsPersistent(opts) || replay);
  let fallback = prior?.timeout;
  if (persistentLane && !replay) fallback = DEFAULT_PERSISTENT_TIMEOUT;
  if (!persistentLane && prior?.persistent_lane) fallback = undefined;
  return { timeout: validateSendTimeout(opts.timeout, fallback, persistentLane), persistentLane };
}

function launchDetail(record, detail) {
  const mode = turnModeSuffix(record);
  const budget = record.persistent_lane ? `, timeout=${record.timeout} (persistent lane)` : '';
  return detail + mode + budget;
}

function writeLaunchJson(record) {
  process.stdout.write(
    JSON.stringify({
      job_id: record.id,
      target: record.target,
      status: record.status,
      readonly: record.readonly,
      model: record.model,
      effort: record.effort,
      started_at: record.started_at,
      continued_from: record.continued_from,
      restarted_from: record.restarted_from,
      conversation_id: record.forked_from ? null : (record.conversation_id ?? undefined),
      ...turnMetadata(record),
    }) + '\n'
  );
}

async function waitForLaunchedJob(record, { root, detail }) {
  process.stderr.write(`[cospan] job ${record.id} started (${detail})\n`);
  // Keep the command alive past the worker's hard timeout so hard_timeout -> attention (exit 5)
  // finishes recording before the command exits (prevents Windows Job Object premature reaping).
  const budget = durationToMs(record.timeout) + WAIT_TEARDOWN_GRACE_MS;
  return waitForSingleJob(record.id, { root, budget, cancelOnSignal: true });
}

function maybeEmitUpdateNotice(config) {
  triggerBackgroundUpdateCheck({ config });
  const notice = consumeCachedUpdateNotice({ config });
  if (notice) process.stderr.write(`${notice}\n`);
}

export async function cmdSend(opts) {
  if (!opts.to) die('`send` requires `--to <agy|codex|claude|dsh|grok>`');
  validatePermissionsFlags(opts);
  validateWaitFlags(opts);
  const driver = dispatchDriver(opts.to, opts);
  const access = resolveTurnAccess(driver.id, opts);
  const native = resolveNativeOptions(driver, opts);
  const budget = launchBudget(opts, driver.id);
  const prompt = readTaskPrompt(opts);
  const root = repoRoot(process.cwd());
  const { config } = loadEffectiveConfig({ workspaceRoot: root, explicitConfigPath: opts.config });
  maybeEmitUpdateNotice(config);
  const record = launchDetachedJob({
    target: opts.to,
    prompt,
    ...access,
    explicitConfigPath: opts.config,
    raw: Boolean(opts.raw),
    creative: Boolean(opts.creative),
    ...native,
    model: opts.model,
    effort: opts.effort,
    serviceTier: opts.serviceTier,
    ...budget,
    cwd: process.cwd(),
  });

  const accessLabel = record.readonly ? 'readonly' : 'writable';
  const summary = launchDetail(
    record,
    `target=${record.target}, access=${accessLabel}, permissions=${record.permissions}, ` +
      `model=${record.model || 'default'}` +
      (record.effort ? `, effort=${record.effort}` : '')
  );

  if (opts.wait) {
    return waitForLaunchedJob(record, { root, detail: summary });
  }

  if (opts.json) return writeLaunchJson(record);

  process.stdout.write(
    `Job ${record.id} started (${summary}).\nCollect with: cospan wait ${record.id}\n`
  );
}

function destroyChildPipes(child) {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
}

function scheduleDeadline(delayMs, onExpire) {
  const deadlineMs = Date.now() + Math.max(0, delayMs);
  let timer = null;
  let canceled = false;
  const arm = () => {
    if (canceled) return;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      onExpire();
      return;
    }
    timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_DELAY_MS));
  };
  timer = setTimeout(arm, Math.min(Math.max(0, delayMs), MAX_TIMER_DELAY_MS));
  return () => {
    canceled = true;
    clearTimeout(timer);
  };
}

async function stopForegroundTree(child, killSignal, initialRows = null) {
  let rows = initialRows;
  const root = rows?.find((row) => row.pid === child.pid) || null;
  if (root) {
    await stopExecution(root, [], () => {
      const first = rows;
      rows = null;
      return first || processTable();
    });
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill(killSignal);
    } catch {}
    child.unref();
  }
}

function runForegroundChild(spawnCmd, { cwd, stdinText, driverId, timeout, timeoutMs }) {
  return new Promise((resolve) => {
    const hasStdin = stdinText !== null && stdinText !== undefined;
    let child;
    try {
      child = spawn(spawnCmd.cmd, spawnCmd.args, {
        cwd,
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
      });
    } catch (err) {
      resolve({ failure: { message: `failed to launch ${driverId}: ${err.message}`, code: 1 } });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let totalBytes = 0;
    let settled = false;
    let exitCode = null;
    let exitSignal = null;
    let stdinError = null;
    let stdinFinished = !hasStdin;
    let cancelExecTimer = () => {};
    let drainTimer = null;

    const cleanup = () => {
      cancelExecTimer();
      clearTimeout(drainTimer);
      process.removeListener('SIGTERM', onSigterm);
    };

    const fail = async (message, code = 1, { killSignal = 'SIGKILL' } = {}) => {
      if (settled) return;
      settled = true;
      cleanup();
      const alive = Boolean(
        killSignal && child.pid && child.exitCode === null && child.signalCode === null
      );
      const initialRows = alive ? processTable() : null;
      destroyChildPipes(child);
      if (alive) await stopForegroundTree(child, killSignal, initialRows);
      resolve({ failure: { message, code } });
    };

    const complete = (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: code,
        signal: signal ?? null,
        stdinError,
        stdinFinished: stdinFinished || Boolean(child.stdin?.writableFinished),
      });
    };

    const onSigterm = () => fail('ask interrupted by SIGTERM', 143, { killSignal: 'SIGTERM' });

    const onChunk = (chunks, chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > ASK_MAX_BUFFER_BYTES) {
        fail(`ask output exceeded maxBuffer (${ASK_MAX_BUFFER_BYTES} bytes)`);
        return;
      }
      chunks.push(chunk);
    };

    child.once('error', (err) => {
      fail(`failed to launch ${driverId}: ${err.message}`, 1, { killSignal: null });
    });

    child.once('exit', (code, signal) => {
      if (settled) return;
      exitCode = code;
      exitSignal = signal;
      cancelExecTimer();
      drainTimer = setTimeout(() => {
        if (settled) return;
        complete(exitCode, exitSignal);
        destroyChildPipes(child);
      }, ASK_PIPE_DRAIN_MS);
    });

    child.once('close', (code, signal) => {
      complete(code ?? exitCode, signal ?? exitSignal);
    });

    child.stdout.on('data', (chunk) => onChunk(stdoutChunks, chunk));
    child.stderr.on('data', (chunk) => onChunk(stderrChunks, chunk));
    child.stdout.on('error', (err) => fail(`ask stdout error: ${err.message}`));
    child.stderr.on('error', (err) => fail(`ask stderr error: ${err.message}`));

    if (hasStdin && child.stdin) {
      child.stdin.once('finish', () => {
        stdinFinished = true;
      });
      child.stdin.on('error', (err) => {
        stdinError ||= err;
      });
      child.stdin.end(stdinText, 'utf8');
    }

    process.on('SIGTERM', onSigterm);
    cancelExecTimer = scheduleDeadline(timeoutMs + ASK_TIMEOUT_GRACE_MS, () => {
      fail(`ask timed out after ${timeout}`);
    });
  });
}

async function executeForegroundAsk(driver, binary, inv, workspace, timeout, timeoutMs) {
  const spawnCmd = buildSpawnCommand(binary, inv.args);
  const res = await runForegroundChild(spawnCmd, {
    cwd: inv.cwd || workspace,
    stdinText: inv.stdinText,
    driverId: driver.id,
    timeout,
    timeoutMs,
  });
  if (res.failure) die(res.failure.message, res.failure.code);
  let parsed;
  try {
    parsed = driver.parseForegroundOutput({
      stdout: res.stdout,
      stderr: res.stderr,
      exitCode: res.exitCode,
      signal: res.signal,
    });
  } catch (err) {
    die(err.message);
  }
  if (res.stdinError || !res.stdinFinished) {
    const detail = res.stdinError
      ? res.stdinError.message
      : 'stdin did not finish writing before exit';
    die(`failed to write prompt to ${driver.id}: ${detail}`);
  }
  return parsed;
}

export async function cmdAsk(opts) {
  if (!opts.to) die('`ask` requires `--to <agy|codex|claude|dsh|grok>`');
  validatePermissionsFlags(opts);
  const driver = dispatchDriver(opts.to, opts);
  const native = resolveNativeOptions(driver, opts);
  const binary = resolveTargetBinary(driver.id);
  if (!binary) {
    const hint = driver.installHint || '';
    die(`target CLI "${driver.id}" is not installed or not found on PATH.\n${hint}`);
  }
  const prompt = readTaskPrompt(opts);
  const timeout = opts.timeout || DEFAULT_ASK_TIMEOUT;
  const timeoutMs = durationToMs(timeout);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) die(`invalid --timeout "${timeout}"`);

  const workspace = repoRoot(process.cwd());
  const { config } = loadEffectiveConfig({
    workspaceRoot: workspace,
    explicitConfigPath: opts.config,
  });
  const permissions = resolveEffectivePermissions(config, driver.id, { restricted: true });
  const resolvedCfg = driver.resolveConfig({
    kind: 'ask',
    model: opts.model,
    effort: opts.effort,
    config,
  });
  const inv = driver.buildInvocation({
    kind: 'ask',
    prompt,
    model: resolvedCfg.model,
    effort: resolvedCfg.effort,
    serviceTier: opts.serviceTier,
    timeout,
    workspace,
    readonly: true,
    images: native.images,
    permissions,
    disableNotify: driver.id === 'codex' && resolveCodexDisableNotify(config),
  });

  const t0 = Date.now();
  const parsed = await executeForegroundAsk(driver, binary, inv, workspace, timeout, timeoutMs);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  maybeEmitUpdateNotice(config);
  process.stderr.write(
    `[cospan] ask target=${driver.id} model=${resolvedCfg.model || 'default'}` +
      (resolvedCfg.effort ? ` effort=${resolvedCfg.effort}` : '') +
      serviceTierTag(opts.serviceTier) +
      ` permissions=${permissions} duration=${elapsed}s\n`
  );
  process.stdout.write((parsed.response || '').trimEnd() + '\n');
}

function resolveSessionSource(opts, root, command) {
  if (command === 'fork') {
    if (opts._.length || Boolean(opts.id) === Boolean(opts.last)) {
      die('`fork` requires exactly one of `--id <job-id>` or `--last`');
    }
    if (opts.to && !opts.last) die('`fork --to <target>` requires `--last`');
  }
  if (!opts.last) {
    const prevId = opts.id || opts._[0];
    if (!prevId) die(`\`${command}\` requires \`--id <job-id>\` or \`--last\``);
    return resolveJob(prevId, root);
  }
  const targetFilter = opts.to ? String(opts.to).toLowerCase() : null;
  const jobs = loadState(root).jobs || [];
  const prev = [...jobs]
    .reverse()
    .find(
      (j) =>
        liveJobStatus(j) !== 'running' &&
        j.conversation_id &&
        (targetFilter
          ? j.target === targetFilter
          : command !== 'fork' || DRIVERS[j.target]?.supportsFork === true)
    );
  if (!prev) {
    if (command === 'fork' && !targetFilter) {
      die('no finished fork-capable session found in this workspace. Start a Codex job first.');
    }
    die(
      opts.to
        ? `no previous resumable "${opts.to}" job found in this workspace`
        : 'no previous resumable cospan job found in this workspace'
    );
  }
  return { job: prev, root };
}

function resolveExistingJobCwd(job, fallbackRoot, explicitCwd = null) {
  const targetCwd = explicitCwd || job.cwd || fallbackRoot || process.cwd();
  if (!fs.existsSync(targetCwd)) {
    die(`recorded working directory "${targetCwd}" for job ${job.id} no longer exists`);
  }
  return targetCwd;
}

export async function cmdContinue(opts) {
  return dispatchFollowUp(opts, 'continue');
}

export async function cmdFork(opts) {
  return dispatchFollowUp(opts, 'fork');
}

function dispatchFollowUp(opts, command) {
  validatePermissionsFlags(opts);
  validateWaitFlags(opts);
  const fork = command === 'fork';
  const { job: prev, root: jobRoot } = resolveSessionSource(opts, repoRoot(), command);
  if (liveJobStatus(prev) === 'running') {
    const session = prev.conversation_id ? ` on conversation ${prev.conversation_id}` : '';
    die(`job ${prev.id} is still running${session} — wait for it or cancel it before ${command}`);
  }
  if (fork && prev.target === 'flow') {
    die('Cannot fork a flow. Select a finished Codex child job by ID.');
  }
  if (!prev.conversation_id) {
    die(
      `job ${prev.id} has no recorded session/conversation ID to ${command} ` +
        `(use \`restart ${prev.id}\` instead)`
    );
  }
  const driver = dispatchDriver(prev.target, opts);
  if (fork && driver.supportsFork !== true) {
    die(`Target "${prev.target}" does not support fork. Select a finished Codex job.`);
  }
  if (fork) assertConversationIdle(jobRoot, driver.id, prev.conversation_id);
  const targetCwd = resolveExistingJobCwd(prev, jobRoot);
  const access = resolveTurnAccess(driver.id, opts, prev);
  // Images are relative to the caller. A sibling job still runs in its own checkout.
  const native = resolveNativeOptions(driver, { ...opts, ...access }, process.cwd(), targetCwd);
  const budget = launchBudget(opts, prev.target, prev);
  const prompt = readTaskPrompt(opts);
  const { config } = loadEffectiveConfig({
    workspaceRoot: jobRoot,
    explicitConfigPath: opts.config,
  });
  maybeEmitUpdateNotice(config);
  const record = launchDetachedJob({
    target: prev.target,
    prompt,
    ...access,
    ...native,
    explicitConfigPath: opts.config,
    raw: Boolean(opts.raw ?? (!fork && prev.raw)),
    creative: Boolean(opts.creative),
    model: opts.model,
    effort: opts.effort,
    serviceTier: opts.serviceTier,
    prior: prev,
    ...budget,
    ...(fork
      ? { forkedFrom: prev.id, forkFromConversationId: prev.conversation_id }
      : { continuedFrom: prev.id, conversationId: prev.conversation_id }),
    cwd: targetCwd,
  });

  const detail = launchDetail(
    record,
    fork
      ? `forking ${prev.id} on ${record.target}, parent session=${prev.conversation_id}`
      : `continuing ${prev.id} on ${record.target}, session=${record.conversation_id}`
  );
  if (opts.wait) {
    return waitForLaunchedJob(record, { root: repoRoot(targetCwd), detail });
  }

  if (opts.json) return writeLaunchJson(record);

  process.stdout.write(
    `Job ${record.id} started (${detail}).\nCollect with: cospan wait ${record.id}\n`
  );
}

export async function cmdRestart(opts) {
  validatePermissionsFlags(opts);
  validateWaitFlags(opts);
  const prevId = opts._[0] || opts.id;
  if (!prevId) die('`restart` requires `<job-id>`');
  const root = repoRoot();
  const { job: prev, root: jobRoot } = resolveJob(prevId, root);
  if (prev.target === 'flow') {
    const rerun = formatFlowRerunCommand(prev);
    die(`cannot \`restart\` flow job ${prev.id}; rerun with \`${rerun}\``);
  }
  if (liveJobStatus(prev) === 'running') {
    die(`job ${prev.id} is still running — cancel it before restarting`);
  }
  if (!prev.spec_file || !fs.existsSync(prev.spec_file)) {
    die(`job ${prev.id} has no stored spec_file to restart`);
  }
  const spec = JSON.parse(fs.readFileSync(prev.spec_file, 'utf8'));
  if (spec.forked_from_conversation) {
    assertConversationIdle(jobRoot, spec.target, spec.forked_from_conversation);
  }
  const targetCwd = resolveExistingJobCwd(prev, jobRoot, spec.cwd);
  const approveForMe = spec.approve_for_me ?? prev.approve_for_me;
  const access = resolveTurnAccess(spec.target, { ...opts, approveForMe }, spec);
  const native = resolveNativeOptions(
    dispatchDriver(spec.target, opts),
    {
      ...access,
      images: spec.images ?? prev.images,
      addDirs: spec.add_dirs ?? prev.add_dirs,
      allowNetwork: spec.allow_network ?? prev.allow_network,
      worktree: spec.worktree ?? prev.worktree,
      approveForMe,
      unrestricted: opts.unrestricted,
    },
    targetCwd
  );
  const budget = launchBudget(opts, spec.target, spec, true);
  const record = launchDetachedJob({
    target: spec.target,
    prompt: spec.prompt,
    ...access,
    ...native,
    explicitConfigPath: opts.config,
    raw: spec.raw,
    creative: spec.creative,
    model: opts.model,
    effort: opts.effort ?? (budget.persistentLane ? 'persistent' : undefined),
    serviceTier: opts.serviceTier,
    prior: spec,
    ...budget,
    forkedFrom: spec.forked_from,
    forkFromConversationId: spec.forked_from_conversation,
    restartedFrom: prev.id,
    cwd: targetCwd,
  });
  if (opts.wait) {
    return waitForLaunchedJob(record, {
      root: repoRoot(targetCwd),
      detail: launchDetail(record, `restarted ${prev.id} on ${record.target}`),
    });
  }
  if (opts.json) return writeLaunchJson(record);
  process.stdout.write(
    `Restarted ${prev.id} as new job ${record.id} (${launchDetail(record, record.target)}).\n` +
      `Collect with: cospan wait ${record.id}\n`
  );
}

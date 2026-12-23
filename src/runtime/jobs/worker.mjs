import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import {
  computePorcelainDelta,
  FOOTER_DELTA_HEADER,
  FOOTER_WARNING_HEADER,
  gitBranch,
  gitPorcelain,
  wrapPrompt,
} from './envelope.mjs';
import { getDriver } from '../drivers/index.mjs';
import { runStreaming } from './stream-worker.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../targets/registry.mjs';
import {
  loadEffectiveConfig,
  resolveCodexDisableNotify,
  resolveEffectivePermissions,
  resolveJobModelAndEffort,
  workspaceTrajectoryDir,
} from '../targets/config.mjs';
import { die, durationToMs } from './contract.mjs';
import { serviceTierMetadata, serviceTierTag } from './diagnostics.mjs';
import { withStateLock } from './state-lock.mjs';
import {
  finishJob,
  liveJobStatus,
  loadState,
  makeJobId,
  repoRoot,
  updateJob,
  updateState,
  workspaceStateDir,
} from './store.mjs';
import {
  buildJobArtifactPaths,
  resolveJobAttribution,
  runWorkerLifecycle,
  spawnDetachedWorkerProcess,
  throwIfWorkerCanceled,
} from './worker-shared.mjs';

function buildInitialJobRecord(p) {
  return {
    id: p.id,
    target: p.driverId,
    ...p.baseMeta,
    status: 'running',
    pid: p.pid,
    worker_identity: null,
    started_at: new Date().toISOString(),
    conversation_id: p.conversationId,
    ...(p.continuedFrom ? { continued_from: p.continuedFrom } : {}),
    ...(p.restartedFrom ? { restarted_from: p.restartedFrom } : {}),
    ...p.paths,
  };
}

function resolveRequiredTargetBinary(driver) {
  const binary = resolveTargetBinary(driver.id);
  if (!binary) {
    const hint = driver.installHint || '';
    die(`target CLI "${driver.id}" is not installed or not found on PATH.\n${hint}`);
  }
  return binary;
}

export function assertConversationIdle(root, target, conversationId) {
  const running = loadState(root).jobs?.find(
    (job) =>
      job.target === target &&
      job.conversation_id === conversationId &&
      liveJobStatus(job) === 'running'
  );
  if (running) {
    die(`job ${running.id} is already running on ${target} conversation ${conversationId}`);
  }
}

export function launchDetachedJob(opts) {
  const driver = getDriver(opts.target);
  const root = repoRoot(opts.cwd);
  // Flow and roster defaults must never authorize bypass on a read-only Codex turn.
  if (driver.id === 'codex' && opts.readonly) opts = { ...opts, permissions: 'restricted' };
  // Check the source thread for both operations. Forks never register as its owner.
  const conversationId = opts.forkFromConversationId || opts.conversationId;
  if (!conversationId) return spawnAndRegisterJob(opts, driver, root);

  // A flow may override cwd, but the session must keep its original state and lock directory.
  const priorCwd = opts.prior?.cwd;
  if (priorCwd && workspaceTrajectoryDir(repoRoot(priorCwd)) !== workspaceTrajectoryDir(root)) {
    die(
      `cannot continue ${driver.id} conversation ${conversationId} in a different repository root`
    );
  }

  const dir = workspaceStateDir(root);
  // Serialize admission, not execution. updateState takes state.lock,
  // so release the read lock before spawning and keep only continue.lock across both.
  return withStateLock(path.join(dir, 'continue.lock'), () => {
    withStateLock(path.join(dir, 'state.lock'), () =>
      assertConversationIdle(root, driver.id, conversationId)
    );
    return spawnAndRegisterJob(opts, driver, root);
  });
}

function workerEnvironment(opts, driver, cwd) {
  const { env } = opts;
  if (driver.id !== 'codex') return { targetEnv: env };
  const effectiveEnv = env ? { ...process.env, ...env } : process.env;
  const home = opts.codexHome || effectiveEnv.CODEX_HOME;
  const codexHome = home ? path.resolve(cwd, home) : undefined;
  const targetEnv = { ...env };
  if (codexHome) targetEnv.CODEX_HOME = codexHome;
  let credentials;
  for (const key of ['CODEX_API_KEY', 'OPENAI_API_KEY']) {
    if (!Object.hasOwn(targetEnv, key)) continue;
    credentials ??= {};
    credentials[key] = targetEnv[key];
    delete targetEnv[key];
  }
  return {
    codexHome,
    effectiveEnv,
    credentials,
    targetEnv: Object.keys(targetEnv).length ? targetEnv : null,
  };
}

// The detached worker inherits process.env synchronously. Pass key overrides only at spawn
// so neither the serialized job specification nor subsequent jobs retain credentials.
function spawnWorker(id, cwd, logFile, credentials) {
  const previous = process.env;
  try {
    if (credentials) process.env = { ...previous, ...credentials };
    return spawnDetachedWorkerProcess(id, cwd, logFile);
  } finally {
    if (credentials) process.env = previous;
  }
}

function spawnAndRegisterJob(opts, driver, root) {
  const {
    prompt,
    readonly,
    permissions = null,
    explicitConfigPath = null,
    raw,
    model,
    effort,
    timeout,
    prior = null,
    conversationId = null,
    continuedFrom = null,
    restartedFrom = null,
    callerHost,
    callerSessionId,
    flowMeta,
    cwd = process.cwd(),
  } = opts;
  const binary = resolveRequiredTargetBinary(driver);
  const { codexHome, effectiveEnv, targetEnv, credentials } = workerEnvironment(opts, driver, cwd);
  const { config } = loadEffectiveConfig({
    workspaceRoot: root,
    explicitConfigPath,
    codexHome,
    env: effectiveEnv,
  });
  const effectivePermissions = permissions || resolveEffectivePermissions(config, driver.id);
  const resolvedCfg = resolveJobModelAndEffort({ driver, model, effort, config, prior, codexHome });
  if (opts.persistentLane && (driver.id !== 'codex' || resolvedCfg.effort !== 'persistent')) {
    die('The persistent timeout lane requires a Codex model supporting --effort persistent.');
  }
  const id = makeJobId(driver.id);
  const paths = buildJobArtifactPaths(path.join(workspaceStateDir(root), 'jobs'), id);

  const baseMeta = {
    readonly: Boolean(readonly),
    permissions: effectivePermissions,
    ...(driver.id === 'codex' ? { disable_notify: resolveCodexDisableNotify(config) } : {}),
    raw: Boolean(raw),
    images: opts.images ?? [],
    add_dirs: opts.addDirs ?? [],
    allow_network: opts.allowNetwork === true,
    worktree: opts.worktree === true,
    approve_for_me: opts.approveForMe === true,
    ...(opts.forkFromConversationId
      ? {
          forked_from: opts.forkedFrom,
          forked_from_conversation: opts.forkFromConversationId,
        }
      : {}),
    creative: opts.creative === true,
    persistent_lane: opts.persistentLane === true,
    model: resolvedCfg.model,
    effort: resolvedCfg.effort,
    ...serviceTierMetadata(opts.serviceTier),
    model_inherit: resolvedCfg.model === null,
    effort_inherit: driver.id !== 'agy' && resolvedCfg.effort === null,
    timeout,
    cwd,
    ...resolveJobAttribution(callerHost, callerSessionId, flowMeta),
  };
  const spec = {
    id,
    target: driver.id,
    binary,
    prompt,
    ...baseMeta,
    conversation_id: conversationId,
    continued_from: continuedFrom,
    restarted_from: restartedFrom,
    ...(targetEnv ? { env: targetEnv } : {}),
    root,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(paths.spec_file, JSON.stringify(spec, null, 2) + '\n');

  const child = spawnWorker(id, cwd, paths.log_file, credentials);
  const record = buildInitialJobRecord({
    id,
    driverId: driver.id,
    baseMeta,
    pid: child.pid,
    conversationId,
    continuedFrom,
    restartedFrom,
    paths,
  });

  updateState((state) => {
    state.jobs.push(record);
  }, root);

  return record;
}

async function workspaceDelta(before, probeGit, native) {
  if (typeof before !== 'string') return before;
  const after = await probeGit((cwd) => gitPorcelain(cwd, { expectWorktree: true }), native);
  return after === null ? null : computePorcelainDelta(before, after);
}

function appendWorkspaceDeltaReport(baseDeliverable, spec, delta, initialWarnings) {
  let deliverable = baseDeliverable;
  let hasWarnings = initialWarnings;
  if (delta === undefined) return { deliverable, hasWarnings };
  if (delta === null) {
    hasWarnings = true;
    if (!spec.raw || spec.readonly) {
      deliverable +=
        `\n\n---\n${FOOTER_WARNING_HEADER} git status failed. ` +
        'Workspace changes could not be verified. See the worker log for details.';
    }
  } else if (spec.readonly && delta.length > 0) {
    hasWarnings = true;
    deliverable +=
      `\n\n---\n${FOOTER_WARNING_HEADER} Job ran with --readonly. Working-tree changes may ` +
      'reflect an unexpected write or concurrent edits by another session or worker sharing ' +
      'this checkout. Use --worktree or separate checkouts for parallel edits.\n' +
      delta.map((d) => `- ${d}`).join('\n');
  } else if (!spec.readonly && !spec.raw && delta.length > 0) {
    deliverable +=
      `\n\n---\n${FOOTER_DELTA_HEADER}\n` +
      delta
        .slice(0, 50)
        .map((d) => `- ${d}`)
        .join('\n') +
      (delta.length > 50 ? `\n- ... (${delta.length - 50} more)` : '');
  }
  return { deliverable, hasWarnings };
}

function finalizeCompletedWorkerJob({
  jobId,
  spec,
  driver,
  started,
  delta,
  runResult,
  root,
  signal,
}) {
  const { deliverable, hasWarnings } = appendWorkspaceDeltaReport(
    (runResult.payload?.response || '').trimEnd(),
    spec,
    delta,
    Boolean(runResult.observationWarnings?.length)
  );
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  const effortTag = spec.effort ? ` effort=${spec.effort}` : '';
  const permTag = spec.permissions || 'unrestricted';
  const sessionTag = runResult.payload?.conversation_id || 'none';
  process.stderr.write(
    `[cospan] target=${driver.id} model=${spec.model || 'default'}${effortTag}` +
      serviceTierTag(spec.service_tier) +
      ` permissions=${permTag} duration=${elapsed}s session=${sessionTag}\n`
  );

  const job = finishJob(
    jobId,
    deliverable + '\n',
    (current) => {
      throwIfWorkerCanceled(signal, current, runResult.native);
      const parent = spec.forked_from_conversation;
      const child = current.conversation_id?.trim();
      if (parent && (!child || child === parent)) {
        throw Object.assign(
          new Error(
            'Codex fork did not yield a distinct child session ID. ' +
              'The parent session cannot be used to resume this branch.'
          ),
          {
            reason: 'invalid_fork_session',
            native: runResult.native,
            usage: runResult.payload?.usage,
            deliverable,
          }
        );
      }
      return {
        status: 'done',
        warnings: Boolean(current.warnings || hasWarnings),
        native: runResult.native,
        ...(!spec.readonly && !spec.worktree && Array.isArray(delta)
          ? { changed_files_count: delta.length }
          : {}),
        ...(runResult.payload?.usage ? { usage: runResult.payload.usage } : {}),
      };
    },
    root
  );
  if (job.status === 'done' && !job.warnings && job.progress_file) {
    try {
      fs.unlinkSync(job.progress_file);
    } catch {}
  }
}

function rememberWorkerSession(jobId, driverId, convId, root) {
  updateState((state) => {
    const j = state.jobs.find((x) => x.id === jobId);
    if (j) j.conversation_id = convId;
    state.sessions[jobId] = {
      target: driverId,
      conversation_id: convId,
      updated_at: new Date().toISOString(),
    };
  }, root);
}

function sessionRecorder(jobId, spec, root) {
  let saved = null;
  return (id) => {
    const next = typeof id === 'string' ? id.trim() : '';
    // Never advertise a parent's ID as a child, even briefly. Defer failure until
    // completion so any assistant response and native diagnostics are preserved.
    if (!next || next === saved || next === spec.forked_from_conversation) return;
    rememberWorkerSession(jobId, spec.target, next, root);
    saved = next;
  };
}

function buildWorkerTargetEnv(spec) {
  const flowEnv = spec.flow_id
    ? { COSPAN_FLOW_ID: spec.flow_id, COSPAN_PARENT_JOB_ID: spec.id }
    : null;
  if (!flowEnv && !spec.env) return process.env;
  return { ...process.env, ...flowEnv, ...spec.env };
}

export async function cmdWorker(jobId) {
  const started = Date.now();
  await runWorkerLifecycle(jobId, {
    async run({ job, spec, root, signal }) {
      const driver = getDriver(spec.target);
      const probeGit = async (probe, native) => {
        const result = probe(spec.cwd);
        // A signal queued during spawnSync needs a poll phase. The first immediate may
        // still run in the current turn, so wait for the next turn before continuing.
        await setImmediate();
        await setImmediate();
        throwIfWorkerCanceled(signal, job, native);
        return result;
      };
      // Codex selects its own worktree after launch. Never attribute source-checkout
      // changes from a concurrent turn to that managed worktree.
      const beforePorcelain = spec.worktree ? undefined : await probeGit(gitPorcelain);
      const needsBranch = !spec.raw && !spec.creative && !spec.conversation_id;
      const wrappedPrompt = wrapPrompt({
        prompt: spec.prompt,
        cwd: spec.cwd,
        branch: needsBranch && beforePorcelain !== undefined ? await probeGit(gitBranch) : 'none',
        readonly: spec.readonly,
        preExistingPorcelain: beforePorcelain,
        isContinuation: Boolean(spec.conversation_id),
        isFork: Boolean(spec.forked_from_conversation),
        worktree: spec.worktree,
        raw: spec.raw,
        creative: spec.creative,
      });
      const inv = driver.buildInvocation({
        kind: 'send',
        prompt: wrappedPrompt,
        model: spec.model,
        effort: spec.effort,
        serviceTier: spec.service_tier,
        timeout: spec.timeout,
        workspace: spec.root,
        readonly: spec.readonly,
        permissions: spec.permissions || 'unrestricted',
        conversationId: spec.conversation_id,
        forkFromConversationId: spec.forked_from_conversation,
        worktree: spec.worktree,
        approveForMe: spec.approve_for_me,
        images: spec.images,
        addDirs: spec.add_dirs,
        allowNetwork: spec.allow_network,
        disableNotify: Boolean(spec.disable_notify),
      });
      const spawnCmd = buildSpawnCommand(spec.binary, inv.args);
      const rememberSession = sessionRecorder(jobId, spec, root);

      const runResult = await runStreaming({
        driver,
        binary: spawnCmd.cmd,
        args: spawnCmd.args,
        windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
        stdinText: inv.stdinText,
        cwd: inv.cwd || spec.cwd,
        env: buildWorkerTargetEnv(spec),
        job,
        budget: durationToMs(spec.timeout),
        signal,
        update: (fields) => updateJob(jobId, fields, root),
        conversation: rememberSession,
      });
      if (runResult.payload?.conversation_id) rememberSession(runResult.payload.conversation_id);
      throwIfWorkerCanceled(signal, job, runResult.native);
      finalizeCompletedWorkerJob({
        jobId,
        spec,
        driver,
        started,
        delta: await workspaceDelta(beforePorcelain, probeGit, runResult.native),
        runResult,
        root,
        signal,
      });
    },
  });
}

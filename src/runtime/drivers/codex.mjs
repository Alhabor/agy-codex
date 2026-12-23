import { createActivityTracker, excerpt } from '../observation.mjs';
import {
  createSessionCapturer,
  resolveDriverModelAndEffort,
  replayForegroundNdjson,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

function cleanCodexStderr(stderr) {
  return String(stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l && !l.startsWith('WARNING: proceeding, even though we could not update PATH:'))
    .join('\n');
}

export function resolveCodexModelAndEffort(options = {}) {
  return resolveDriverModelAndEffort({
    ...options,
    targetId: 'codex',
    defaultSendModel: 'gpt-6.2-sol',
    defaultSendEffort: 'high',
    defaultAskEffort: 'low',
  });
}

function mapItemStatus(rawStatus, eventType) {
  if (['failed', 'declined', 'errored', 'error'].includes(rawStatus)) return 'error';
  if (rawStatus === 'completed' || eventType === 'item.completed') return 'done';
  return 'running';
}

function projectFileChangeItem(item, key, status, tracker) {
  const changes = Array.isArray(item.changes) ? item.changes : null;
  const paths = changes ? changes.map((c) => c.path).filter(Boolean) : [];
  const summary = changes
    ? changes.map((c) => `${c.kind || 'edit'} ${c.path}`).join(', ')
    : 'patch';
  tracker.upsertActivity({
    key,
    tool: 'file_change',
    status,
    input: summary,
    output: status === 'error' ? (item.error?.message ?? item.error ?? item.message) : undefined,
    touchedFiles: paths,
  });
}

const ITEM_PROJECTORS = {
  agent_message(item, key, status, ctx) {
    if (typeof item.text === 'string') {
      ctx.outcome.setCandidateReply(item.text);
      ctx.tracker.updateText({ key, text: item.text, delta: false, status });
    }
  },
  command_execution(item, key, status, ctx) {
    const fallbackOut = item.exit_code != null ? `exit ${item.exit_code}` : undefined;
    ctx.tracker.upsertActivity({
      key,
      tool: 'command_execution',
      status: Number.isInteger(item.exit_code) && item.exit_code !== 0 ? 'error' : status,
      input: item.command,
      output: item.aggregated_output || fallbackOut,
    });
  },
  file_change(item, key, status, ctx) {
    projectFileChangeItem(item, key, status, ctx.tracker);
  },
  mcp_tool_call(item, key, status, ctx) {
    const toolLabel =
      item.server && item.tool ? `mcp:${item.server}/${item.tool}` : 'mcp_tool_call';
    ctx.tracker.upsertActivity({
      key,
      tool: toolLabel,
      status,
      input: item.arguments,
      output: item.error || item.result,
    });
  },
  web_search(item, key, status, ctx) {
    ctx.tracker.upsertActivity({ key, tool: 'web_search', status, input: item.query });
  },
  collab_tool_call(item, key, status, ctx) {
    ctx.tracker.upsertActivity({
      key,
      tool: `collab:${item.tool || 'call'}`,
      status,
      input: item.prompt,
    });
  },
  error(item, _key, _status, ctx) {
    if (!item.message) return;
    const bounded = excerpt(item.message, 256).text;
    if (ctx.itemErrors.length < 3) ctx.itemErrors.push({ message: bounded });
    ctx.tracker.warn(bounded);
  },
};

function sessionCommand({ kind, conversationId, forkFromConversationId, readonly, permissions }) {
  if (kind !== 'ask' && readonly && permissions === 'unrestricted') {
    throw new Error('Codex cannot combine --readonly with --unrestricted.');
  }
  if (forkFromConversationId) {
    if (kind === 'ask' || conversationId) {
      throw new Error('A Codex fork cannot also ask or resume a conversation.');
    }
    return 'fork';
  }
  return kind !== 'ask' && conversationId ? 'resume' : null;
}

function validateGrants({
  kind = 'send',
  command,
  isAsk,
  addDirs,
  allowNetwork,
  readonly,
  worktree,
  approveForMe,
  permissions,
}) {
  if (command && addDirs.length) {
    throw new Error(
      `codex exec ${command} does not support --add-dir. Start a new cospan send instead.`
    );
  }
  if (approveForMe && (command || kind !== 'send')) {
    throw new Error('--approve-for-me is supported only on an initial cospan send to Codex.');
  }
  if (approveForMe && (readonly || permissions === 'unrestricted')) {
    throw new Error('--approve-for-me cannot be combined with --readonly or --unrestricted.');
  }
  if (worktree && (isAsk || readonly)) {
    throw new Error(
      '--worktree requires writable access and cannot be used with ask or --readonly.'
    );
  }
  const writableGrant = allowNetwork === true || addDirs.length > 0;
  if (isAsk && writableGrant) {
    throw new Error('ask is read-only. Use cospan send for --allow-network or --add-dir.');
  }
  if (readonly && writableGrant) {
    throw new Error('--readonly cannot be combined with --allow-network or --add-dir');
  }
}

function buildPermissionFlags({
  command,
  permissions = command === 'fork' ? 'restricted' : 'unrestricted',
  readonly,
  allowNetwork,
  isAsk,
  approveForMe,
}) {
  const network =
    allowNetwork === true ? ['-c', 'sandbox_workspace_write.network_access=true'] : [];
  // Guardian selects workspace-write itself. An approval_policy override would disable it.
  if (approveForMe) return ['--approve-for-me', ...network];
  if (!isAsk && permissions !== 'restricted') {
    return ['--dangerously-bypass-approvals-and-sandbox'];
  }
  // Both resume and fork accept only config overrides for the sandbox, never -s.
  const mode = readonly || isAsk ? 'read-only' : 'workspace-write';
  const flags = command ? ['-c', `sandbox_mode="${mode}"`] : ['-s', mode];
  return [...flags, '-c', 'approval_policy="never"', ...network];
}

function serviceTierArgs(tier) {
  if (tier === undefined || tier === 'inherit') return [];
  if (tier === 'fast') return ['-c', 'service_tier="fast"'];
  if (tier === 'standard') return ['-c', 'service_tier="default"'];
  throw new Error('Unsupported Codex service tier');
}

export const codexDriver = {
  id: 'codex',
  displayName: 'OpenAI Codex CLI',
  supportsImages: true,
  supportsAddDir: true,
  supportsAllowNetwork: true,
  supportsFork: true,
  supportsWorktree: true,
  supportsApproveForMe: true,
  installHint:
    'Codex CLI was not found. Install `@openai/codex` or Codex.app ' +
    'and verify with `codex --version`.',

  humanResumeCommand(conversationId) {
    return conversationId ? `codex resume ${conversationId}` : null;
  },

  resolveConfig({ kind = 'send', model, effort, config, codexHome } = {}) {
    return resolveCodexModelAndEffort({ kind, model, effort, config, codexHome });
  },

  buildInvocation(options) {
    const {
      prompt,
      model,
      effort = 'high',
      workspace,
      images = [],
      addDirs = [],
      disableNotify,
      worktree,
      conversationId,
      forkFromConversationId,
    } = options;
    const isAsk = options.kind === 'ask';
    const command = sessionCommand(options);
    const grants = { ...options, isAsk, command, addDirs };
    validateGrants(grants);
    const permFlags = buildPermissionFlags(grants);
    const args = [
      'exec',
      ...(command ? [command] : []),
      ...(worktree ? ['--worktree'] : []),
      ...addDirs.flatMap((dir) => ['--add-dir', dir]),
      // --image is variadic on exec. Always terminate the last pair with --json.
      ...images.flatMap((file) => ['--image', file]),
      '--json',
      ...(isAsk ? ['--ephemeral'] : []),
      ...(command ? [] : ['-C', workspace]),
      '--skip-git-repo-check',
      ...permFlags,
      ...(model ? ['-m', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
      ...serviceTierArgs(options.serviceTier),
      ...(disableNotify ? ['-c', 'notify=[]'] : []),
      ...(command ? [forkFromConversationId || conversationId] : []),
      '-',
    ];
    return { args, stdinText: prompt, cwd: workspace };
  },

  parseForegroundOutput(options) {
    return replayForegroundNdjson({
      ...options,
      driver: codexDriver,
      cleanStderr: cleanCodexStderr,
    });
  },

  createStreamSession({ onConversation } = {}) {
    const tracker = createActivityTracker();
    const session = createSessionCapturer(onConversation);
    const outcome = createStreamOutcome({
      target: 'codex',
      displayName: 'Codex',
      tracker,
      defaultFailureMessage: 'Codex turn failed.',
    });
    const itemErrors = [];
    const projCtx = { tracker, itemErrors, outcome };

    const dispatchItemEvent = (type, item) => {
      if (type !== 'item.started' && type !== 'item.updated' && type !== 'item.completed') return;
      const projector = item && typeof item === 'object' ? ITEM_PROJECTORS[item.type] : null;
      if (projector) {
        projector(
          item,
          `${session.id || 'thread'}:${item.id || 'item'}`,
          mapItemStatus(item.status, type),
          projCtx
        );
      }
    };

    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr: outcome.noteStderr,
      acceptEvent(event) {
        tracker.touch();
        const type = event?.type;
        if (type === 'thread.started') {
          session.capture(event.thread_id);
          return false;
        }
        if (type === 'turn.started') {
          outcome.resetCompletion();
          return false;
        }
        if (type === 'turn.completed') {
          outcome.confirmCompletion({ usage: event.usage || null, conversationId: session.id });
          return true;
        }
        if (type === 'turn.failed') {
          outcome.markTerminalFailure(event.error?.message);
          return true;
        }
        if (type === 'error') {
          outcome.recordDiagnostic(event.message);
          return false;
        }
        dispatchItemEvent(type, event?.item);
        return false;
      },
      finalize(exitOrCtx) {
        return outcome.finalize(exitOrCtx, itemErrors.length ? { errors: [...itemErrors] } : {});
      },
    };
  },
};

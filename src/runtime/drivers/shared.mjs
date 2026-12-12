import {
  configCodexHome,
  getTargetEffortValues,
  loadEffectiveConfig,
  resolveTargetRouting,
} from '../targets/config.mjs';
import { checkCodexModelEffort, readCodexModelsCache } from '../targets/codex-models-cache.mjs';
import { createParser } from '../observation.mjs';

export function normalizeDriverEffort(
  effort,
  fallback,
  { targetId, validEfforts, aliases = {}, expectedLabel }
) {
  const raw = String(effort ?? '').trim() || String(fallback ?? '').trim();
  const normalized = raw.toLowerCase();
  if (!normalized || normalized === 'inherit') return null;
  if (validEfforts.has(normalized)) return normalized;
  if (Object.hasOwn(aliases, normalized)) {
    const { to, warn } = aliases[normalized];
    if (warn) process.stderr.write(warn);
    return to;
  }
  throw new Error(`invalid --effort "${raw}" for ${targetId} (expected ${expectedLabel})`);
}

export function resolveDriverModelAndEffort({
  targetId,
  kind = 'send',
  model,
  effort,
  config,
  codexHome = configCodexHome(config),
  defaultSendModel,
  defaultSendEffort,
  defaultAskEffort,
  transformModel,
  ...effortOptions
}) {
  const effective = config || loadEffectiveConfig({ codexHome }).config;
  const { defaults, mappings } = resolveTargetRouting(targetId, effective, { codexHome });
  const sendModel = defaults.model || defaults.sendModel || defaultSendModel;
  const rawModel = model || (kind === 'ask' && defaults.askModel) || sendModel;
  // Codex defaults have already had their single lookup in resolveTargetRouting.
  const needsMapping = targetId !== 'codex' || Boolean(model);
  const mapped = needsMapping && Object.hasOwn(mappings, rawModel) ? mappings[rawModel] : rawModel;
  const mappedModel = rawModel === 'inherit' ? null : mapped;
  const defaultEffort =
    kind === 'ask'
      ? defaults.askEffort || defaultAskEffort
      : defaults.effort || defaults.sendEffort || defaultSendEffort;
  const catalog = targetId === 'codex' ? readCodexModelsCache(codexHome) : null;
  const values = getTargetEffortValues(targetId, codexHome, catalog);
  const resolvedEffort = normalizeDriverEffort(effort, defaultEffort, {
    validEfforts: new Set(values),
    expectedLabel: values.join('|'),
    targetId,
    ...effortOptions,
  });
  checkCodexModelEffort(catalog, mappedModel, resolvedEffort, effort);
  return {
    model: transformModel ? transformModel(mappedModel, defaults) : mappedModel,
    effort: resolvedEffort,
  };
}

export function parseJsonStdout(stdout, { selectArray = null, unwrapLine = null } = {}) {
  const trimmed = (stdout || '').trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed);
    if (Array.isArray(obj)) return selectArray ? selectArray(obj) : null;
    return obj && typeof obj === 'object' ? obj : null;
  } catch {}
  for (const line of trimmed.split('\n').reverse()) {
    try {
      const obj = JSON.parse(line);
      if (Array.isArray(obj) && selectArray) return selectArray(obj);
      if (obj && typeof obj === 'object' && !Array.isArray(obj))
        return unwrapLine ? unwrapLine(obj) : obj;
    } catch {}
  }
  return null;
}

export function replayForegroundNdjson({
  driver,
  stdout,
  stderr,
  exitCode,
  signal = null,
  cleanStderr = null,
}) {
  const detail = cleanStderr ? cleanStderr(stderr) : stderr;
  const session = driver.createStreamSession();
  const parser = createParser(session.acceptEvent, session.warn);
  parser.write(Buffer.from(stdout || '', 'utf8'));
  parser.end();
  session.writeStderr(detail);
  const { payload, streamFailure, native } = session.finalize({ exitCode, signal });
  if (!payload) {
    const message =
      streamFailure ||
      `${driver.id} ask did not return a completed turn (exit ${exitCode}): ${detail || stdout}`;
    throw Object.assign(new Error(message), { native });
  }
  return {
    response: payload.response,
    conversationId: payload.conversation_id,
    usage: payload.usage,
    native,
  };
}

export function createSessionCapturer(onConversation = () => {}) {
  let id = null;
  return {
    get id() {
      return id;
    },
    capture(candidate) {
      if (typeof candidate !== 'string' || !candidate || candidate.length > 256 || candidate === id)
        return;
      id = candidate;
      onConversation(id);
    },
  };
}

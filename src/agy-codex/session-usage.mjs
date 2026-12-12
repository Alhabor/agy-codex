export const TOKEN_FIELDS = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
];

const USAGE_FIELDS = [...TOKEN_FIELDS, 'total_tokens'];

export function emptyUsage() {
  return {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
}

function isCounter(value) {
  return Number.isFinite(value) && value >= 0;
}

export function normalizeUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const {
    input_tokens: input,
    cached_input_tokens: cached = 0,
    cache_write_input_tokens: written = 0,
    output_tokens: output,
    reasoning_output_tokens: reasoning = 0,
    total_tokens: total = input + output,
  } = value;
  if (![input, cached, written, output, reasoning, total].every(isCounter)) return null;
  if (cached > input || reasoning > output || total < input + output) return null;
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: total,
  };
}

export function addUsage(destination, source) {
  if (!source) return;
  for (const field of USAGE_FIELDS) destination[field] += source[field];
}

function equalUsage(left, right) {
  return USAGE_FIELDS.every((field) => left[field] === right[field]);
}

function subtractUsage(current, prior) {
  return normalizeUsage(
    Object.fromEntries(USAGE_FIELDS.map((field) => [field, current[field] - prior[field]]))
  );
}

function sumByModel(rows) {
  const models = new Map();
  for (const { model, usage } of rows) {
    const group = models.get(model) ?? emptyUsage();
    addUsage(group, usage);
    models.set(model, group);
  }
  return { models };
}

function totalUsage(rows) {
  const total = emptyUsage();
  for (const { usage } of rows) addUsage(total, usage);
  return total;
}

// Compute each continuation against its predecessor before discarding old records.
// A counter reset starts a fresh epoch without undoing earlier deltas.
function continuedDeltas(jobs) {
  const rows = jobs.filter((job) => job.usage).sort((a, b) => a.start - b.start);
  return rows.map((row, index) => {
    if (!index || !row.continued) return row;
    const delta = subtractUsage(row.usage, rows[index - 1].usage);
    return delta ? { ...row, usage: delta } : row;
  });
}

export function forkUsage(session, sessions, jobs) {
  if (!session.usage) return null;
  const parentId = session.forked_from_id;
  const retained = jobs.get(parentId);
  // Use raw parent counters even for nested forks, independent of traversal order.
  const parent =
    sessions.get(parentId)?.usage ??
    (retained?.some((job) => job.usage) ? totalUsage(continuedDeltas(retained)) : null);
  // A pre-turn seed is authoritative. After a turn, the first sample may include new work.
  const initial = session.initial_usage;
  const candidates = session.seeded === false ? [parent, initial] : [initial, parent];
  for (const baseline of candidates) {
    if (baseline && subtractUsage(session.first_epoch_usage, baseline)) {
      return subtractUsage(session.usage, baseline);
    }
  }
  return null;
}

export function reconcileSession(jobs, session) {
  if (!jobs || session?.forked_from_id) return session;
  const deltas = continuedDeltas(jobs);
  const current = deltas.filter((row) => row.inWindow);
  if (!session?.usage) {
    return current.length ? sumByModel(current) : (session ?? jobs.find((row) => row.inWindow));
  }
  // If the rollout agrees with the raw sum, the jobs recorded incremental usage.
  if (equalUsage(totalUsage(jobs), session.usage)) {
    return sumByModel(jobs.filter((row) => row.inWindow && row.usage));
  }
  const before = totalUsage(deltas.filter((row) => !row.inWindow));
  const usage = subtractUsage(session.usage, before) ?? session.usage;
  const extra = subtractUsage(usage, totalUsage(current));
  // Preserve retained model attribution and credit any direct resume to the rollout model.
  if (!extra || !current.length) return { ...session, usage };
  if (extra.total_tokens) current.push({ model: session.model, usage: extra });
  return sumByModel(current);
}

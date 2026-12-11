import fs from 'node:fs';
import path from 'node:path';
import { MAX_RETAINED_JOBS } from '../runtime/jobs/contract.mjs';
import { liveJobStatus } from '../runtime/jobs/store.mjs';
import { cospanHomeDir } from '../runtime/targets/config.mjs';

const DAY_MS = 86_400_000;
const TOKEN_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const HIGH_EFFORTS = new Set(['high', 'max', 'ultra']);
const TOKEN_FIELDS = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
];

function readRecord(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function trajectoryDirectories(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

function caseFold(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function workspaceKey(cwd) {
  const absolute = path.resolve(cwd);
  try {
    return caseFold(fs.realpathSync.native(absolute));
  } catch {
    return caseFold(absolute);
  }
}

function readJobSpec(trajectory, id) {
  if (typeof id !== 'string' || !id || /[/\\]/u.test(id)) return null;
  return readRecord(path.join(trajectory, 'jobs', `${id}.spec.json`));
}

function jobDuration(job) {
  const start = Date.parse(job.started_at);
  const finish = Date.parse(job.finished_at);
  return finish >= start ? finish - start : null;
}

function knownNotify(job, spec) {
  const value = spec?.disable_notify ?? job.disable_notify;
  if (typeof value === 'boolean') return value;
  // Current job specs omit disable_notify when notifications are enabled.
  return spec ? false : null;
}

function jobWorkspace(cwd, trajectory, name) {
  const absolute = typeof cwd === 'string' && cwd ? path.resolve(cwd) : null;
  return {
    key: absolute ? workspaceKey(absolute) : trajectory,
    label: absolute ? path.basename(absolute) || absolute : name,
    cwd: absolute,
  };
}

function matchesWorkspace(filter, aggregateKey, cwd, name) {
  if (!filter || aggregateKey === filter.key || caseFold(name).includes(filter.substring)) {
    return true;
  }
  return typeof cwd === 'string' && Boolean(cwd) && workspaceKey(cwd) === filter.key;
}

function* codexJobs(root, { cutoff, workspace }) {
  const filter = workspace
    ? { key: workspaceKey(workspace), substring: caseFold(workspace) }
    : null;
  for (const { name } of trajectoryDirectories(root)) {
    const trajectory = path.join(root, name);
    const state = readRecord(path.join(trajectory, 'state.json'));
    if (!Array.isArray(state?.jobs)) continue;
    for (const job of state.jobs) {
      if (job?.target !== 'codex') continue;
      if (cutoff !== null && !(Date.parse(job.started_at || job.finished_at) >= cutoff)) continue;
      const spec = readJobSpec(trajectory, job.id);
      const merged = { ...spec, ...job, cwd: job.cwd || spec?.cwd };
      const info = jobWorkspace(spec?.root || merged.cwd, trajectory, name);
      if (!matchesWorkspace(filter, info.key, merged.cwd, name)) continue;
      yield {
        ...merged,
        status: liveJobStatus(merged),
        workspace: info,
        disable_notify: knownNotify(job, spec),
      };
    }
  }
}

function percent(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 1000) / 10 : 0;
}

function average(total, count) {
  return count ? Math.round(total / count) : null;
}

function workCounts() {
  return { readonly_jobs: 0, writable_jobs: 0 };
}

function countAccess(record, job) {
  record[job.readonly ? 'readonly_jobs' : 'writable_jobs'] += 1;
}

function explicitDimension(value, inherit) {
  return inherit !== true && typeof value === 'string' && value ? value : 'inherit';
}

function addModelEffort(groups, job, duration) {
  const model = explicitDimension(job.model, job.model_inherit);
  const effort = explicitDimension(job.effort, job.effort_inherit);
  const key = JSON.stringify([model, effort]);
  const group = groups.get(key) ?? {
    model,
    effort,
    count: 0,
    ...workCounts(),
    elapsed: 0,
    finished: 0,
  };
  group.count += 1;
  countAccess(group, job);
  if (duration !== null) {
    group.elapsed += duration;
    group.finished += 1;
  }
  groups.set(key, group);
}

function addWorkspace(groups, job) {
  const { key, label, cwd } = job.workspace;
  const group = groups.get(key) ?? { label, cwd, jobs: 0, ...workCounts(), done_jobs: 0 };
  group.jobs += 1;
  countAccess(group, job);
  if (job.status === 'done') group.done_jobs += 1;
  groups.set(key, group);
}

function addTokenUsage(tokens, job) {
  for (const field of TOKEN_FIELDS) {
    const value = job.usage?.[field];
    if (!Number.isFinite(value) || value < 0) continue;
    tokens[field] += value;
    const continuedField = `continued_${field}`;
    if (job.continued_from && Object.hasOwn(tokens, continuedField)) {
      tokens[continuedField] += value;
    }
  }
}

function countCompliance(compliance, job) {
  if (job.permissions === 'restricted') compliance.restricted_count += 1;
  if (job.disable_notify !== null) compliance.disable_notify_known += 1;
  if (job.disable_notify) compliance.disable_notify_count += 1;
  if (explicitDimension(job.model, job.model_inherit) !== 'inherit') {
    compliance.explicit_model_count += 1;
  }
  if (job.effort === 'max' || job.effort === 'ultra') compliance.max_or_ultra_count += 1;
}

function summarizeDurations(durations) {
  durations.sort((a, b) => a - b);
  const count = durations.length;
  const total = durations.reduce((sum, value) => sum + value, 0);
  const middle = Math.floor(count / 2);
  const median = count % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  return {
    completed_count: count,
    avg_ms: average(total, count),
    median_ms: count ? median : null,
    total_ms: total,
  };
}

function coachingHints(stats, unrestricted) {
  if (!stats.total_jobs) return ['No matching jobs. After installing, reload Antigravity.'];
  const hints = [];
  if (stats.compliance.max_or_ultra_count) {
    hints.push('High-cost max or ultra effort detected. Reserve it for tasks that need it.');
  }
  const high = stats.model_effort
    .filter(({ effort }) => HIGH_EFFORTS.has(effort))
    .reduce((count, row) => count + row.writable_jobs, 0);
  if (stats.writable_jobs >= 4 && high === stats.writable_jobs) {
    hints.push('All writable builds used high, max, or ultra effort. Try balanced or eco.');
  }
  if (unrestricted > 0) {
    hints.push(`${unrestricted} run(s) used unrestricted permissions.`);
  }
  if (unrestricted + stats.compliance.restricted_count < stats.total_jobs) {
    hints.push('Some jobs lack a recorded permission mode.');
  }
  return hints;
}

function emptyStats() {
  return {
    total_jobs: 0,
    ...workCounts(),
    continued_jobs: 0,
    compliance: {
      restricted_count: 0,
      disable_notify_count: 0,
      disable_notify_known: 0,
      explicit_model_count: 0,
      max_or_ultra_count: 0,
    },
    tokens: {
      input_tokens: 0,
      cached_input_tokens: 0,
      continued_input_tokens: 0,
      continued_cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_output_tokens: 0,
    },
  };
}

export function collectCodexStats({
  cospanHome = cospanHomeDir(),
  days = null,
  workspace = null,
  now = Date.now(),
} = {}) {
  if (days !== null && (!Number.isFinite(days) || days <= 0)) {
    throw new Error('days must be a positive number');
  }
  const cutoff = days === null ? null : Number(now) - days * DAY_MS;
  const stats = emptyStats();
  const { compliance, tokens } = stats;
  const models = new Map();
  const workspaces = new Map();
  const statuses = new Map();
  const durations = [];
  let unrestricted = 0;
  for (const job of codexJobs(path.join(cospanHome, 'trajectories'), { cutoff, workspace })) {
    const duration = jobDuration(job);
    const { status } = job;
    stats.total_jobs += 1;
    countAccess(stats, job);
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
    if (job.continued_from) stats.continued_jobs += 1;
    if (job.permissions === 'unrestricted') unrestricted += 1;
    if (duration !== null) durations.push(duration);
    countCompliance(compliance, job);
    addModelEffort(models, job, duration);
    addWorkspace(workspaces, job);
    addTokenUsage(tokens, job);
  }
  stats.by_status = Object.fromEntries(statuses);
  compliance.restricted_pct = percent(compliance.restricted_count, stats.total_jobs);
  compliance.explicit_model_pct = percent(compliance.explicit_model_count, stats.total_jobs);
  tokens.cache_hit_pct = percent(tokens.cached_input_tokens, tokens.input_tokens);
  tokens.continued_cache_hit_pct = percent(
    tokens.continued_cached_input_tokens,
    tokens.continued_input_tokens
  );
  stats.model_effort = [...models.values()]
    .sort(
      (a, b) =>
        b.count - a.count || a.model.localeCompare(b.model) || a.effort.localeCompare(b.effort)
    )
    .map(({ elapsed, finished, ...row }) => ({
      ...row,
      avg_duration_ms: average(elapsed, finished),
    }));
  stats.duration = summarizeDurations(durations);
  stats.workspaces = [...workspaces.values()].sort(
    (a, b) => b.jobs - a.jobs || a.label.localeCompare(b.label)
  );
  stats.coaching_hints = coachingHints(stats, unrestricted);
  return stats;
}

function formatDuration(ms) {
  if (ms === null) return 'n/a';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatCompliance(stats) {
  const c = stats.compliance;
  return [
    'Compliance',
    `  Restricted ${c.restricted_count}/${stats.total_jobs} (${c.restricted_pct}%)`,
    `  Notifications suppressed ${c.disable_notify_count}/${c.disable_notify_known} known`,
    `  Resolved model (non-inherit) ${c.explicit_model_count}/${stats.total_jobs} ` +
      `(${c.explicit_model_pct}%)`,
    `  Max or ultra effort ${c.max_or_ultra_count}`,
  ];
}

export function formatStatsReport(stats, { days, workspace } = {}) {
  const { tokens: t, duration: d } = stats;
  const window = days ? `last ${days} day(s)` : 'all time';
  const status = Object.entries(stats.by_status)
    .map(([key, count]) => `${key} ${count}`)
    .join(', ');
  const modelRows = stats.model_effort.map(
    (row) =>
      `  ${row.model}/${row.effort} — ${row.count} (${row.readonly_jobs} read-only, ` +
      `${row.writable_jobs} writable), avg ${formatDuration(row.avg_duration_ms)}`
  );
  const workspaceRows = stats.workspaces.map(
    (row) =>
      `  ${row.cwd || row.label} — ${row.jobs} (${row.done_jobs} done, ` +
      `${row.readonly_jobs} read-only, ${row.writable_jobs} writable)`
  );
  return [
    `Codex job stats (${window})`,
    `(retained records, up to ${MAX_RETAINED_JOBS} finished/workspace)`,
    ...(workspace ? [`Workspace filter: ${workspace}`] : []),
    `${stats.total_jobs} jobs, ${stats.readonly_jobs} read-only, ` +
      `${stats.writable_jobs} writable, ` +
      `${stats.continued_jobs} continued${status ? ` (${status})` : ''}`,
    '',
    ...formatCompliance(stats),
    '',
    'Model and effort',
    ...(modelRows.length ? modelRows : ['  No matching runs']),
    '',
    'Tokens',
    `  Input ${TOKEN_FORMAT.format(t.input_tokens)}, cached ` +
      `${TOKEN_FORMAT.format(t.cached_input_tokens)} (${t.cache_hit_pct}%)`,
    `  Continued input ${TOKEN_FORMAT.format(t.continued_input_tokens)}, cached ` +
      `${TOKEN_FORMAT.format(t.continued_cached_input_tokens)} (${t.continued_cache_hit_pct}%)`,
    `  Output ${TOKEN_FORMAT.format(t.output_tokens)}, ` +
      `reasoning ${TOKEN_FORMAT.format(t.reasoning_output_tokens)}`,
    '',
    'Duration',
    `  ${d.completed_count} finished, avg ${formatDuration(d.avg_ms)}, ` +
      `median ${formatDuration(d.median_ms)}, total ${formatDuration(d.total_ms)}`,
    '',
    'Workspaces',
    ...(workspaceRows.length ? workspaceRows : ['  No matching workspaces']),
    ...(stats.coaching_hints.length
      ? ['', 'Coaching', ...stats.coaching_hints.map((h) => `  ${h}`)]
      : []),
  ].join('\n');
}

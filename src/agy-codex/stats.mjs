import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_RETAINED_JOBS } from '../runtime/jobs/contract.mjs';
import { liveJobStatus } from '../runtime/jobs/store.mjs';
import { cospanHomeDir } from '../runtime/targets/config.mjs';
import { readCodexSessions } from './codex-sessions.mjs';
import { readInstalledRuleHeader } from './lifecycle.mjs';
import {
  addUsage,
  emptyUsage,
  forkUsage,
  normalizeUsage,
  reconcileSession,
  TOKEN_FIELDS,
} from './session-usage.mjs';

const DAY_MS = 86_400_000;
const TOKEN_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const HIGH_EFFORTS = new Set(['high', 'max', 'ultra']);
const SHORT_BUILD_MS = 120_000;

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

function workspaceFilter(workspace) {
  if (!workspace) return null;
  const expanded = /^~[/\\]/u.test(workspace)
    ? path.join(os.homedir(), workspace.slice(2))
    : workspace;
  const explicit = /[/\\]|^[a-z]:/iu.test(workspace) || workspace === '.' || workspace === '..';
  const substring =
    !explicit && !fs.existsSync(expanded) && /[\p{L}\p{N}]/u.test(workspace)
      ? caseFold(workspace)
      : null;
  return { key: workspaceKey(expanded), substring };
}

function withinWorkspace(root, candidate) {
  if (!candidate) return false;
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function matchesWorkspace(filter, aggregateKey, cwd, name) {
  if (!filter) return true;
  const cwdKey = typeof cwd === 'string' && cwd ? workspaceKey(cwd) : aggregateKey;
  if (aggregateKey === filter.key || cwdKey === filter.key) return true;
  if (filter.substring) return caseFold(name).includes(filter.substring);
  return withinWorkspace(filter.key, aggregateKey) || withinWorkspace(filter.key, cwdKey);
}

// Codex thread.started is persisted as conversation_id. The caller_session_id belongs
// to the host, and must never establish that a Codex rollout was dispatched by Cospan.
function sessionId(record) {
  return [record?.conversation_id, record?.session_id, record?.thread_id, record?.resume_id].find(
    (value) => typeof value === 'string' && value
  );
}

function indexTrackedIds(index, state) {
  // state.sessions may outlive the 50 retained jobs, including their spec files.
  for (const entry of Object.values(state?.sessions ?? {})) {
    const id = sessionId(entry);
    if (id && entry.target === 'codex') index.tracked.add(id);
  }
  for (const job of Array.isArray(state?.jobs) ? state.jobs : []) {
    const id = sessionId(job);
    if (id && job.target === 'codex') index.tracked.add(id);
  }
}

function sessionJobId(job, sessions, spec) {
  return sessionId(job) || sessionId(sessions?.[job.id]) || sessionId(spec);
}

function* codexJobs(root, { cutoff, filter, index }) {
  for (const { name } of trajectoryDirectories(root)) {
    const trajectory = path.join(root, name);
    const state = readRecord(path.join(trajectory, 'state.json'));
    if (index) indexTrackedIds(index, state);
    if (!Array.isArray(state?.jobs)) continue;
    for (const job of state.jobs) {
      if (job?.target !== 'codex') continue;
      const start = Date.parse(job.started_at || job.finished_at);
      const inWindow = cutoff === null || start >= cutoff;
      if (!inWindow && !index) continue;
      const spec = readJobSpec(trajectory, job.id);
      const merged = { ...spec, ...job, cwd: job.cwd || spec?.cwd };
      const info = jobWorkspace(spec?.root || merged.cwd, trajectory, name);
      if (!matchesWorkspace(filter, info.cwd ? info.key : null, merged.cwd, name)) continue;
      if (index) {
        const id = sessionJobId(job, state.sessions, spec);
        addSessionJob(index, id, merged, start, inWindow);
      }
      if (!inWindow) continue;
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
  const usage = job.usage;
  if (!usage) return;
  // Early trajectory formats stored individual counters without a complete snapshot.
  if (
    usage.input_tokens !== undefined &&
    usage.output_tokens !== undefined &&
    !normalizeUsage(usage)
  )
    return;
  if (usage.cached_input_tokens > (usage.input_tokens ?? 0)) return;
  for (const field of TOKEN_FIELDS) {
    const value = usage[field];
    if (!Number.isFinite(value) || value < 0) continue;
    tokens[field] += value;
    const continuedField = `continued_${field}`;
    if (job.continued_from && Object.hasOwn(tokens, continuedField)) {
      tokens[continuedField] += value;
    }
  }
}

function addSessionJob(index, id, job, start, inWindow) {
  if (!inWindow && !Number.isFinite(start)) return;
  const model = explicitDimension(job.model, job.model_inherit);
  const usage = normalizeUsage(job.usage);
  if (!id) {
    if (inWindow && usage?.total_tokens) index.unattributed.push({ model, usage });
    return;
  }
  index.tracked.add(id);
  const jobs = index.jobs.get(id) ?? [];
  jobs.push({
    model,
    usage,
    continued: Boolean(job.continued_from || job.resume_id),
    start: start || 0,
    inWindow,
  });
  index.jobs.set(id, jobs);
}

function summarizeSessions(rows, count = 'session_count') {
  const totals = { [count]: 0, ...emptyUsage() };
  const models = new Map();
  for (const row of rows) {
    totals[count] += 1;
    for (const [model, usage] of row.models ?? [[row.model, row.usage]]) {
      const group = models.get(model) ?? { [count]: 0, ...emptyUsage() };
      group[count] += 1;
      addUsage(group, usage);
      addUsage(totals, usage);
      models.set(model, group);
    }
  }
  for (const bucket of [totals, ...models.values()]) {
    bucket.cache_hit_pct = percent(bucket.cached_input_tokens, bucket.input_tokens);
  }
  return { ...totals, by_model: Object.fromEntries(models) };
}

function sessionReport(index, directory, cutoff, filter) {
  const { sessions, ...scan } = readCodexSessions({
    directory,
    cutoff,
    matchesWorkspace: (cwd) =>
      !filter ||
      (typeof cwd === 'string' &&
        cwd &&
        matchesWorkspace(filter, workspaceKey(cwd), null, path.basename(cwd))),
  });
  const tracked = [];
  const direct = [];
  const other = [];
  const combined = [];
  let deduplicated = 0;
  let incompleteForks = 0;
  for (const [id, raw] of sessions) {
    const session = raw.forked_from_id
      ? { ...raw, usage: forkUsage(raw, sessions, index.jobs) }
      : raw;
    if (raw.forked_from_id && !session.usage) incompleteForks += 1;
    if (session.subagent) other.push(session);
    else if (index.tracked.has(id)) tracked.push(session);
    else if (session.direct) direct.push(session);
    else other.push(session);
    const jobs = index.jobs.get(id);
    if (jobs?.some((job) => job.inWindow)) deduplicated += 1;
    combined.push(reconcileSession(jobs, session));
  }
  for (const [id, jobs] of index.jobs) {
    if (!sessions.has(id) && jobs.some((job) => job.inWindow))
      combined.push(reconcileSession(jobs));
  }
  return {
    ...scan,
    incomplete_fork_baselines: incompleteForks,
    deduplicated_count: deduplicated,
    tracked_by_cospan: summarizeSessions(tracked),
    direct_codex_exec: summarizeSessions(direct),
    other_codex_sessions: summarizeSessions(other),
    combined: summarizeSessions(combined),
    unattributed_usage: summarizeSessions(index.unattributed, 'job_count'),
  };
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

function installedProfile() {
  try {
    return readInstalledRuleHeader()?.profile ?? null;
  } catch {
    return null;
  }
}

function countShortBuild(builds, job, duration) {
  if (job.readonly || job.status !== 'done' || duration === null || duration >= SHORT_BUILD_MS) {
    return;
  }
  builds.total += 1;
  if (explicitDimension(job.effort, job.effort_inherit) === 'ultra') builds.ultra += 1;
}

function effortHints(stats, builds, profile = installedProfile()) {
  if (profile === 'astra' || profile === 'thorough') {
    if (builds.total < 4 || builds.ultra <= builds.total / 2) return [];
    return [
      `${builds.ultra}/${builds.total} writable builds under two minutes used ultra. ` +
        'Try medium for small routine builds and reserve ultra for large audits.',
    ];
  }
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
  return hints;
}

function coachingHints(stats, unrestricted, builds, profile) {
  if (!stats.total_jobs) return ['No matching jobs. After installing, reload Antigravity.'];
  const hints = effortHints(stats, builds, profile);
  if (unrestricted > 0) {
    hints.push(`${unrestricted} run(s) used unrestricted permissions.`);
  }
  if (unrestricted + stats.compliance.restricted_count < stats.total_jobs) {
    hints.push('Some jobs lack a recorded permission mode.');
  }
  const ultraCount = stats.model_effort
    .filter(({ effort }) => effort === 'ultra')
    .reduce((sum, row) => sum + row.count, 0);
  if (ultraCount > 0) {
    hints.push(
      `${ultraCount} run(s) used ultra effort (subagent fan-out without reasoning gain). ` +
        'Prefer high/max unless ultra was explicitly requested.'
    );
  }
  if (stats.total_jobs >= 6 && stats.readonly_jobs / stats.total_jobs >= 0.4) {
    const pct = Math.round((100 * stats.readonly_jobs) / stats.total_jobs);
    hints.push(
      `Read-only audits are ${pct}% of runs (${stats.readonly_jobs}/${stats.total_jobs}). ` +
        'Use one-pass writable delivery and reserve read-only audits for high-stakes diffs.'
    );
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
  profile,
  days = null,
  workspace = null,
  includeCodexSessions = false,
  codexSessionsDir,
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
  const builds = { total: 0, ultra: 0 };
  const filter = workspaceFilter(workspace);
  const index = includeCodexSessions
    ? { tracked: new Set(), jobs: new Map(), unattributed: [] }
    : null;
  let unrestricted = 0;
  for (const job of codexJobs(path.join(cospanHome, 'trajectories'), { cutoff, filter, index })) {
    const duration = jobDuration(job);
    const { status } = job;
    stats.total_jobs += 1;
    countAccess(stats, job);
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
    if (job.continued_from) stats.continued_jobs += 1;
    if (job.permissions === 'unrestricted') unrestricted += 1;
    if (duration !== null) durations.push(duration);
    countCompliance(compliance, job);
    countShortBuild(builds, job, duration);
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
  stats.coaching_hints = coachingHints(stats, unrestricted, builds, profile);
  if (index) stats.codex_sessions = sessionReport(index, codexSessionsDir, cutoff, filter);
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

function sessionLine(label, totals, count = 'session_count') {
  const n = TOKEN_FORMAT.format;
  const noun = count === 'job_count' ? 'job' : 'session';
  const unit = totals[count] === 1 ? noun : noun + 's';
  return (
    `${label} — ${totals[count]} ${unit}, input ${n(totals.input_tokens)}, ` +
    `cached ${n(totals.cached_input_tokens)} (${totals.cache_hit_pct}%), ` +
    `output ${n(totals.output_tokens)}, reasoning ${n(totals.reasoning_output_tokens)}, ` +
    `total ${n(totals.total_tokens)}`
  );
}

function sessionRows(label, totals, count) {
  return [
    sessionLine(label, totals, count),
    ...Object.entries(totals.by_model).map(([model, row]) =>
      sessionLine(`    ${model}`, row, count)
    ),
  ];
}

function formatSessions(report) {
  const { direct_codex_exec: direct, tracked_by_cospan: tracked } = report;
  const forks = report.incomplete_fork_baselines;
  const modelCount = Object.values(report.combined.by_model).reduce(
    (count, row) => count + row.session_count,
    0
  );
  return [
    '',
    `Untracked Codex sessions (${report.directory})`,
    ...(report.read_errors
      ? [`  Warning — ${report.read_errors} unreadable file(s) or directories.`]
      : []),
    ...(report.skipped_compressed
      ? [`  Warning — skipped ${report.skipped_compressed} .jsonl.zst rollout(s).`]
      : []),
    ...(forks ? [`  Warning — usage excluded for ${forks} fork(s) with unknown baselines.`] : []),
    ...sessionRows('  Direct codex exec', direct),
    ...sessionRows('  Other Codex sessions (including subagents)', report.other_codex_sessions),
    `  Tracked by Cospan: ${tracked.session_count}, deduplicated: ${report.deduplicated_count}`,
    ...(direct.session_count
      ? [
          '  Reminder — direct codex exec bypasses Cospan. Use cospan send, ask, or flow.',
          '  Deleted Cospan history can also leave an exec session unmatched.',
        ]
      : []),
    '',
    'Combined deduplicated Codex totals',
    ...sessionRows('  All', report.combined),
    ...(report.unattributed_usage.job_count
      ? sessionRows('  Usage without a session ID', report.unattributed_usage, 'job_count')
      : []),
    ...(modelCount > report.combined.session_count
      ? ['  A thread that switched models appears under each model and once in the total.']
      : []),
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
    ...(stats.codex_sessions ? ['Cospan-tracked usage'] : []),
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
    ...(stats.codex_sessions ? formatSessions(stats.codex_sessions) : []),
  ].join('\n');
}

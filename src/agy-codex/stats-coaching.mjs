import { readInstalledRuleHeader } from './lifecycle.mjs';

const HIGH_EFFORTS = new Set(['high', 'max', 'ultra']);
const ROUTINE_HEAVY = new Set(['high', 'max']);

function installedProfile() {
  try {
    return readInstalledRuleHeader()?.profile ?? null;
  } catch {
    return null;
  }
}

function effortHints(stats, builds, profile) {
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

export function coachingHints(stats, unrestricted, builds, profile = installedProfile()) {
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
  if (builds.measuredWritable >= 6 && builds.smallWritable / builds.measuredWritable >= 0.4) {
    hints.push(
      `${builds.smallWritable}/${builds.measuredWritable} writable jobs changed <=2 files. ` +
        'Keep mechanical edits in AGY. Delegate tricky logic even in a single file.'
    );
  }
  const heavyWritable = stats.model_effort
    .filter(({ effort }) => ROUTINE_HEAVY.has(effort))
    .reduce((sum, row) => sum + row.writable_jobs, 0);
  if (
    profile === 'auto' &&
    stats.writable_jobs >= 6 &&
    heavyWritable / stats.writable_jobs >= 0.7
  ) {
    hints.push(
      `${heavyWritable}/${stats.writable_jobs} writable builds used high/max effort. ` +
        'Prefer flagship/medium for routine builds (~3x faster).'
    );
  }
  return hints;
}

import fs from 'node:fs';
import path from 'node:path';
import { createParser } from '../observation.mjs';
import { workspaceTrajectoryDir } from '../targets/config.mjs';
import { TERMINAL_STATUSES } from './contract.mjs';

const HISTORY_FIELDS = [
  'id',
  'target',
  'status',
  'reason',
  'model',
  'effort',
  'service_tier',
  'readonly',
  'permissions',
  'disable_notify',
  'continued_from',
  'forked_from',
  'restarted_from',
  'conversation_id',
  'started_at',
  'finished_at',
  'changed_files_count',
  'cwd',
];

function compactJob(job) {
  const record = { warnings: Boolean(job.warnings) };
  for (const key of HISTORY_FIELDS) {
    const value = job[key];
    // Recovery markers normalize an absent reason to null. Keep both paths identical.
    if (key === 'reason' && value === null) continue;
    if (value === null || typeof value !== 'object') record[key] = value;
  }
  // Provider payloads can carry arbitrary extra data. Keep only token counters.
  if (job.usage) {
    record.usage = Object.fromEntries(
      Object.entries(job.usage).filter(([key, n]) => key.endsWith('_tokens') && Number.isFinite(n))
    );
  }
  return record;
}

function openHistory(trajectory, flags) {
  const { O_NONBLOCK, O_NOFOLLOW } = fs.constants;
  return fs.openSync(
    path.join(trajectory, 'history.jsonl'),
    flags | O_NONBLOCK | O_NOFOLLOW,
    0o600
  );
}

export function appendJobHistory(root, jobs) {
  try {
    const lines = jobs
      .filter((job) => TERMINAL_STATUSES.has(job.status))
      .map((job) => JSON.stringify(compactJob(job)));
    if (!lines.length) return;
    const { O_APPEND, O_CREAT, O_RDWR } = fs.constants;
    const trajectory = workspaceTrajectoryDir(root);
    const fd = openHistory(trajectory, O_APPEND | O_CREAT | O_RDWR);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return;
      // Preserve an interrupted final line without sacrificing the next record.
      const tail = Buffer.alloc(1);
      if (stat.size) fs.readSync(fd, tail, 0, 1, stat.size - 1);
      const prefix = stat.size && tail[0] !== 10 ? '\n' : '';
      fs.writeSync(fd, prefix + lines.join('\n') + '\n');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // The job is already committed and indexed. History is strictly best-effort.
  }
}

// Stream old records in bounded blocks, skipping malformed lines independently.
export function* readJobHistory(trajectory) {
  try {
    const fd = openHistory(trajectory, fs.constants.O_RDONLY);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return;
      const block = Buffer.allocUnsafe(64 * 1024);
      const batch = [];
      const parser = createParser(
        (row) => {
          if (typeof row.id === 'string' && row.id && TERMINAL_STATUSES.has(row.status)) {
            batch.push(row);
          }
        },
        () => {},
        block.length
      );
      let remaining = stat.size;
      while (remaining > 0) {
        const length = fs.readSync(fd, block, 0, Math.min(remaining, block.length));
        if (!length) break;
        remaining -= length;
        parser.write(block.subarray(0, length));
        yield* batch;
        batch.length = 0;
      }
      parser.end();
      yield* batch;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // State remains usable for older installs and unreadable history files.
  }
}

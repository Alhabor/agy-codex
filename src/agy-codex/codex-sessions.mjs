import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { addUsage, emptyUsage, normalizeUsage } from './session-usage.mjs';

const BLOCK_SIZE = 64 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024;
const ZSTD_WINDOW_LOG = 26;
const DATE_PADDING_MS = 36 * 60 * 60 * 1000;
const RECORD_MARKERS = ['"token_count"', '"turn_context"', '"session_meta"'];

function* sessionFiles(dir, cutoffParts, scan, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    scan.read_errors += 1;
    return;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && /\.jsonl(?:\.zst)?$/u.test(entry.name)) {
      yield file;
      continue;
    }
    // Only descend through YYYY/MM/DD. Skip symlinks and entire expired subtrees.
    const pattern = depth === 0 ? /^\d{4}$/u : /^\d{2}$/u;
    if (depth >= 3 || !entry.isDirectory() || !pattern.test(entry.name)) continue;
    const oldest = cutoffParts?.[depth];
    if (oldest && entry.name < oldest) continue;
    yield* sessionFiles(file, entry.name === oldest ? cutoffParts : null, scan, depth + 1);
  }
}

function parseRecord(parts) {
  const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts);
  if (!RECORD_MARKERS.some((marker) => bytes.includes(marker))) return null;
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return null; // A live rollout can end in an incomplete record.
  }
}

// Keep split UTF-8 lines as bytes and bound buffering for large tool results and images.
function* records(size, readBlock) {
  let parts = [];
  let length = 0;
  for (let offset = 0; offset < size; offset += BLOCK_SIZE) {
    const count = Math.min(BLOCK_SIZE, size - offset);
    const block = readBlock(offset, count);
    if (block.length !== count) return;
    for (let pos = 0; pos < count;) {
      const end = block.indexOf(10, pos);
      const part = block.subarray(pos, end === -1 ? count : end);
      length += part.length;
      if (length <= MAX_RECORD_BYTES) parts.push(part);
      if (end === -1 && offset + count < size) break;
      if (length && length <= MAX_RECORD_BYTES) {
        const event = parseRecord(parts);
        if (event) yield event;
      }
      length = 0;
      parts = [];
      if (end === -1) break;
      pos = end + 1;
    }
  }
}

function readBlock(fd, offset, count) {
  const block = Buffer.allocUnsafe(count);
  const length = fs.readSync(fd, block, 0, count, offset);
  return block.subarray(0, length);
}

function decodeSession(fd, size, compressed) {
  if (!compressed) return records(size, (offset, count) => readBlock(fd, offset, count));
  if (typeof zlib.zstdDecompressSync !== 'function' || size > MAX_COMPRESSED_BYTES) {
    throw new Error('Unsupported or oversized compressed rollout');
  }
  const input = readBlock(fd, 0, size);
  const raw = zlib.zstdDecompressSync(input, {
    maxOutputLength: MAX_COMPRESSED_BYTES,
    params: { [zlib.constants.ZSTD_d_windowLogMax]: ZSTD_WINDOW_LOG },
  });
  return records(raw.length, (offset, count) => raw.subarray(offset, offset + count));
}

function sessionMetadata(payload, timestamp) {
  const id = payload?.id || payload?.session_id;
  if (typeof id !== 'string' || !id) return null;
  return {
    ...payload,
    id,
    timestamp: payload.timestamp ?? timestamp,
    root_session_id: payload.session_id,
    parent_thread_id:
      payload.source?.subagent?.thread_spawn?.parent_thread_id || payload.parent_thread_id,
  };
}

function isSubagent(meta) {
  return Boolean(
    meta.parent_thread_id ||
    (meta.root_session_id && meta.root_session_id !== meta.id) ||
    meta.source === 'subagent' ||
    meta.source?.subagent != null ||
    meta.thread_source === 'subagent' ||
    meta.thread_source?.subagent != null
  );
}

function isDirectExec(meta, subagent) {
  if (subagent) return false;
  if (meta.thread_source && meta.thread_source !== 'user') return false;
  if (meta.source && typeof meta.source === 'object') return false;
  return meta.originator === 'codex_exec' || meta.source === 'exec';
}

function* sessionEvents(events, metaFilter) {
  let seenMeta = false;
  for (const { type, payload, timestamp } of events) {
    if (type === 'session_meta' && !seenMeta) {
      const meta = sessionMetadata(payload, timestamp);
      if (!meta) continue;
      if (!metaFilter(meta)) return;
      seenMeta = true;
      yield { type, payload: meta };
    } else if (type === 'turn_context' || type === 'event_msg') {
      yield { type, payload };
    }
  }
}

function recordSnapshot(usage, payload) {
  if (payload?.type !== 'token_count') return;
  const snapshot = normalizeUsage(payload.info?.total_token_usage);
  if (!snapshot) return;
  usage.first ??= snapshot;
  if (usage.peak && snapshot.input_tokens < usage.peak.input_tokens) {
    usage.firstEpoch ??= usage.peak;
    addUsage(usage.previousEpochs, usage.peak);
  }
  usage.peak = snapshot;
}

function parseSession(events, mtimeMs, cutoff, matchesWorkspace) {
  const metaFilter = (meta) => {
    const timestamp = Date.parse(meta.timestamp);
    const started = Number.isFinite(timestamp) ? timestamp : mtimeMs;
    return (cutoff === null || started >= cutoff) && (!meta.cwd || matchesWorkspace(meta.cwd));
  };
  let meta;
  let model;
  let cwd;
  const usage = { peak: null, previousEpochs: emptyUsage() };
  for (const { type, payload } of sessionEvents(events, metaFilter)) {
    if (type === 'session_meta') {
      meta = payload;
    } else if (type === 'turn_context') {
      usage.seeded ??= Boolean(usage.first);
      if (typeof payload?.model === 'string' && payload.model) model = payload.model;
      if (typeof payload?.cwd === 'string' && payload.cwd) cwd = payload.cwd;
    } else recordSnapshot(usage, payload);
  }
  if (!meta || (!meta.cwd && !matchesWorkspace(cwd))) return null;
  addUsage(usage.previousEpochs, usage.peak);
  const subagent = isSubagent(meta);
  return {
    id: meta.id,
    root_session_id: meta.root_session_id,
    parent_thread_id: meta.parent_thread_id,
    forked_from_id: meta.forked_from_id,
    ...(meta.forked_from_id && {
      first_epoch_usage: usage.firstEpoch ?? usage.peak,
      seeded: usage.seeded,
      // A lone snapshot after the first turn could already include the fork's own work.
      initial_usage: usage.seeded || usage.first !== usage.peak ? usage.first : null,
    }),
    subagent,
    direct: isDirectExec(meta, subagent),
    model: model || 'unknown',
    usage: usage.peak ? usage.previousEpochs : null,
    mtimeMs,
  };
}

function readSession(file, compressed, cutoff, matchesWorkspace) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size, mtimeMs } = fs.fstatSync(fd);
    return parseSession(decodeSession(fd, size, compressed), mtimeMs, cutoff, matchesWorkspace);
  } finally {
    fs.closeSync(fd);
  }
}

export function readCodexSessions({ directory, cutoff, matchesWorkspace }) {
  const root = path.resolve(
    directory || path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')
  );
  const scan = { directory: root, read_errors: 0, skipped_compressed: 0, sessions: new Map() };
  const cutoffParts =
    cutoff > 0 ? new Date(cutoff - DATE_PADDING_MS).toISOString().slice(0, 10).split('-') : null;
  for (const file of sessionFiles(root, cutoffParts, scan)) {
    const compressed = file.endsWith('.zst');
    try {
      const session = readSession(file, compressed, cutoff, matchesWorkspace);
      if (!session) continue;
      const prior = scan.sessions.get(session.id);
      if (!prior || session.mtimeMs > prior.mtimeMs) scan.sessions.set(session.id, session);
    } catch {
      scan[compressed ? 'skipped_compressed' : 'read_errors'] += 1;
    }
  }
  return scan;
}

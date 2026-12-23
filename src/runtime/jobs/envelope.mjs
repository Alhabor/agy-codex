import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const MAX_DIRTY_STATUS_LINES = 100;
const MAX_DIRTY_STATUS_BYTES = 16 * 1024;
const WORKER_GIT_OPTIONS = {
  encoding: 'utf8',
  timeout: 1500,
  killSignal: 'SIGKILL',
  maxBuffer: 4 * 1024 * 1024,
};
export const FOOTER_WARNING_HEADER = '[cospan warning]';
export const FOOTER_DELTA_HEADER = '[cospan workspace delta]';
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const DELIVERABLE_FOOTER_RE = new RegExp(
  `\\n\\n---\\n(?:${escapeRegex(FOOTER_DELTA_HEADER)}|` +
    `${escapeRegex(FOOTER_WARNING_HEADER)})[\\s\\S]*$`,
  'u'
);

export function stripDeliverableFooter(rawText) {
  return String(rawText || '')
    .replace(DELIVERABLE_FOOTER_RE, '')
    .trim();
}

export function formatStandingInstructions(instructions) {
  const trimmed = String(instructions || '').trim();
  return trimmed ? `[Standing Instructions]\n${trimmed}` : '';
}

export function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...opts,
  });
  const err = r.error?.message || (r.stderr || '').trim();
  if (r.error) process.stderr.write(`cospan warning: ${err}\n`);
  return { code: r.error ? -1 : (r.status ?? -1), out: (r.stdout || '').trim(), err };
}

// A damaged .git directory can produce the same discovery error as a scratch folder.
function outsideRepository(cwd, result) {
  if (result.error || result.status !== 128 || process.env.GIT_DIR) return false;
  if (!/^fatal: not a git repository(?: \(or any |\s*$)/u.test(result.stderr)) return false;
  try {
    let dir = fs.realpathSync(cwd);
    for (;;) {
      if (fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) return false;
      const parent = path.dirname(dir);
      if (parent === dir) return true;
      dir = parent;
    }
  } catch {
    return false;
  }
}

// A string preserves the index column, undefined skips tracking, null signals a failed probe.
export function gitPorcelain(cwd, { expectWorktree = false } = {}) {
  const r = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-uall'], {
    ...WORKER_GIT_OPTIONS,
    env: { ...process.env, LC_ALL: 'C' },
    cwd,
    windowsHide: true,
  });
  if (!r.error && r.status === 0) return r.stdout.trimEnd();
  if (!expectWorktree && outsideRepository(cwd, r)) return undefined;
  const cause = r.error?.code || r.signal || `exit ${r.status}`;
  const warning = `git status failed (${cause}). Workspace changes could not be verified.`;
  process.stderr.write(`cospan warning: ${warning}\n`);
  return null;
}

export function gitBranch(cwd) {
  const r = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { ...WORKER_GIT_OPTIONS, cwd });
  return r.code === 0 && r.out ? r.out : 'none';
}

export function isInsideGitWorktree(cwd) {
  const r = sh('git', ['rev-parse', '--is-inside-work-tree'], { ...WORKER_GIT_OPTIONS, cwd });
  return r.code === 0 && r.out === 'true';
}

export function parsePorcelainPaths(porcelain) {
  if (!porcelain) return new Map();
  const map = new Map();
  for (const line of porcelain.split('\n')) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    const rest = line.slice(3).trim();
    const arrow = rest.indexOf(' -> ');
    const file = arrow >= 0 ? rest.slice(arrow + 4) : rest;
    map.set(file, status);
  }
  return map;
}

export function formatDirtyContext(porcelain) {
  if (!porcelain) return '';
  const lines = porcelain.split('\n').filter(Boolean);
  if (!lines.length) return '';
  const shown = [];
  let totalBytes = 0;
  for (const line of lines) {
    if (shown.length >= MAX_DIRTY_STATUS_LINES) break;
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (totalBytes + lineBytes > MAX_DIRTY_STATUS_BYTES) break;
    shown.push(line);
    totalBytes += lineBytes;
  }
  const omitted = lines.length - shown.length;
  return (
    `Pre-existing dirty workspace paths (${lines.length} total` +
    (omitted > 0 ? `, ${omitted} omitted` : '') +
    `) — do not revert or touch unrelated edits:\n` +
    shown.map((l) => `  ${l}`).join('\n')
  );
}

/**
 * Compute working-tree changes between `before` and `after` porcelain outputs.
 */
export function computePorcelainDelta(before, after) {
  if (before === null || after === null) return [];
  const prev = parsePorcelainPaths(before);
  const next = parsePorcelainPaths(after);
  const changed = [];
  for (const [file, status] of next) {
    if (prev.get(file) !== status) changed.push(`${status.trim() || 'M'} ${file}`);
  }
  for (const [file] of prev) {
    if (!next.has(file)) changed.push(`reverted/cleaned ${file}`);
  }
  return changed;
}

const PY_RUNTIME_CANDIDATES = {
  win32: [
    '.venv/Scripts/pytest.exe',
    'venv/Scripts/pytest.exe',
    '.venv/Scripts/python.exe',
    'venv/Scripts/python.exe',
  ],
  posix: ['.venv/bin/pytest', 'venv/bin/pytest', '.venv/bin/python', 'venv/bin/python'],
};

// Pure stat-only local runtime detection (<1ms, zero subprocesses, repo-relative paths only).
export function detectLocalRuntime(cwd, platform = process.platform) {
  if (!cwd) return [];
  const hints = [];
  const pyList = platform === 'win32' ? PY_RUNTIME_CANDIDATES.win32 : PY_RUNTIME_CANDIDATES.posix;
  for (const rel of pyList) {
    try {
      if (fs.existsSync(path.join(cwd, rel))) {
        hints.push(rel);
        break;
      }
    } catch {}
  }
  try {
    if (fs.existsSync(path.join(cwd, 'package.json'))) hints.push('package.json');
  } catch {}
  return hints;
}

function executionBudgetLine(readonly) {
  return readonly
    ? '- Read-only budget: inspect target files/diffs directly, keep findings concise with ' +
        'concrete file:line evidence, and avoid throwaway smoke/hash scripts unless reproducing ' +
        'a specific suspected bug.'
    : '- Execution budget: batch all edits before running tests; run targeted verification ' +
        'once after edits (plus 1 retry if fixing a failure). Skip unrequested full-suite runs, ' +
        'throwaway smoke/hash scripts, and repeated git status/diff checks.';
}

function resolveRuntimeHints(runtimeHints, worktree, cwd) {
  if (runtimeHints !== undefined) return runtimeHints;
  return !worktree && cwd ? detectLocalRuntime(cwd) : [];
}

/**
 * Minimal persona-free protocol envelope (~15 lines).
 * Bypassed completely when `raw` is true (e.g., upper frameworks like HOPF).
 */
export function wrapPrompt({
  prompt,
  cwd,
  branch,
  readonly,
  preExistingPorcelain,
  isContinuation = false,
  isFork = false,
  worktree = false,
  raw = false,
  creative = false,
  runtimeHints,
}) {
  if (raw) return prompt;
  const forkNote = isFork ? 'This is an independent branch forked from a prior session.' : '';
  const workspace = worktree
    ? 'Use the current Codex-managed Git worktree for all edits. Report its path with the result.'
    : `Workspace: ${cwd}`;
  if (creative) {
    const context = [
      forkNote,
      workspace,
      formatDirtyContext(preExistingPorcelain),
      readonly
        ? 'Read-only exploration. Choose your approach and self-verify without modifying files.'
        : 'You have full creative and architectural autonomy within the granted workspace. ' +
          'Iterate and self-verify. For visual work, render and inspect against the originals.',
    ];
    return `${context.filter(Boolean).join('\n')}\n\n[Goal]\n${prompt}`;
  }
  if (isContinuation) {
    const modeNote = readonly
      ? '[cospan follow-up | mode: readonly — do not create, edit, or delete files]'
      : '[cospan follow-up | mode: writable — batch edits, run targeted verification once, ' +
        'and never run git commit/push/reset/checkout unless explicitly asked]';
    return `${modeNote}${worktree ? '\n' + workspace : ''}\n\n${prompt}`;
  }

  const hints = resolveRuntimeHints(runtimeHints, worktree, cwd);
  const lines = [
    '[cospan delegation context]',
    ...(isFork ? [`- ${forkNote}`] : []),
    worktree
      ? `- ${workspace}`
      : `- ${workspace} (git branch: ${branch}, date: ${new Date().toISOString().slice(0, 10)})`,
    readonly
      ? '- Access mode: READ-ONLY. Inspect and analyze freely; ' +
        'do NOT create, edit, or delete any files.'
      : '- Access mode: WRITABLE. You may edit workspace files needed for the task.',
    ...(hints.length
      ? [`- Local runtime hints: ${hints.join(', ')} (use directly; skip environment probing).`]
      : []),
    executionBudgetLine(readonly),
    '- Safety guardrails (default-closed unless the task explicitly asks): ' +
      'never run `git commit`, `git push`, `git reset`, `git clean`, branch switches, ' +
      'package publishes, or destructive system commands.',
    '- Begin your final response with `Status: DONE`, `Status: DONE_WITH_CONCERNS`, ' +
      'or `Status: BLOCKED` followed by a concise, concrete report.',
  ];
  const dirtyBlock = !readonly ? formatDirtyContext(preExistingPorcelain) : '';
  if (dirtyBlock) lines.push(`- ${dirtyBlock}`);

  return `${lines.join('\n')}\n\n[Task]\n${prompt}`;
}

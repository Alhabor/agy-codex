import { spawnSync } from 'node:child_process';
import { linuxProcessIdentity, linuxProcessTable } from './linux-proc.mjs';

export function signalGroup(pid, signal, runner = spawnSync, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (platform === 'win32') {
    try {
      const res = runner('taskkill', ['/PID', String(pid), '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      if (res?.error || (res?.status != null && res.status !== 0)) {
        try {
          process.kill(pid);
        } catch {}
      }
    } catch {
      try {
        process.kill(pid);
      } catch {}
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {}
}

export function parseWindowsProcessTable(stdout) {
  if (!stdout || typeof stdout !== 'string') return [];
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const format = /^CreationDate/i.test(lines[0]) ? 'wmic' : 'powershell';
  const rows = [];
  for (const line of lines) {
    if (/^(ProcessId|ParentProcessId|CreationDate|--+)/i.test(line)) continue;
    if (format === 'wmic') {
      const match = /^(\S+)\s+(\d+)\s+(\d+)$/.exec(line);
      if (match)
        rows.push({
          pid: Number(match[3]),
          parent: Number(match[2]),
          group: Number(match[3]),
          born: match[1],
        });
    } else {
      const match = /^(\d+)\s+(\d+)\s*(.*)$/.exec(line);
      if (match) {
        rows.push({
          pid: Number(match[1]),
          parent: Number(match[2]),
          group: Number(match[1]),
          born: match[3].trim() || 'unknown',
        });
      }
    }
  }
  return rows;
}

export function windowsProcessTable(runner = spawnSync) {
  let res;
  const psScript =
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ' +
    'Select-Object ProcessId,ParentProcessId,' +
    "@{Name='CreationDate';Expression={if ($_.CreationDate) " +
    "{ $_.CreationDate.ToString('o') } else { '' }}}";
  try {
    res = runner('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
  } catch (err) {
    res = { error: err };
  }
  if (res?.error || res?.status !== 0) {
    try {
      res = runner('wmic', ['process', 'get', 'ProcessId,ParentProcessId,CreationDate'], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      });
    } catch (err) {
      res = { error: err };
    }
  }
  if (res?.error || res?.status !== 0 || !res?.stdout) return null;
  return parseWindowsProcessTable(res.stdout);
}

let inspectionUnavailable = false;
const WINDOWS_OBSERVATION_MS = 5000;
let windowsObservation;

export function isInspectionUnavailable() {
  return inspectionUnavailable;
}

function markInspectionUnavailable() {
  if (!inspectionUnavailable) {
    process.stderr.write(
      'cospan warning: process-tree inspection unavailable; ' +
        'run unsandboxed to verify descendant cleanup.\n'
    );
  }
  inspectionUnavailable = true;
  return null;
}

export function processTable({
  platform = process.platform,
  procFs,
  runner = spawnSync,
  expectedBorn,
} = {}) {
  if (platform === 'win32') {
    const rows = windowsProcessTable(runner);
    if (process.platform === 'win32' && runner === spawnSync) {
      // Record completion time. A single CIM query can take seconds on a busy host.
      windowsObservation = {
        until: performance.now() + WINDOWS_OBSERVATION_MS,
        rows: new Map(rows?.map((row) => [row.pid, row])),
      };
    }
    return rows?.length ? rows : markInspectionUnavailable();
  }
  // A Linux wall-clock identity can only be verified against ps.
  const useProcfs = platform === 'linux' && parseBorn(expectedBorn) === null;
  const rows = useProcfs ? linuxProcessTable(procFs) : null;
  return rows ?? psProcessTable(runner) ?? markInspectionUnavailable();
}

function psProcessTable(runner) {
  let ps;
  try {
    ps = runner('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart='], {
      encoding: 'utf8',
      timeout: 1000,
      windowsHide: true,
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    });
  } catch {
    return null;
  }
  if (ps?.error || ps?.status !== 0) return null;
  const rows = (ps.stdout || '')
    .trim()
    .split('\n')
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
      return match
        ? [
            {
              pid: Number(match[1]),
              parent: Number(match[2]),
              group: Number(match[3]),
              state: match[4][0],
              born: match[5].trim(),
            },
          ]
        : [];
    });
  return rows.length ? rows : null;
}

function isTickBorn(born) {
  return typeof born === 'string' && born.startsWith('ticks:');
}

export function sameBornDomain(a, b) {
  return isTickBorn(a) === isTickBorn(b);
}

function parseBornTicks(born) {
  if (!isTickBorn(born)) return null;
  const ticks = born.slice('ticks:'.length);
  return /^\d+$/.test(ticks) ? BigInt(ticks) : null;
}

export function parseBorn(born) {
  if (typeof born !== 'string' || !born || born === 'unknown' || isTickBorn(born)) return null;
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?(Z|[+-]\d{2}:\d{2})?$/.exec(
      born
    );
  if (iso) {
    const seconds =
      BigInt(Date.UTC(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5], +iso[6])) / 1000n;
    const ticks = BigInt((iso[7] || '').padEnd(7, '0'));
    const zoneMinutes =
      iso[8] && iso[8] !== 'Z'
        ? (iso[8].startsWith('-') ? -1n : 1n) *
          (BigInt(iso[8].slice(1, 3)) * 60n + BigInt(iso[8].slice(4, 6)))
        : 0n;
    return (seconds - zoneMinutes * 60n) * 10_000_000n + ticks;
  }
  const wmic = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-]\d{3})$/.exec(born);
  if (wmic) {
    const seconds =
      BigInt(Date.UTC(+wmic[1], +wmic[2] - 1, +wmic[3], +wmic[4], +wmic[5], +wmic[6])) / 1000n;
    return (seconds - BigInt(wmic[8]) * 60n) * 10_000_000n + BigInt(wmic[7]) * 10n;
  }
  const legacy = Date.parse(born);
  return Number.isNaN(legacy) ? null : BigInt(legacy) * 10_000n;
}

export function bornAfterParent(child, parent) {
  const parse = isTickBorn(child?.born) || isTickBorn(parent?.born) ? parseBornTicks : parseBorn;
  const c = parse(child?.born);
  const p = parse(parent?.born);
  if (c === null || p === null) return true;
  return c >= p;
}

export function tree(pid, rows = processTable()) {
  if (!rows || !pid) return [];
  const root = rows.find((row) => row.pid === pid);
  if (!root) return [];
  const found = new Map([[pid, root]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows) {
      if (found.has(row.pid) || !found.has(row.parent)) continue;
      if (!bornAfterParent(row, found.get(row.parent))) continue;
      found.set(row.pid, row);
      changed = true;
    }
  }
  return rows.filter((row) => row.pid !== pid && found.has(row.pid));
}

export function processIdentity(
  pid,
  { platform = process.platform, procFs, runner = spawnSync, expectedBorn } = {}
) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  let rows;
  if (platform === 'linux' && parseBorn(expectedBorn) === null) {
    const identity = linuxProcessIdentity(pid, procFs);
    if (identity !== undefined) return identity;
    rows = psProcessTable(runner) ?? markInspectionUnavailable();
  } else {
    rows = processTable({ platform, runner, expectedBorn });
  }
  return rows?.find((row) => row.pid === pid) || null;
}

// Passive polling still probes kill(0) every time. A recent positive match may
// delay noticing PID reuse, but can never authorize a signal or a new worker.
// Cleanup, cancellation and admission always use fresh processIdentity/processTable.
export function observedProcessIdentity(pid, lookup) {
  if (process.platform === 'win32' && windowsObservation?.until > performance.now()) {
    const row = windowsObservation.rows.get(pid);
    if (!row || compareBorn(row.born, lookup.expectedBorn) !== 'mismatch') return row;
    // A different birth time could be from a snapshot taken before this job started.
  }
  return processIdentity(pid, lookup);
}

// Group related admission or cancellation checks into one fresh Windows query.
// The snapshot belongs to this operation only. Never share it with signaling.
export function createIdentityLookup() {
  if (process.platform !== 'win32') return processIdentity;
  let rows;
  return (pid) => {
    rows ??= processTable() ?? [];
    return rows.find((row) => row.pid === pid) ?? null;
  };
}

function compareBorn(a, b) {
  if (isTickBorn(a) || isTickBorn(b)) {
    const pa = parseBornTicks(a);
    const pb = parseBornTicks(b);
    if (pa === null || pb === null) return 'unverified';
    return pa === pb ? 'match' : 'mismatch';
  }
  if (!a || !b || a === 'unknown' || b === 'unknown') return 'unverified';
  const pa = parseBorn(a);
  const pb = parseBorn(b);
  if ((pa === null) !== (pb === null)) return 'unverified';
  if (pa === null) return a === b ? 'unverified' : 'mismatch';
  return pa === pb ? 'match' : 'mismatch';
}

export function sameBorn(a, b) {
  return compareBorn(a, b) === 'match';
}

export function compareProcessIdentity(current, expected) {
  if (!current || !expected) return 'unverified';
  if (current.pid !== expected.pid || current.state === 'Z') return 'mismatch';
  return compareBorn(current.born, expected.born);
}

export function isProcessIdentityAlive(
  pid,
  identity = null,
  { isPidAlive = pidAliveFast, getProcessIdentity = processIdentity, checkIdentity = true } = {}
) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  if (!isPidAlive(pid)) return false;
  if (identity?.pid != null && identity.pid !== pid) return false;
  if (!checkIdentity) return true;
  if (!identity?.born && process.platform !== 'linux') return true;
  let current;
  try {
    current = getProcessIdentity(pid, { expectedBorn: identity?.born });
  } catch {
    markInspectionUnavailable();
    return true;
  }
  // A failed inspection cannot prove a crash. Only positive evidence overrides kill(0).
  if (current?.state === 'Z') return false;
  return compareProcessIdentity(current, identity) !== 'mismatch';
}

export function matchesProcessIdentity(rows, identity) {
  return Boolean(
    identity && rows?.some((row) => compareProcessIdentity(row, identity) === 'match')
  );
}

function adoptDescendants(children, rows) {
  if (!rows) return;
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows) {
      if (children.has(row.pid) || row.pid === process.pid || row.pid <= 1) continue;
      const parent = children.get(row.parent);
      if (!parent || !matchesProcessIdentity(rows, parent) || !bornAfterParent(row, parent))
        continue;
      children.set(row.pid, row);
      changed = true;
    }
  }
}

function pidAliveFast(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

// Keep mismatched PIDs in the map so adoption cannot reclassify a reused PID
// as a newly discovered child of another tracked process.
function inspectTracked(children, rows) {
  if (!rows) return { live: [], verified: false };
  adoptDescendants(children, rows);
  const live = [];
  let unverified = false;
  for (const row of rows) {
    const tracked = children.get(row.pid);
    if (!tracked || row.state === 'Z') continue;
    const match = compareProcessIdentity(row, tracked);
    if (match === 'match') live.push(row);
    if (match === 'unverified') unverified = true;
  }
  return { live, verified: !unverified && !live.length };
}

function signalTracked(root, rows, live, kind, killGroup) {
  if (!live.length) return;
  // A group signal would also hit unverified members, including a reused leader.
  const verified = new Set(live.map((row) => row.pid));
  if (
    live.some((row) => row.pid === root.pid && row.group === root.pid) &&
    rows.every((row) => row.group !== root.pid || verified.has(row.pid))
  ) {
    killGroup(root.pid, kind);
  }
  for (const child of live.reverse()) {
    try {
      process.kill(child.pid, kind);
    } catch {}
  }
}

export async function stopExecution(
  root,
  known = [],
  table = processTable,
  graceMs = 500,
  killGroup = signalGroup
) {
  // Even a readable table may never have contained this short-lived process.
  // Report that per execution, without disabling inspection for future jobs.
  if (!root) return { verified: false, reason: 'missing_root' };
  const lookup = { expectedBorn: root.born };
  const children = new Map();
  for (const row of [...known, root]) {
    if (Number.isSafeInteger(row.pid) && row.pid > 1 && row.pid !== process.pid) {
      children.set(row.pid, row);
    }
  }
  if (!children.size) return { verified: false };

  const inspect = (kind) => {
    const rows = table(lookup);
    const snapshot = inspectTracked(children, rows);
    if (kind) signalTracked(root, rows, snapshot.live, kind, killGroup);
    return snapshot;
  };
  const initial = inspect('SIGTERM');
  if (initial.verified) return { verified: true };
  const deadline = Date.now() + Math.max(0, graceMs);
  const stepMs = Math.min(30, Math.max(10, graceMs));
  while (initial.live.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
    if (initial.live.some((row) => pidAliveFast(row.pid))) continue;
    if (inspect().verified) return { verified: true };
    break;
  }
  const final = inspect('SIGKILL');
  let verified = final.verified;
  if (final.live.length) {
    // Signal delivery alone does not establish that the tracked processes exited.
    await new Promise((resolve) => setTimeout(resolve, stepMs));
    verified = inspect().verified;
  }
  return { verified };
}

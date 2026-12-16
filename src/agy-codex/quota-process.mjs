import { spawn, spawnSync } from 'node:child_process';
import { buildSpawnCommand } from '../runtime/targets/registry.mjs';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const WINDOWS = process.platform === 'win32';

function cleanEnv(env) {
  const childEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.includes('\0')) continue;
    if (
      /TOKEN|SECRET|PASSWORD|API_?KEY|AUTHORIZATION|^NODE_(OPTIONS|PATH)$|^CODEX_HOME$/iu.test(
        key
      ) ||
      /PASSWD|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL|COOKIE|DATABASE_URL|REDIS_URL|_DSN$|^AWS_/iu.test(
        key
      ) ||
      /:\/\/[^/\s@]+:[^/\s@]+@/u.test(value)
    ) {
      continue;
    }
    childEnv[key] = value;
  }
  return childEnv;
}

function stopTree(child, signal, windows = WINDOWS) {
  if (!child.pid || child.pid <= 1) return;
  if (!windows) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {}
  }
  if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

export function closeQuotaServer(child, { windows = WINDOWS, run = spawnSync } = {}) {
  // Windows needs the launcher PID to identify descendants. EOF may retire it immediately.
  let failed = false;
  if (windows && child.pid > 1) {
    try {
      const result = run('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 1000,
      });
      failed = Boolean(result?.error) || ![0, 128].includes(result?.status);
    } catch {
      failed = true;
    }
    if (failed && child.kill) stopTree(child, 'SIGTERM', windows);
  }
  child.stdin?.end();
  child.stdout.destroy();
  child.stderr.destroy();
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  return new Promise((resolve) => {
    // Allow a normal EOF shutdown before terminating the private app-server process group.
    const term = failed ? null : setTimeout(() => stopTree(child, 'SIGTERM', windows), 50).unref();
    const kill = setTimeout(() => stopTree(child, 'SIGKILL', windows), 250).unref();
    const limit = setTimeout(done, 500).unref();
    function done() {
      clearTimeout(term);
      clearTimeout(kill);
      clearTimeout(limit);
      child.stdin?.destroy();
      child.unref();
      resolve();
    }
    child.once('exit', done);
  });
}

export function readQuotaOutput(child, onChunk, onLimit) {
  let bytes = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_RESPONSE_BYTES) {
      child.stdout.pause();
      onLimit();
    } else onChunk(chunk);
  });
}

export async function runQuotaProcess({ binary, args, env, codexHome }, query) {
  const childEnv = cleanEnv(env);
  if (codexHome) childEnv.CODEX_HOME = codexHome;
  const command = buildSpawnCommand(binary, args, process.platform, childEnv);
  const child = spawn(command.cmd, command.args, {
    windowsHide: true,
    windowsVerbatimArguments: Boolean(command.windowsVerbatimArguments),
    detached: !WINDOWS,
    stdio: [codexHome ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    env: childEnv,
  });
  // A Node launcher can exit on EOF before its native child. The private POSIX group
  // survives its leader, so reap any remaining members at exit even if the pipes closed.
  if (!WINDOWS) child.once('exit', () => stopTree(child, 'SIGKILL'));
  try {
    child.stderr.on('error', () => {}).resume();
    return await query(child);
  } finally {
    await closeQuotaServer(child);
  }
}

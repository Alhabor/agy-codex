import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collectCodexStats } from '../../src/agy-codex/stats.mjs';
import { MAX_RETAINED_JOBS } from '../../src/runtime/jobs/contract.mjs';
import {
  finishJob,
  loadState,
  updateState,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import { buildJobArtifactPaths } from '../../src/runtime/jobs/worker-shared.mjs';
import { withTempWorkspace } from '../helpers/sidebar.mjs';

const usage = { input_tokens: 100, cached_input_tokens: 25, output_tokens: 12 };

function writeRollout(directory, job) {
  fs.mkdirSync(directory);
  const payload = {
    id: job.conversation_id,
    source: 'exec',
    cwd: job.cwd,
    timestamp: job.started_at,
  };
  const lines = [
    { type: 'session_meta', payload },
    { type: 'turn_context', payload: { model: job.model } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } },
  ];
  fs.writeFileSync(
    path.join(directory, 'pruned.jsonl'),
    lines.map((row) => JSON.stringify(row)).join('\n')
  );
}

test('seven-day stats count pruned jobs and match a pruned thread without state.sessions', () =>
  withTempWorkspace(({ repo, home }) => {
    const trajectory = workspaceStateDir(repo);
    const history = path.join(trajectory, 'history.jsonl');
    const cwd = path.join(repo, 'src');
    fs.mkdirSync(cwd);
    const count = MAX_RETAINED_JOBS + 4;
    const jobs = Array.from({ length: count }, (_, i) => {
      const id = `codex-${i}`;
      const paths = buildJobArtifactPaths(path.join(trajectory, 'jobs'), id);
      fs.writeFileSync(paths.spec_file, JSON.stringify({ root: repo, prompt: 'PRIVATE' }));
      return {
        id,
        target: 'codex',
        status: 'running',
        pid: process.pid,
        model: 'sol',
        effort: 'medium',
        service_tier: 'standard',
        permissions: 'restricted',
        readonly: false,
        disable_notify: i === 0,
        conversation_id: `thread-${i}`,
        started_at: new Date().toISOString(),
        cwd,
        ...paths,
      };
    });
    updateState((state) => state.jobs.push(...jobs), repo);
    const statuses = ['done', 'attention', 'canceled', 'error'];
    for (const [i, job] of jobs.entries()) {
      finishJob(
        job.id,
        'PRIVATE answer',
        {
          status: statuses[i] ?? 'done',
          warnings: i === 0,
          usage: { ...usage, detail: 'PRIVATE usage' },
          native: { extra: 'PRIVATE' },
          changed_files_count: 2,
        },
        repo
      );
    }
    const state = loadState(repo);
    assert.equal(state.jobs.length, 50);
    assert.equal(state.jobs[0].id, jobs[4].id);
    assert.deepEqual(state.sessions, {});
    assert.equal(fs.existsSync(jobs[0].spec_file), false);
    const raw = fs.readFileSync(history, 'utf8');
    assert.doesNotMatch(raw, /PRIVATE|_file"|native|"pid"/u);
    const records = raw
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row));
    assert.equal(records.length, count);
    assert.deepEqual(
      records.slice(0, 4).map((row) => row.status),
      statuses
    );
    assert.equal(records[0].warnings, true);
    assert.equal(records[0].changed_files_count, 2);
    assert.equal(records[0].service_tier, 'standard');
    assert.deepEqual(records[0].usage, usage);

    const codexSessionsDir = path.join(home, 'sessions');
    writeRollout(codexSessionsDir, jobs[0]);
    const options = { cospanHome: home, workspace: repo, days: 7 };
    assert.equal(collectCodexStats(options).total_jobs, count);
    const stats = collectCodexStats({ ...options, includeCodexSessions: true, codexSessionsDir });
    assert.equal(stats.total_jobs, count);
    assert.deepEqual(stats.by_status, { done: count - 3, attention: 1, canceled: 1, error: 1 });
    assert.equal(stats.workspaces.length, 1);
    assert.equal(stats.workspaces[0].cwd, repo);
    assert.equal(stats.compliance.disable_notify_known, count);
    assert.equal(stats.compliance.disable_notify_count, 1);
    assert.equal(stats.tokens.input_tokens, count * 100);
    assert.equal(stats.tokens.cached_input_tokens, count * 25);
    assert.equal(stats.tokens.output_tokens, count * 12);
    const sessions = stats.codex_sessions;
    assert.equal(sessions.tracked_by_cospan.session_count, 1);
    assert.equal(sessions.direct_codex_exec.session_count, 0);
    assert.equal(sessions.deduplicated_count, 1);
    assert.equal(sessions.combined.session_count, count);
    assert.equal(sessions.combined.total_tokens, count * 112);
  }));

test('upgrade preserves evicted jobs even when the second worker appends first', (t) =>
  withTempWorkspace(({ repo, home }) => {
    const dir = workspaceStateDir(repo);
    const prior = Array.from({ length: MAX_RETAINED_JOBS }, (_, i) => ({
      id: `prior-${i}`,
      target: 'codex',
      cwd: repo,
      status: 'done',
      usage,
    }));
    const next = {
      id: 'next',
      target: 'codex',
      cwd: repo,
      status: 'running',
      pid: process.pid,
      result_file: path.join(dir, 'jobs', 'next.result.md'),
    };
    const second = {
      ...next,
      id: 'second',
      result_file: path.join(dir, 'jobs', 'second.result.md'),
    };
    updateState((state) => state.jobs.push(...prior, next, second), repo);
    const history = path.join(dir, 'history.jsonl');
    const open = fs.openSync;
    let delayed = false;
    const hook = t.mock.method(fs, 'openSync', (file, ...args) => {
      if (!delayed && file === history) {
        delayed = true;
        finishJob(second.id, 'second answer', { status: 'done', usage }, repo);
      }
      return open(file, ...args);
    });
    finishJob(next.id, 'answer', { status: 'done', usage }, repo);
    hook.mock.restore();
    assert.equal(loadState(repo).jobs[0].id, 'prior-2');
    const lines = fs.readFileSync(history, 'utf8').trim().split('\n');
    assert.equal(JSON.parse(lines[0]).id, second.id);
    assert.equal(lines.length, MAX_RETAINED_JOBS + 2);
    const stats = collectCodexStats({ cospanHome: home });
    assert.equal(stats.total_jobs, MAX_RETAINED_JOBS + 2);
    assert.equal(stats.tokens.input_tokens, (MAX_RETAINED_JOBS + 2) * 100);
  }));

test('stats prefer state and skip duplicate, corrupt and interrupted ledger records', () =>
  withTempWorkspace(({ repo, home }) => {
    const dir = workspaceStateDir(repo);
    const history = path.join(dir, 'history.jsonl');
    const prior = { id: 'prior', target: 'codex', cwd: repo, status: 'done', usage };
    const current = {
      ...prior,
      id: 'current',
      status: 'running',
      pid: process.pid,
      result_file: path.join(dir, 'jobs', 'current.result.md'),
    };
    const line = JSON.stringify(prior);
    fs.writeFileSync(history, `${line}\n{bad\n${line}\n{"id":`);
    updateState((state) => state.jobs.push(current), repo);
    finishJob(current.id, 'answer', { status: 'done' }, repo);
    updateState((state) => {
      state.jobs[0].usage = { ...usage, input_tokens: 200 };
    }, repo);
    fs.appendFileSync(history, 'null\n{}\n{"target":"codex","status":"done"}\n{');
    const stats = collectCodexStats({ cospanHome: home });
    assert.equal(stats.total_jobs, 2);
    assert.equal(stats.tokens.input_tokens, 300);
    fs.writeFileSync(path.join(dir, 'state.json'), '{corrupt');
    const recovered = collectCodexStats({
      cospanHome: home,
      includeCodexSessions: true,
      codexSessionsDir: path.join(home, 'sessions'),
    });
    assert.equal(recovered.total_jobs, 2);
    assert.equal(recovered.tokens.input_tokens, 200);
  }));

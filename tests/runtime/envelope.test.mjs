import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectLocalRuntime, gitPorcelain, wrapPrompt } from '../../src/runtime/jobs/envelope.mjs';
import { rmTree } from '../helpers/windows.mjs';

test('Git discovery distinguishes a scratch directory from a damaged parent checkout', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-git-discovery-'));
  t.after(() => rmTree(dir));
  const nested = path.join(dir, 'nested');
  fs.mkdirSync(nested);
  const logs = t.mock.method(process.stderr, 'write', () => true);
  assert.equal(gitPorcelain(nested), undefined);
  assert.equal(logs.mock.callCount(), 0);
  fs.mkdirSync(path.join(dir, '.git'));
  assert.equal(gitPorcelain(nested), null);
  assert.match(logs.mock.calls[0].arguments[0], /git status failed \(exit 128\)/);
});

test('detectLocalRuntime finds repo-relative Python and Node hints without subprocesses', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-runtime-hints-'));
  t.after(() => rmTree(dir));
  assert.deepEqual(detectLocalRuntime(dir, 'darwin'), []);
  fs.mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.venv', 'bin', 'pytest'), '');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  assert.deepEqual(detectLocalRuntime(dir, 'darwin'), ['.venv/bin/pytest', 'package.json']);

  const winDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-runtime-win-'));
  t.after(() => rmTree(winDir));
  fs.mkdirSync(path.join(winDir, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(winDir, '.venv', 'Scripts', 'python.exe'), '');
  assert.deepEqual(detectLocalRuntime(winDir, 'win32'), ['.venv/Scripts/python.exe']);
});

test('wrapPrompt injects execution/audit budgets and skips them for raw/creative/worktree', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-envelope-'));
  t.after(() => rmTree(dir));
  fs.mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.venv', 'bin', 'pytest'), '');

  const rw = wrapPrompt({
    prompt: 'Implement module',
    cwd: dir,
    branch: 'main',
    readonly: false,
  });
  assert.match(rw, /Execution budget: batch all edits before running tests/u);
  assert.match(rw, /throwaway smoke\/hash scripts/u);
  if (process.platform !== 'win32') {
    assert.match(rw, /Local runtime hints: \.venv\/bin\/pytest/u);
  }

  const ro = wrapPrompt({
    prompt: 'Design review',
    cwd: dir,
    branch: 'main',
    readonly: true,
  });
  assert.match(ro, /Read-only budget: inspect target files\/diffs directly/u);
  assert.doesNotMatch(ro, /Execution budget:|P0\/P1 findings.*only/u);

  const wt = wrapPrompt({
    prompt: 'Parallel build',
    cwd: dir,
    branch: 'main',
    readonly: false,
    worktree: true,
  });
  assert.doesNotMatch(wt, /Local runtime hints:/u);
  assert.match(wt, /Execution budget:/u);

  const cont = wrapPrompt({
    prompt: 'Fix test',
    cwd: dir,
    readonly: false,
    isContinuation: true,
  });
  assert.match(cont, /batch edits, run targeted verification once/u);

  assert.equal(wrapPrompt({ prompt: 'raw', cwd: dir, raw: true }), 'raw');
  const creative = wrapPrompt({ prompt: 'build 3d', cwd: dir, creative: true });
  assert.doesNotMatch(creative, /Execution budget:|Local runtime hints:/u);
});

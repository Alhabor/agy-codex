import test from 'node:test';
import assert from 'node:assert/strict';
import { listWorkspaceBoard, readBoardJobDetail } from '../../src/hosts/sidebar/state.mjs';
import { seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';
import {
  withBoardDom,
  liveReaderJob,
  jobListing,
  readerDetail,
  settle,
} from '../helpers/board-dom.mjs';

test('board cards and detail expose the driver resume command only with a session', async () => {
  await withTempWorkspace(async ({ repo }) => {
    const job = { target: 'codex', cwd: repo, status: 'done' };
    seedTrajectory(repo, [
      { ...job, id: 'pending', status: 'running', pid: process.pid },
      { ...job, id: 'finished', conversation_id: 'thread-01' },
      { ...job, id: 'other', target: 'agy', conversation_id: 'thread-02' },
    ]);
    const cards = listWorkspaceBoard(repo).jobs;
    const command = (id) => cards.find((card) => card.id === id).resume_command;
    assert.equal(command('pending'), null);
    assert.equal(command('finished'), 'codex resume thread-01');
    assert.equal(command('other'), 'agy --conversation thread-02');
    assert.equal(readBoardJobDetail(repo, 'finished').job.resume_command, command('finished'));
  });
});

test('Codex takeover copies the live or finished session without inserting a draft', async () => {
  await withBoardDom(async ({ CospanBoard, container, copied, doc, timeouts, window }) => {
    let job = { ...liveReaderJob(), id: 'codex-run-1', target: 'codex' };
    const drafts = [];
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => [job]),
      fetchDetail: async () => readerDetail(job),
      prefillInput: (text) => drafts.push(text),
    });
    await settle();
    container.querySelector('.cospan-task-summary').click();
    await settle();
    const button = container.querySelector('.cospan-resume-btn');
    assert.equal(button.hidden, true);

    const command = 'codex resume thread-03';
    job = { ...job, conversation_id: 'thread-03', resume_command: command };
    await board.refresh();
    assert.equal(button.hidden, false);
    assert.match(button.title, /Copy even while running.*finish or pause/);
    assert.match(button.title, /cospan cancel <job-id>.*stop before.*codex resume <id>/);
    button.click(); // No navigator.clipboard in jsdom, exercise execCommand.
    await settle();
    assert.deepEqual(copied, [command]);
    assert.equal(button.textContent, 'Copied!');
    [...timeouts.values()].find(({ ms }) => ms === 1500).cb();
    assert.equal(button.textContent, 'Copy codex resume');

    job = { ...job, status: 'done' };
    await board.refresh();
    assert.equal(button.hidden, false);
    doc.execCommand = undefined;
    button.click();
    await settle();
    const fallback = container.querySelector('.cospan-resume-fallback');
    assert.equal(fallback.value, command);
    assert.equal(doc.querySelector('textarea'), null);
    fallback.blur();
    assert.equal(fallback.isConnected, false);
    window.navigator.clipboard = { writeText: async (text) => copied.push(text) };
    button.click();
    await settle();
    assert.deepEqual(copied, [command, command]);
    assert.deepEqual(drafts, []);
    board.destroy();
  });
});

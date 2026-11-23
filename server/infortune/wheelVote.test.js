import test from 'node:test';
import assert from 'node:assert/strict';
import { createWheelVoteRepository } from './wheelVoteRepository.js';
import { registerWheelVoteRoutes } from './registerWheelVoteRoutes.js';
import { normalizeWheelVote, countWheelVotes } from '../../shared/wheelVote.js';
import { createWheelVoteController } from '../../src/features/wheelVote/createWheelVoteController.js';

function harness() {
  const routes = new Map();
  registerWheelVoteRoutes({ get: (path, handler) => routes.set(`GET ${path}`, handler), post: (path, handler) => routes.set(`POST ${path}`, handler) });
  return async (method, { id = 2, body, admin = false, headers = {} } = {}) => {
    const result = { status: 200, headers: {} };
    const response = { status(code) { result.status = code; return this; }, json(value) { result.body = value; }, setHeader(key, value) { result.headers[key] = value; } };
    await routes.get(`${method} /api/${admin ? 'dev/infortune/votes' : 'infortune/vote'}`)({
      account: id ? { id, usernameDisplay: `Joueur ${id}` } : null, body, headers: { 'content-type': 'application/json', ...headers },
    }, response);
    return result;
  };
}

test('the retired poll is closed for everyone and no longer exposes results', async () => {
  const request = harness();
  for (const id of [null, 1, 2, 3]) {
    for (const method of ['GET', 'POST']) {
      const response = await request(method, { id, body: { status: 'voted', choices: [1, 3] } });
      assert.equal(response.status, 200);
      assert.equal(response.body.closed, true);
      assert.equal(response.body.eligible, false);
      assert.equal(response.body.vote, null);
      assert.equal(response.headers['Cache-Control'], 'no-store');
    }
    const results = await request('GET', { id, admin: true });
    assert.equal(results.status, 410);
    assert.equal(results.body.error, 'vote_closed');
    assert.equal(results.body.entries, undefined);
    assert.equal(results.body.totals, undefined);
  }
});

test('archived responses remain readable and closed requests cannot replace or erase them', async () => {
  let time = 100;
  const repository = createWheelVoteRepository({ filename: ':memory:', now: () => time });
  try {
    const request = harness(), vote = { status: 'voted', choices: [8, 2, 2], suggestion: '  Une roue le dimanche.  ' };
    await repository.save({ id: 2, usernameDisplay: 'Joueur 2' }, vote);
    await repository.save({ id: 1, usernameDisplay: 'Joueur 1' }, { status: 'skipped', choices: [] });
    const entries = await repository.list();
    assert.equal(entries.length, 2);
    assert.deepEqual(countWheelVotes(entries).map(option => option.count), [0, 1, 0, 0, 0, 0, 0, 1]);
    assert.equal(entries[1].suggestion, 'Une roue le dimanche.');
    time = 200;
    await request('POST', { body: { status: 'voted', choices: [4] } });
    await request('POST', { body: { status: 'skipped', choices: [] } });
    await request('GET'); await request('GET', { id: 1, admin: true });
    assert.deepEqual(await repository.list(), entries);
  } finally { await repository.close(); }
});

test('invalid ballots and empty or oversized suggestions cannot be saved', async () => {
  const repository = createWheelVoteRepository({ filename: ':memory:' });
  try {
    for (const value of [null, {}, { status: 'voted', choices: [] }, { status: 'voted', choices: [9] },
      { status: 'voted', choices: ['1'] }, { status: 'skipped', choices: [1] },
      { status: 'voted', choices: [8] }, { status: 'voted', choices: [8], suggestion: '  ' },
      { status: 'voted', choices: [8], suggestion: 'x'.repeat(2001) }]) {
      assert.throws(() => normalizeWheelVote(value));
      await assert.rejects(repository.save({ id: 1 }, value));
    }
    assert.equal((await repository.list()).length, 0);
  } finally { await repository.close(); }
});

test('old clients neither reopen the retired poll nor get stuck submitting an already-open ballot', async () => {
  const request = harness();
  let closed = false;
  const controller = createWheelVoteController({ api: async (_url, { vote } = {}) => closed
    ? (await request(vote ? 'POST' : 'GET', { body: vote })).body : { eligible: true, vote: null } });
  try {
    controller.setAccount(1); await new Promise(resolve => setImmediate(resolve));
    assert.equal(controller.store.getState().open, true);
    closed = true;
    await controller.submit({ status: 'voted', choices: [1] });
    assert.equal(controller.store.getState().open, false);
    assert.equal(controller.store.getState().error, '');
    controller.setAccount(2); await new Promise(resolve => setImmediate(resolve));
    assert.equal(controller.store.getState().eligible, false);
    assert.equal(controller.store.getState().open, false);
    controller.edit(); assert.equal(controller.store.getState().open, false);
  } finally { controller.dispose(); }
});

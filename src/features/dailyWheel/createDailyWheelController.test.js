import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyWheelController } from './createDailyWheelController.js';

function harness() {
  let id = 0, time = Date.parse('2026-11-21T12:00:00Z'); const jobs = new Map(), calls = [], balances = [];
  const timers = { setTimeout(fn, delay) { jobs.set(++id, { fn, delay }); return id; }, clearTimeout(key) { jobs.delete(key); } };
  const controller = createDailyWheelController({ timers, now: () => time,
    documentTarget: new EventTarget(), onBalance: value => balances.push(value),
    api: options => new Promise((resolve, reject) => calls.push({ options, resolve, reject })) });
  const stop = controller.start();
  return { controller, jobs, calls, balances, stop, setTime(value) { time = value; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const ready = { ok: true, dateId: '2026-11-21', played: false, reward: null };
const reward = { amount: 500, sectorIndex: 18, spin: { angle: 1, velocity: 12 } };

test('double clicks and status refreshes cannot overlap a claim; closing preserves the paid receipt', async () => {
  const h = harness(); h.calls[0].resolve(ready); await flush();
  void h.controller.claim(); void h.controller.claim(); void h.controller.refresh();
  assert.equal(h.calls.length, 2);
  h.controller.finishPresentation();
  h.calls[1].resolve({ ...ready, played: true, reward, balance: 600 }); await flush();
  assert.equal(h.controller.store.getState().presentation, null);
  assert.deepEqual(h.controller.store.getState().reward, reward);
  assert.deepEqual(h.balances, [600]);
  void h.controller.claim(); assert.equal(h.calls.length, 2);
  h.stop(); assert.equal(h.jobs.size, 0);
});

test('manual release sends only its velocity and cannot double-claim with the automatic button', async () => {
  const h = harness(); h.calls[0].resolve(ready); await flush();
  void h.controller.claim({ velocity: -12, quality: { bonus: 100 }, amount: 500 });
  void h.controller.claim();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].options.velocity, -12);
  assert.equal(h.calls[1].options.quality, undefined);
  assert.equal(h.calls[1].options.amount, undefined);
  h.calls[1].resolve({ ...ready, played: true, reward, balance: 600 }); await flush();
  assert.deepEqual(h.controller.store.getState().presentation, reward);
  h.stop();
});

test('a lost reply recovers the existing reward without another claim and disposed accounts ignore late replies', async () => {
  const h = harness(); h.calls[0].resolve(ready); await flush();
  void h.controller.claim(); h.calls[1].reject(Error('network')); await flush();
  assert.equal(h.controller.store.getState().error, 'network');
  void h.controller.refresh(); h.calls[2].resolve({ ...ready, played: true, reward, balance: 600 }); await flush();
  assert.equal(h.calls[2].options.claim, false);
  assert.deepEqual(h.controller.store.getState().reward, reward);
  void h.controller.refresh(); h.stop();
  assert.equal(h.calls[3].options.signal.aborted, true);
  h.calls[3].resolve({ ...ready, balance: 9999 }); await flush();
  assert.deepEqual(h.balances, [600]); assert.equal(h.jobs.size, 0);
});

test('a spin finishing after Paris midnight refreshes the new day without spending its allowance', async () => {
  const h = harness(); h.calls[0].resolve(ready); await flush();
  void h.controller.claim(); h.calls[1].resolve({ ...ready, reward, played: true }); await flush();
  h.setTime(Date.parse('2026-11-21T23:00:00Z'));
  for (const [id, job] of [...h.jobs]) { h.jobs.delete(id); job.fn(); }
  assert.equal(h.calls.length, 2, 'midnight does not interrupt an active presentation');
  h.controller.finishPresentation();
  assert.equal(h.calls[2].options.claim, false);
  h.calls[2].resolve({ ...ready, dateId: '2026-11-22' }); await flush();
  assert.equal(h.controller.store.getState().reward, null);
  assert.equal(h.controller.store.getState().dateId, '2026-11-22');
  h.stop(); assert.equal(h.jobs.size, 0);
});

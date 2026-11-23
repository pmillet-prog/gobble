import test from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { DAILY_WHEEL_SCHEMA, dailyWheelReward, drawDailyWheelSpin } from './dailyWheelReward.js';
import { DAILY_WHEEL_SECTORS, dailyWheelDate, nextDailyWheelReset } from '../../shared/dailyWheel.js';
import { runSerializedSqliteWrite, runSqliteImmediateTransaction } from '../sqliteQueue.js';
import { createWheelController } from '../../src/features/infortune/createWheelController.js';
import { NEEDLE_PAWL } from '../../src/features/infortune/wheelPawlModels.js';
import { registerDailyWheelRoutes } from './registerDailyWheelRoutes.js';

test('concurrent daily claims, reconnects and a fresh service share one atomic wallet receipt', async t => {
  const db = await open({ filename: ':memory:', driver: sqlite3.Database }); t.after(() => db.close());
  await db.exec(`${DAILY_WHEEL_SCHEMA}
    CREATE TABLE profiles (installId TEXT PRIMARY KEY, balance INTEGER);
    INSERT INTO profiles VALUES ('1', 100), ('2', 900);
    CREATE TABLE ledger (installId TEXT, delta INTEGER, reason TEXT);`);
  let time = Date.parse('2026-11-21T22:59:59Z'), fail = false, draws = 0;
  const deps = { db, now: () => time, draw: () => { draws++; return { amount: 500, sectorIndex: 18, spin: { angle: 1, velocity: 12 } }; },
    readProfile: id => db.get('SELECT * FROM profiles WHERE installId = ?', id),
    updateProfile: (id, value) => db.run('UPDATE profiles SET balance = ? WHERE installId = ?', value.balance, id),
    ledger: async (id, delta, reason) => { if (fail) throw Error('disk failure'); await db.run('INSERT INTO ledger VALUES (?, ?, ?)', id, delta, reason); } };
  const invoke = value => runSerializedSqliteWrite(() => runSqliteImmediateTransaction(db, () => dailyWheelReward(deps, { userId: 1, expectedDate: dailyWheelDate(time), ...value })));
  assert.equal((await invoke({})).played, false);
  const receipts = await Promise.all(Array.from({ length: 8 }, () => invoke({ claim: true })));
  assert.equal(receipts.filter(r => r.claimed).length, 1);
  assert.equal(draws, 1);
  assert.ok(receipts.every(r => r.reward.amount === 500 && r.balance === 600));
  const restored = await runSqliteImmediateTransaction(db, () => dailyWheelReward({ ...deps }, { userId: 1 }));
  assert.deepEqual(restored.reward, receipts[0].reward);
  assert.equal((await deps.readProfile('2')).balance, 900);
  assert.equal((await db.get('SELECT count(*) AS n FROM ledger')).n, 1);
  time += 1000;
  assert.equal((await invoke({ claim: true, expectedDate: '2026-11-21' })).error, 'day_changed');
  assert.equal((await invoke({})).played, false);
  fail = true;
  await assert.rejects(invoke({ claim: true }), /disk failure/);
  assert.equal((await invoke({})).played, false);
  assert.equal((await deps.readProfile('1')).balance, 600);
  fail = false;
  assert.equal((await invoke({ claim: true })).balance, 1100);
  assert.equal((await invoke({ claim: true, userId: 2 })).balance, 1400);
  assert.equal((await invoke({ userId: 0 })).error, 'auth_required');
});

test('the server spin replays to the exact paid sector at different client frame rates', () => {
  const reached = new Set();
  for (let wedge = 0; wedge < 24; wedge++) {
    let n = 0;
    const reward = drawDailyWheelSpin(max => n++ === 0 ? wedge : 1500);
    reached.add(reward.sectorIndex);
    let time = 0, callback, result;
    const controller = createWheelController({ pawlModel: NEEDLE_PAWL, pegRadius: 1.3,
      readSectors: () => DAILY_WHEEL_SECTORS, inputLocked: true, catchUpElapsed: true,
      now: () => time, requestFrame: fn => { callback = fn; return 1; }, cancelFrame: () => { callback = null; },
      onResult: value => { result = value; } });
    controller.initialize();
    assert.equal(controller.playRecordedSpin(reward.spin), true);
    assert.equal(controller.playRecordedSpin(reward.spin), false);
    const fps = [30, 60, 144][wedge % 3];
    for (let frame = 0; !result && frame < 60 * fps; frame++) { time += 1000 / fps; const next = callback; callback = null; next?.(time); }
    assert.equal(result?.index, reward.sectorIndex);
    assert.equal(result?.amount, reward.amount);
    assert.equal(result.launchQuality, undefined);
    assert.equal(callback, null);
    controller.dispose();
  }
  assert.equal(reached.size, 24);
  assert.ok(DAILY_WHEEL_SECTORS.every(s => s.kind === 'amount' && s.amount >= 10 && s.amount <= 500));
  assert.deepEqual(DAILY_WHEEL_SECTORS.filter(s => s.golden).map(s => s.amount), [500]);
});

test('Paris midnight renews the allowance across both daylight-saving changes', () => {
  for (const [date, expectedHours] of [['2026-03-28T23:00:00Z', 23], ['2026-10-24T22:00:00Z', 25], ['2026-11-20T23:00:00Z', 24]]) {
    const now = Date.parse(date), reset = nextDailyWheelReset(now);
    assert.equal((reset - now) / 3600000, expectedHours);
    assert.equal(dailyWheelDate(reset - 1), dailyWheelDate(now));
    assert.notEqual(dailyWheelDate(reset), dailyWheelDate(now));
  }
});

test('manual speed and direction retain all 24 outcomes without any quality bonus', () => {
  for (const velocity of [6.5, -12, 18, -9999]) {
    const reached = new Set();
    for (let wedge = 0; wedge < 24; wedge++) {
      const result = drawDailyWheelSpin(() => wedge, velocity);
      reached.add(result.sectorIndex);
      assert.equal(result.spin.velocity, Math.sign(velocity) * Math.min(18, Math.abs(velocity)));
      assert.equal(result.amount, DAILY_WHEEL_SECTORS[result.sectorIndex].amount);
      assert.equal(result.quality, undefined);
    }
    assert.equal(reached.size, 24, `all sectors remain possible at velocity ${velocity}`);
  }
});

test('HTTP routes require an account and ignore forged winners, amounts and identities', async () => {
  const handlers = {}, calls = []; let account = { id: 7 };
  registerDailyWheelRoutes({ get: (url, fn) => { handlers.GET = fn; }, post: (url, fn) => { handlers.POST = fn; } }, {
    readAccount: async () => account, persistence: { dailyWheel: async value => { calls.push(value); return { ok: true }; } },
  });
  async function request(headers, body) {
    let status = 200, payload;
    const response = { setHeader() {}, status(value) { status = value; return this; }, json(value) { payload = value; } };
    await handlers.POST({ headers, body }, response); return { status, payload };
  }
  await request({ 'content-type': 'application/json' }, { dateId: '2026-11-21', userId: 99, amount: 999999, sectorIndex: 18 });
  assert.deepEqual(calls, [{ userId: 7, claim: true, expectedDate: '2026-11-21' }]);
  await request({ 'content-type': 'application/json' }, { dateId: '2026-11-21', velocity: -12, angle: 0, quality: { bonus: 100 }, amount: 500 });
  assert.deepEqual(calls[1], { userId: 7, claim: true, expectedDate: '2026-11-21', velocity: -12 });
  assert.equal((await request({ 'sec-fetch-site': 'cross-site' }, {})).status, 403);
  assert.equal((await request({}, {})).status, 415);
  account = null;
  assert.equal((await request({}, {})).status, 401);
  assert.equal(calls.length, 2);
});

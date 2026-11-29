import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournamentWheelSchedule, tournamentWheelSlot } from './tournamentWheelSchedule.js';
import { infortuneRoundPolicy } from '../../shared/infortuneIntermission.js';

test('only the first tournament of each Paris hour has all four wheels', () => {
  let saved = {}, writes = 0;
  const options = { startedAt: Date.parse('2026-11-21T00:00:00Z'),
    read: () => saved, write: value => { saved = value; writes++; } };
  let schedule = createTournamentWheelSchedule(options);
  const room = { id: 'main', tournament: { id: 'odd' } };
  const choose = (id, date, enabled = true) => {
    room.tournament = { id };
    return schedule.select(room, { enabled, now: Date.parse(date) });
  };
  assert.equal(choose('odd', '2026-11-21T00:59:59Z'), false);
  assert.equal(choose('first', '2026-11-21T01:00:00Z'), true);
  for (let round = 1; round <= 4; round++) assert.ok(infortuneRoundPolicy({ enabled: room.tournament.wheelEnabled, round, totalRounds: 5 }));
  assert.equal(schedule.select(room, { enabled: false, now: Date.parse('2026-11-21T02:15:00Z') }), true, 'choice stays fixed across hour boundaries');
  assert.equal(writes, 1);
  assert.equal(choose('second', '2026-11-21T01:25:00Z'), false);
  assert.equal(infortuneRoundPolicy({ enabled: room.tournament.wheelEnabled, round: 1, totalRounds: 5 }), null);
  schedule = createTournamentWheelSchedule({ ...options, startedAt: Date.parse('2026-11-21T01:30:00Z') });
  assert.equal(choose('after-restart', '2026-11-21T01:40:00Z'), false);
  assert.equal(choose('odd-hour-first', '2026-11-21T02:10:00Z'), true);
  assert.equal(choose('odd-hour-second', '2026-11-21T02:40:00Z'), false);
  assert.equal(choose('disabled', '2026-11-21T03:05:00Z', false), false);
  assert.equal(choose('next-slot', '2026-11-21T03:20:00Z'), true);
  assert.equal(schedule.select({ id: 'other-room', tournament: { id: 'other' } }, { enabled: true, now: Date.parse('2026-11-21T03:20:00Z') }), true);
  assert.equal(choose('midnight', '2026-11-21T23:00:00Z'), true);
});

test('startup skips its unused slot in every room until the next hour', () => {
  for (const saved of [{}, { main: { slot: '2026-11-21T20', tournamentId: 'previous' } }]) {
    const writes = [];
    const schedule = createTournamentWheelSchedule({ startedAt: Date.parse('2026-11-21T21:17:00Z'),
      read: () => saved, write: value => writes.push(value) });
    const choose = (roomId, id, date) => schedule.select({ id: roomId, tournament: { id } },
      { enabled: true, now: Date.parse(date) });
    assert.equal(choose('main', 'startup', '2026-11-21T21:18:00Z'), false);
    assert.equal(choose('main', 'later', '2026-11-21T21:50:00Z'), false);
    assert.equal(choose('other', 'other-startup', '2026-11-21T21:55:00Z'), false);
    assert.equal(writes.length, 0, 'skipping startup must not reserve a wheel tournament');
    assert.equal(choose('main', 'odd', '2026-11-21T22:15:00Z'), true);
    assert.equal(choose('main', 'midnight', '2026-11-21T23:05:00Z'), true);
    assert.equal(choose('main', 'after-midnight', '2026-11-21T23:25:00Z'), false);
  }
});

test('crossing 22:00 keeps the current tournament classic and selects the next tournament after it finishes', () => {
  let saved = {};
  const schedule = createTournamentWheelSchedule({ startedAt: Date.parse('2026-11-21T20:30:00Z'),
    read: () => saved, write: value => { saved = value; } });
  const room = { id: 'main', tournament: { id: 'in-progress' } };
  assert.equal(schedule.select(room, { enabled: true, now: Date.parse('2026-11-21T20:59:00Z') }), false);
  assert.equal(schedule.select(room, { enabled: true, now: Date.parse('2026-11-21T21:00:00Z') }), false);
  assert.equal(schedule.select(room, { enabled: true, now: Date.parse('2026-11-21T21:20:00Z') }), false);
  assert.deepEqual(saved, {}, 'the ongoing tournament must not consume the next slot');
  room.tournament = { id: 'next-tournament' };
  assert.equal(schedule.select(room, { enabled: true, now: Date.parse('2026-11-21T21:25:00Z') }), true);
  assert.equal(saved.main.tournamentId, 'next-tournament');
});

test('the first selection uses the server startup time even if no tournament starts before the next hour', () => {
  const schedule = createTournamentWheelSchedule({ startedAt: Date.parse('2026-11-21T20:59:00Z'),
    read: () => ({}), write() {} });
  assert.equal(schedule.select({ id: 'main', tournament: { id: 'first' } },
    { enabled: true, now: Date.parse('2026-11-21T21:10:00Z') }), true);
});

test('summer time and the repeated autumn hour use Paris calendar slots', () => {
  assert.equal(tournamentWheelSlot(Date.parse('2026-07-01T00:00:00Z')), '2026-07-01T02');
  assert.equal(tournamentWheelSlot(Date.parse('2026-03-29T01:00:00Z')), '2026-03-29T03');
  assert.equal(tournamentWheelSlot(Date.parse('2026-10-25T00:30:00Z')), '2026-10-25T02');
  assert.equal(tournamentWheelSlot(Date.parse('2026-10-25T01:30:00Z')), '2026-10-25T02');
});

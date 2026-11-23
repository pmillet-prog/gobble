import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSessionHandlers } from '../realtime/registerSessionHandlers.js';
import { buildPlaytimeBlockedResponse } from './playtimeLimitService.js';
import { enforcePlaytimeLimitsBetweenTournaments } from './tournamentPlaytime.js';
import { scheduleFinaleBreak } from '../infortune/scheduleFinaleBreak.js';

function harness({ sameSocket = false } = {}) {
  const handlers = new Map();
  const identity = { userId: 1, installId: 'install-1' };
  const player = { ...identity, nick: 'Test', connected: true, lastActivityAt: Date.now() };
  const room = {
    id: 'room-4x4', players: new Map([['socket-1', player]]), nickToInstallId: new Map(),
    tournament: { id: 't1', currentRound: 2 },
    currentRound: { id: 100, tournamentId: 't1', tournamentRound: 2, training: false },
    breakState: null,
  };
  const status = { active: true, exhausted: true, remainingMs: 0 };
  const notices = [];
  const noop = () => {};
  const socket = { id: sameSocket ? 'socket-1' : 'socket-2', data: {},
    on: (event, handler) => handlers.set(event, handler), join: noop, emit: noop };
  registerSessionHandlers(socket, {
    NICK_MAX_LEN: 25,
    requireSocketPlayerIdentity: () => identity,
    getActiveModerationBan: () => null,
    getPlaytimeLimitStatus: () => status,
    buildPlaytimeBlockedResponse,
    getRoom: roomId => roomId === room.id ? room : null,
    isMaintenanceModeActive: () => false,
    isRoundActive: () => true,
    findPlayerByInstallId: (target, installId) => {
      for (const [socketId, entry] of target.players) {
        if (entry.installId === installId) return { socketId, player: entry };
      }
      return null;
    },
    clearPendingDisconnect: noop, clearPlayerAfkTimer: noop, schedulePlayerAfkTransition: noop,
    io: { sockets: { sockets: new Map() } },
    persistenceClient: { upsertVocabularyProfile: noop }, refreshInstallDuelCache: async () => {},
    joinSocketToChatRoom: noop, emitPlayers: noop, emitTournamentLobby: noop,
    emitMedals: noop, emitRoomsStats: noop, ensurePlayerInRound: noop,
    buildSessionSnapshot: () => ({ roomId: room.id, round: room.currentRound, breakState: room.breakState }),
    cleanupExpiredMedals: noop, normalizeInstallId: value => value,
    isBotToken: () => false, getTeamForInstallCached: () => null, getTeamDot: () => '',
    pushSystemChatMessage: noop, markPresenceJoinAnnounced: noop,
    appendConnectionLog: noop, getClientIpFromSocket: () => '',
  });
  async function request(event, payload = {}) {
    let response;
    await handlers.get(event)({ roomId: room.id, nick: player.nick, ...payload }, value => { response = value; });
    return response;
  }
  function enforce() {
    enforcePlaytimeLimitsBetweenTournaments(room, {
      getPlaytimeLimitStatus: userId => userId === identity.userId ? status : null,
      isBotToken: token => token === 'bot',
      removeSocketPlayerFromRoom(target, socketId, notice) {
        target.players.delete(socketId);
        notices.push({ socketId, notice });
      },
    });
  }
  return { room, player, identity, status, request, enforce, notices, socket };
}

const phases = {
  'classic round': () => {},
  'wheel round': room => { room.currentRound.infortuneGame = {}; },
  'collective wheel closing': room => { room.breakState = { breakKind: 'between_rounds', infortune: {} }; },
  'preparing the next round': room => {
    room.currentRound = null;
    room.roundStartPending = true;
    room.roundPreparingSnapshot = { tournament: { id: 't1', round: 3 } };
  },
  'wheel finale': room => {
    room.breakState = { breakKind: 'tournament_end' };
    room.infortuneFinale = { publicSnapshot: () => ({ tournamentId: 't1', phase: 'playing' }) };
  },
  'podium after tournament reset': room => {
    room.tournament = { id: 't2', currentRound: 0 };
    room.breakState = { breakKind: 'tournament_end', tournamentSummary: { id: 't1' } };
  },
};

for (const [phase, prepare] of Object.entries(phases)) {
  test(`zero remaining time preserves synchronization and reconnect during ${phase}`, async () => {
    for (const mode of ['sync', 'takeover', 'login']) {
      const h = harness({ sameSocket: mode === 'sync' });
      prepare(h.room);
      const response = await h.request(mode === 'login' ? 'login' : 'session:resume', {
        takeover: mode === 'takeover', automaticResume: true,
      });
      assert.equal(response.ok, true, mode);
      assert.equal(response.playtimeLimit.remainingMs, 0, 'finishing does not refill the clock');
      if (mode !== 'login') assert.equal(response.attached, true);
      assert.equal(h.room.players.size, 1);
      assert.equal(h.room.players.get(h.socket.id).userId, h.identity.userId);
    }
  });
}

const denied = {
  'new player': h => h.room.players.clear(),
  'another account on the same device': h => { h.identity.userId = 2; },
  'another device with no retained session': h => { h.identity.installId = 'install-2'; h.room.players.clear(); },
  'inter-tournament lobby': h => { h.room.currentRound = null; },
  'lobby countdown before the first round': h => { h.room.currentRound = null; h.room.tournamentLobby = { countdownEndsAt: Date.now() + 5000 }; },
  'shared training round': h => { h.room.currentRound.training = true; },
  'standalone training presence': h => { h.player.standaloneTraining = { sessionId: 'training' }; },
  'training observer': h => { h.player.trainingPresenceOnly = true; },
};
for (const [reason, prepare] of Object.entries(denied)) {
  test(`zero remaining time still blocks ${reason}`, async () => {
    for (const event of ['session:resume', 'login']) {
      const h = harness();
      prepare(h);
      const before = [...h.room.players.entries()];
      const response = await h.request(event, { takeover: true, automaticResume: true });
      assert.equal(response.error, 'playtime_limit_exhausted', event);
      assert.deepEqual([...h.room.players.entries()], before, 'denial cannot attach a new socket');
    }
  });
}

test('the limit expiring mid-tournament only removes the player after the wheel finale and podium', async () => {
  const h = harness({ sameSocket: true });
  h.status.exhausted = false;
  h.status.remainingMs = 1000;
  assert.equal((await h.request('login')).ok, true);
  h.status.exhausted = true;
  h.status.remainingMs = 0;
  h.room.breakState = { breakKind: 'tournament_end', tournamentSummaryAt: 10000 };
  const finale = { publicSnapshot: () => ({ tournamentId: 't1', podiumAt: 10000 }) };
  h.room.infortuneFinale = finale;
  let finish;
  let delay;
  const scheduler = scheduleFinaleBreak({
    room: h.room, finale, afterPodiumMs: 17500, now: () => 1000, publish() {},
    timers: { setTimeout(fn, ms) { finish = fn; delay = ms; return 1; }, clearTimeout() {} },
    enterLobby(room) {
      room.currentRound = null;
      room.breakState = null;
      h.enforce();
    },
  });
  try {
    assert.equal((await h.request('session:resume')).ok, true);
    scheduler.update({ tournamentId: 't1', podiumAt: 3000 });
    h.room.tournament = { id: 't2', currentRound: 0 };
    assert.equal(delay, 19500, 'early wheel completion still preserves the entire podium');
    assert.equal((await h.request('session:resume')).ok, true);
    assert.equal(h.notices.length, 0);
    finish();
    assert.equal(h.room.players.size, 0);
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].notice.type, 'playtime_limit');
    assert.equal((await h.request('session:resume')).error, 'playtime_limit_exhausted');
    h.room.currentRound = { id: 101, tournamentId: 't2', tournamentRound: 1 };
    assert.equal((await h.request('login')).error, 'playtime_limit_exhausted');
  } finally {
    scheduler.dispose();
  }
});

test('tournament boundaries preserve players with time left and remove only exhausted accounts', () => {
  const h = harness();
  h.room.players.set('other', { userId: 2 });
  h.room.players.set('bot', { userId: 1, token: 'bot' });
  h.room.players.set('guest', { installId: 'guest' });
  h.status.exhausted = false;
  h.enforce();
  assert.equal(h.room.players.size, 4);
  h.status.exhausted = true;
  h.enforce();
  assert.deepEqual([...h.room.players.keys()], ['other', 'bot', 'guest']);
  assert.deepEqual(h.notices.map(entry => entry.socketId), ['socket-1']);
});

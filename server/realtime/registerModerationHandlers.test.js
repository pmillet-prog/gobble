import test from "node:test";
import assert from "node:assert/strict";
import { registerModerationHandlers } from "./registerModerationHandlers.js";

const entry = { roomId: "a", seq: 4, userId: 7, nick: "Ancien" };

function fixture() {
  const rooms = new Map(["a", "b"].map(id => [id, { id, players: new Map() }]));
  const sockets = new Map(), userBans = new Map(), installBans = new Map();
  const logs = [], removed = [], hidden = [], handlers = {};
  const state = { allowed: true, reads: 0, moderatorId: 1 };
  const socket = { on: (name, handler) => { handlers[name] = handler; }, roomId: "a" };
  registerModerationHandlers(socket, {
    MODERATION_BAN_5_MIN_MS: 300000,
    hideChatMessages: async id => { hidden.push(id); return true; },
    sockets,
    chatAudit: {
      async findAuthor(roomId, seq) {
        state.reads++;
        if (state.revokeDuringRead) state.allowed = false;
        if (roomId === entry.roomId && seq === entry.seq) return { userId: entry.userId, nick: entry.nick };
      },
    },
    appendModerationLog: row => logs.push(row),
    buildModerationPayload: () => ({}),
    findModerationTarget: (room, { socketId }) => ({ socketId, player: room.players.get(socketId) }),
    getClientIpFromSocket: () => "local",
    getRoom: id => rooms.get(id),
    getSocketPlayerIdentity: () => ({ userId: state.moderatorId, installId: String(state.moderatorId) }),
    listModerationPlayers: room => [...room.players.values()],
    moderationInstallBans: installBans,
    moderationUserBans: userBans,
    normalizeInstallId: id => id,
    removeSocketPlayerFromRoom(room, id, notice) {
      removed.push({ roomId: room.id, id, notice });
      room.players.delete(id);
      sockets.delete(id);
    },
    requireModerationAccess: (_socket, cb) => {
      if (state.allowed) return { userId: state.moderatorId, label: "Mod" };
      cb({ ok: false, error: "forbidden" });
      return null;
    },
  });
  function connect(id, userId, nick, roomId, lobby = false) {
    const data = { authUser: { id: userId }, chatRoomId: roomId };
    sockets.set(id, { id, roomId: lobby ? null : roomId, data });
    if (!lobby) rooms.get(roomId).players.set(id, { nick, userId, installId: String(userId) });
  }
  async function act(action, payload = entry) {
    let response;
    await handlers["moderation:action"]({ ...payload, action }, result => { response = result; });
    return response;
  }
  return { act, connect, logs, removed, hidden, userBans, installBans, state };
}

test("archive kick follows authenticated live and lobby connections, never a reused nickname", async () => {
  const f = fixture();
  f.connect("other", 9, entry.nick, "a");
  f.connect("live", 7, "Nouveau", "b");
  f.connect("lobby", 7, "Nouveau", "a", true);
  const result = await f.act("kick", { ...entry, socketId: "other", installId: "9" });
  assert.equal(result.ok, true);
  assert.deepEqual(f.removed.map(row => [row.id, row.notice.roomId]), [["live", "b"], ["lobby", "a"]]);
  assert.equal(f.userBans.size + f.installBans.size, 0);
  assert.deepEqual(f.hidden, []);
  assert.equal((await f.act("kick")).error, "target_offline");
  assert.equal(f.logs.length, 1);
  assert.equal(f.logs[0].chatSeq, entry.seq);
});

test("archive ban works offline and starts at moderation time, including for a connected lobby author", async () => {
  const f = fixture();
  const result = await f.act("ban_5m", { ...entry, installId: "9" });
  assert.equal(result.ok, true);
  assert.equal(result.until, f.logs[0].t + 300000);
  assert.deepEqual(f.hidden, [7]);
  assert.equal(f.userBans.get("7").expiresAt, result.until);
  assert.equal(f.installBans.size, 0);
  assert.equal(f.removed.length, 0);
  f.connect("lobby", 7, "Nouveau", "a", true);
  await f.act("ban_5m");
  assert.equal(f.removed[0].notice.durationMs, 300000);
});

test("archive actions reject stale or mismatched targets, self and lost permissions", async () => {
  const f = fixture();
  f.connect("live", 7, entry.nick, "a");
  for (const change of [{ roomId: "b" }, { seq: 5 }, { seq: null }, { userId: 9 }, { nick: "Inconnu" }]) {
    assert.equal((await f.act("ban_5m", { ...entry, ...change, socketId: "live" })).error, "target_not_found");
  }
  f.state.moderatorId = 7;
  assert.equal((await f.act("kick")).error, "cannot_target_self");
  f.state.moderatorId = 1;
  f.state.revokeDuringRead = true;
  assert.equal((await f.act("ban_5m")).error, "forbidden");
  const reads = f.state.reads;
  assert.equal((await f.act("kick")).error, "forbidden");
  assert.equal(f.state.reads, reads);
  assert.equal(f.logs.length + f.removed.length + f.userBans.size, 0);
  assert.deepEqual(f.hidden, []);
});

test("connected player menu still returns the refreshed list and applies the original temporary ban", async () => {
  const f = fixture();
  f.connect("live", 7, entry.nick, "a");
  const result = await f.act("ban_5m", { socketId: "live" });
  assert.deepEqual(result.players, []);
  assert.equal(f.state.reads, 0);
  assert.equal(f.userBans.get("7").expiresAt, f.installBans.get("7").expiresAt);
  assert.equal(f.removed[0].id, "live");
  assert.deepEqual(f.hidden, [7]);
});
